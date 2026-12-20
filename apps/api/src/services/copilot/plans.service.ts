/**
 * Pluto plans (migration 69): a structured plan for a big ask, approved by a person and then run step by step through the same tools.
 *
 *   create   the model proposes ordered steps (a creation or edit tool and its arguments); every step is validated against the tool's schema and role,
 *            previewed (what it creates or changes, risk, limits, what it will NOT do) and stored as a DRAFT plan. Nothing runs.
 *   approve  the person approves the whole plan or some steps; a step that pulls leads from LinkedIn must be acknowledged on its own.
 *   run      approved steps run in order through runApprovedTool (the ledger gets one card with Undo per step), a step may use what an earlier step
 *            created ("@step:N"), the run stops at the first failure and never goes beyond the person's own permissions. It runs in the background
 *            and the page polls getPlan for progress.
 *   undo     takes back the steps that ran, last first, through the same ledger Undo (a step that changed since is refused, not forced).
 * Only the person the plan is for can see, approve, run, cancel or undo it. The model has a tool to PROPOSE a plan and no tool for the rest.
 * The tool registry and the runner are injected so this file does not import the tools (they import this file).
 */
import { randomUUID } from "node:crypto";
import { realDb, type Db } from "../business-profile/profile.service.js";
import { loadSettings } from "./settings.service.js";
import { livePlan } from "../live/events.js";
import type { PlanPreview, SuiteCtx, SuiteTool } from "../agent/suite/kit.js";

export const PLAN_STEP_TOOLS = [
    "create_lead_sheet", "update_lead_sheet", "create_campaign_draft", "update_campaign", "create_template", "update_template", "create_doc", "append_to_doc",
    // migration 71 (launch outreach for a segment): every one only creates or edits a draft or a definition, or reads
    "add_icp_segment", "propose_bot_config", "propose_booking_setup", "create_campaign_funnel", "check_setup_against_sops",
] as const;
export const PLAN_MAX_STEPS = 12;
export const PLAN_RUNNING_STALE_MS = 10 * 60 * 1000;
const STEP_REF = /^@step:(\d{1,2})$/;

export class PlanError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "PlanError";
        this.status = status;
        this.code = code;
    }
}

export type PlanCtx = { workspaceId: string; userId: string; role: string; conversationId?: string | null; log?: any; queues?: any };

export type PlanDeps = {
    tool: (name: string) => SuiteTool<any> | undefined;
    run: (name: string, args: unknown, ctx: SuiteCtx) => Promise<
        { ok: true; result: any; actionId: string | null; entity: { type: string; id: string } | null; openUrl: string | null; summary: string; undoable: boolean } | { ok: false; error: string; code?: string }
    >;
    undo: (ctx: SuiteCtx, actionId: string) => Promise<any>;
};

const RISK_RANK = { low: 0, medium: 1, high: 2 } as const;
const maxRisk = (a: keyof typeof RISK_RANK, b: keyof typeof RISK_RANK) => (RISK_RANK[b] > RISK_RANK[a] ? b : a);
const parse = <T>(v: unknown, fallback: T): T => {
    if (v == null || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try {
        return JSON.parse(v) as T;
    } catch {
        return fallback;
    }
};
const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

/** Replaces "@step:N" strings in `value` using `resolve`. Pure; used for validation (dummy ids) and for the real run (created ids). */
export function substituteRefs(value: unknown, resolve: (n: number) => string): unknown {
    if (typeof value === "string") {
        const m = STEP_REF.exec(value);
        return m ? resolve(Number(m[1])) : value;
    }
    if (Array.isArray(value)) return value.map((v) => substituteRefs(v, resolve));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, substituteRefs(v, resolve)]));
    return value;
}

export function referencedSteps(value: unknown, out = new Set<number>()): Set<number> {
    if (typeof value === "string") {
        const m = STEP_REF.exec(value);
        if (m) out.add(Number(m[1]));
    } else if (Array.isArray(value)) value.forEach((v) => referencedSteps(v, out));
    else if (value && typeof value === "object") Object.values(value as Record<string, unknown>).forEach((v) => referencedSteps(v, out));
    return out;
}

export type StepInput = { tool: string; title: string; args: Record<string, unknown> };
export type PlanInput = { title: string; summary?: string | null; steps: StepInput[] };

const suiteCtx = (ctx: PlanCtx, planId: string | null = null): SuiteCtx => ({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, conversationId: ctx.conversationId ?? null, log: ctx.log, queues: ctx.queues, planId });

/** Validates and previews the steps, then stores the plan as a draft. Throws PlanError(400) with the reason when a step is not acceptable. */
export async function createPlan(db: Db, ctx: PlanCtx, input: PlanInput, deps: PlanDeps): Promise<PlanView> {
    if (!input.steps.length) throw new PlanError(400, "invalid", "A plan needs at least one step.");
    if (input.steps.length > PLAN_MAX_STEPS) throw new PlanError(400, "invalid", `A plan can have at most ${PLAN_MAX_STEPS} steps. Split it in two.`);
    const settings = await loadSettings(db, ctx.workspaceId);
    if (!settings.enabled) throw new PlanError(403, "copilot_disabled", `${settings.name} is switched off for this workspace.`);
    const rows: { position: number; kind: string; title: string; target: string | null; args: Record<string, unknown>; preview: PlanPreview }[] = [];
    let overall: keyof typeof RISK_RANK = "low";
    for (let i = 0; i < input.steps.length; i++) {
        const step = input.steps[i]!;
        const position = i + 1;
        const where = `Step ${position}`;
        if (!(PLAN_STEP_TOOLS as readonly string[]).includes(step.tool)) throw new PlanError(400, "step_not_allowed", `${where}: "${step.tool}" cannot be a plan step. Plans only create and edit drafts, definitions and docs; they never send, start, delete or change limits.`);
        const tool = deps.tool(step.tool);
        if (!tool) throw new PlanError(400, "step_not_allowed", `${where}: unknown tool.`);
        const refs = [...referencedSteps(step.args)];
        for (const r of refs) if (r < 1 || r >= position) throw new PlanError(400, "bad_reference", `${where} refers to @step:${r}, but a step can only use an earlier step.`);
        // the schemas accept "@step:N" where an id of an earlier step's result may go (refId), and reject it anywhere else
        const parsed = tool.schema.safeParse(step.args);
        if (!parsed.success) throw new PlanError(400, "invalid", `${where}: ${parsed.error.issues.slice(0, 3).map((x) => `${x.path.join(".") || "arguments"}: ${x.message}`).join("; ")}`);
        let preview: PlanPreview;
        try {
            if (!tool.plan) throw new PlanError(400, "step_not_allowed", `${where}: "${step.tool}" cannot be a plan step.`);
            preview = await tool.plan.describe(parsed.data, suiteCtx(ctx));
        } catch (err: any) {
            if (err instanceof PlanError) throw err;
            if (err?.name === "ToolNotFound" || err?.name === "ToolRefused" || (Number(err?.status) >= 400 && Number(err?.status) < 500)) {
                const violations = Array.isArray(err.violations) && err.violations.length ? err.violations.slice(0, 3).map((v: any) => v.message).join("; ") : err.message;
                throw new PlanError(400, err.code && typeof err.code === "string" ? err.code : "invalid", `${where}: ${violations}`);
            }
            throw err;
        }
        overall = maxRisk(overall, preview.risk);
        rows.push({ position, kind: step.tool, title: step.title.slice(0, 200), target: preview.target ?? null, args: step.args, preview });
    }
    const id = randomUUID();
    await db.execute(`INSERT INTO copilot_plans (id, workspace_id, user_id, conversation_id, title, summary, status, risk) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`, [id, ctx.workspaceId, ctx.userId, ctx.conversationId ?? null, input.title.slice(0, 200), input.summary ?? null, overall]);
    for (const r of rows) {
        await db.execute(
            `INSERT INTO copilot_plan_steps (id, workspace_id, plan_id, position, kind, title, target, args_json, preview_json, risk, needs_ack, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [randomUUID(), ctx.workspaceId, id, r.position, r.kind, r.title, r.target ? r.target.slice(0, 255) : null, JSON.stringify(r.args), JSON.stringify({ creates: r.preview.creates ?? null, changes: r.preview.changes ?? null, limits: r.preview.limits, will_not: r.preview.willNot, details: r.preview.details }), r.preview.risk, r.preview.needsAck ? 1 : 0],
        );
    }
    return getPlan(db, ctx, id);
}

// ---- reading ------------------------------------------------------------------------------------------------------------------------------

export type StepView = {
    id: string; position: number; kind: string; title: string; target: string | null; risk: "low" | "medium" | "high"; needs_ack: boolean; acknowledged: boolean;
    status: string; preview: { creates: string | null; changes: string | null; limits: string[]; will_not: string[]; details: { label: string; value: string }[] };
    entity: { type: string; id: string } | null; open_url: string | null; error: string | null; action: { id: string; status: string; undoable: boolean } | null;
};
export type PlanView = {
    id: string; title: string; summary: string | null; status: string; risk: "low" | "medium" | "high"; approval_mode: string | null; error: string | null;
    created_at: string | null; approved_at: string | null; started_at: string | null; finished_at: string | null; undone_at: string | null;
    counts: { total: number; done: number; failed: number; approved: number }; can_undo: boolean; undone: boolean; steps: StepView[];
};

async function loadPlanRow(db: Db, ctx: PlanCtx, id: string) {
    if (typeof id !== "string" || !id || id.length > 64) return null;
    return (await db.queryOne(`SELECT * FROM copilot_plans WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [id, ctx.workspaceId, ctx.userId])) as any | null;
}

/** A plan whose runner died (a restart) is not "running" for ever: after 10 minutes without a heartbeat it is failed and its unfinished steps stop. */
async function sweepStale(db: Db, row: any) {
    if (row.status !== "running") return row;
    const age = Date.now() - new Date(row.updated_at).getTime();
    if (age < PLAN_RUNNING_STALE_MS) return row;
    await db.execute(`UPDATE copilot_plan_steps SET status = 'failed', error = 'The server restarted while this step was running.', finished_at = NOW(3) WHERE workspace_id = ? AND plan_id = ? AND status = 'running'`, [row.workspace_id, row.id]);
    await db.execute(`UPDATE copilot_plans SET status = 'failed', error = 'The run was interrupted. Nothing after the last finished step ran.', finished_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'running'`, [row.workspace_id, row.id]);
    return { ...row, status: "failed", error: "The run was interrupted. Nothing after the last finished step ran." };
}

export async function getPlan(db: Db, ctx: PlanCtx, id: string): Promise<PlanView> {
    let row = await loadPlanRow(db, ctx, id);
    if (!row) throw new PlanError(404, "not_found", "Plan not found");
    row = await sweepStale(db, row);
    const steps = (await db.query(
        `SELECT s.*, a.status AS action_status, a.undo_json AS action_undo FROM copilot_plan_steps s LEFT JOIN agent_actions a ON a.id = s.action_id AND a.workspace_id = s.workspace_id
          WHERE s.workspace_id = ? AND s.plan_id = ? ORDER BY s.position`,
        [ctx.workspaceId, id],
    )) as any[];
    const views: StepView[] = steps.map((s) => {
        const p = parse<any>(s.preview_json, {});
        return {
            id: s.id, position: Number(s.position), kind: s.kind, title: s.title, target: s.target ?? null, risk: s.risk, needs_ack: !!Number(s.needs_ack), acknowledged: !!s.ack_at, status: s.status,
            preview: { creates: p.creates ?? null, changes: p.changes ?? null, limits: p.limits ?? [], will_not: p.will_not ?? [], details: p.details ?? [] },
            entity: s.entity_type ? { type: s.entity_type, id: s.entity_id } : null, open_url: s.open_url ?? null, error: s.error ?? null,
            action: s.action_id ? { id: s.action_id, status: s.action_status ?? "done", undoable: !!s.action_undo && s.action_status === "done" } : null,
        };
    });
    const done = views.filter((s) => s.status === "done");
    const undone = done.length > 0 && done.every((s) => s.action?.status === "undone");
    return {
        id: row.id, title: row.title, summary: row.summary ?? null, status: row.status, risk: row.risk, approval_mode: row.approval_mode ?? null, error: row.error ?? null,
        created_at: iso(row.created_at), approved_at: iso(row.approved_at), started_at: iso(row.started_at), finished_at: iso(row.finished_at), undone_at: iso(row.undone_at),
        counts: { total: views.length, done: done.length, failed: views.filter((s) => s.status === "failed").length, approved: views.filter((s) => s.status === "approved").length },
        can_undo: row.status !== "running" && done.some((s) => s.action?.undoable), undone, steps: views,
    };
}

export async function listPlans(db: Db, ctx: PlanCtx, limit = 20): Promise<{ id: string; title: string; status: string; risk: string; created_at: string | null; steps: number; done: number }[]> {
    const rows = (await db.query(
        `SELECT p.id, p.title, p.status, p.risk, p.created_at, (SELECT COUNT(*) FROM copilot_plan_steps s WHERE s.workspace_id = p.workspace_id AND s.plan_id = p.id) AS steps,
            (SELECT COUNT(*) FROM copilot_plan_steps s WHERE s.workspace_id = p.workspace_id AND s.plan_id = p.id AND s.status = 'done') AS done
           FROM copilot_plans p WHERE p.workspace_id = ? AND p.user_id = ? ORDER BY p.created_at DESC LIMIT ${Math.min(Math.max(limit, 1), 50)}`,
        [ctx.workspaceId, ctx.userId],
    )) as any[];
    return rows.map((r) => ({ id: r.id, title: r.title, status: r.status, risk: r.risk, created_at: iso(r.created_at), steps: Number(r.steps), done: Number(r.done) }));
}

// ---- approving ----------------------------------------------------------------------------------------------------------------------------

export type ApproveInput = { steps: "all" | string[]; acknowledge_step_ids?: string[] };

export async function approvePlan(db: Db, ctx: PlanCtx, id: string, input: ApproveInput): Promise<PlanView> {
    const row = await loadPlanRow(db, ctx, id);
    if (!row) throw new PlanError(404, "not_found", "Plan not found");
    if (!["draft", "approved"].includes(row.status)) throw new PlanError(409, "not_approvable", `This plan is ${row.status}.`);
    if (ctx.role === "viewer") throw new PlanError(403, "forbidden", "Viewers cannot approve a plan.");
    const settings = await loadSettings(db, ctx.workspaceId);
    if (!settings.enabled) throw new PlanError(403, "copilot_disabled", `${settings.name} is switched off for this workspace.`);
    const steps = (await db.query(`SELECT id, position, status, needs_ack FROM copilot_plan_steps WHERE workspace_id = ? AND plan_id = ? ORDER BY position`, [ctx.workspaceId, id])) as any[];
    const targets = input.steps === "all" ? steps.filter((s) => s.status === "pending") : steps.filter((s) => (input.steps as string[]).includes(s.id));
    if (input.steps !== "all") for (const want of input.steps) if (!steps.some((s) => s.id === want)) throw new PlanError(404, "not_found", "Step not found");
    if (targets.length === 0) throw new PlanError(400, "nothing_to_approve", "There is no step left to approve.");
    const ack = new Set(input.acknowledge_step_ids ?? []);
    for (const s of targets) {
        if (!["pending", "approved"].includes(s.status)) throw new PlanError(409, "not_approvable", `Step ${s.position} is ${s.status}.`);
        if (Number(s.needs_ack) && !ack.has(s.id)) throw new PlanError(400, "ack_required", `Step ${s.position} pulls leads from LinkedIn when you press Import later. Tick it to confirm you accept its size and limits.`);
    }
    for (const s of targets) {
        await db.execute(`UPDATE copilot_plan_steps SET status = 'approved', ack_at = CASE WHEN needs_ack = 1 THEN COALESCE(ack_at, NOW(3)) ELSE ack_at END WHERE workspace_id = ? AND plan_id = ? AND id = ? AND status IN ('pending','approved')`, [ctx.workspaceId, id, s.id]);
    }
    await db.execute(`UPDATE copilot_plans SET status = 'approved', approval_mode = ?, approved_at = COALESCE(approved_at, NOW(3)), error = NULL WHERE workspace_id = ? AND id = ? AND status IN ('draft','approved')`, [input.steps === "all" ? "all" : "steps", ctx.workspaceId, id]);
    return getPlan(db, ctx, id);
}

export async function cancelPlan(db: Db, ctx: PlanCtx, id: string): Promise<PlanView> {
    const row = await loadPlanRow(db, ctx, id);
    if (!row) throw new PlanError(404, "not_found", "Plan not found");
    if (!["draft", "approved", "running"].includes(row.status)) throw new PlanError(409, "not_cancellable", `This plan is ${row.status}.`);
    await db.execute(`UPDATE copilot_plans SET status = 'cancelled', finished_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status IN ('draft','approved','running')`, [ctx.workspaceId, id]);
    await db.execute(`UPDATE copilot_plan_steps SET status = 'skipped' WHERE workspace_id = ? AND plan_id = ? AND status IN ('pending','approved')`, [ctx.workspaceId, id]);
    void livePlan(db, ctx, id, "cancelled"); // Live Activity (no-op unless LIVE_ACTIVITIES_ENABLED)
    return getPlan(db, ctx, id);
}

// ---- running ------------------------------------------------------------------------------------------------------------------------------

/**
 * Starts the run of the approved steps. Returns at once with the plan as `running`; the steps run in the background (pass `wait` to await the end, for tests).
 * The kill switch is checked here and before every step.
 */
export async function runPlan(db: Db, ctx: PlanCtx, id: string, deps: PlanDeps, opts: { wait?: boolean } = {}): Promise<PlanView> {
    const row = await loadPlanRow(db, ctx, id);
    if (!row) throw new PlanError(404, "not_found", "Plan not found");
    if (ctx.role === "viewer") throw new PlanError(403, "forbidden", "Viewers cannot run a plan.");
    const settings = await loadSettings(db, ctx.workspaceId);
    if (!settings.enabled) throw new PlanError(403, "copilot_disabled", `${settings.name} is switched off for this workspace.`);
    const approved = (await db.queryOne(`SELECT COUNT(*) AS n FROM copilot_plan_steps WHERE workspace_id = ? AND plan_id = ? AND status = 'approved'`, [ctx.workspaceId, id])) as any;
    if (!["approved"].includes(row.status) || Number(approved?.n ?? 0) === 0) throw new PlanError(409, "not_runnable", row.status === "running" ? "This plan is already running." : "Approve the plan (or some steps) first.");
    const res = (await db.execute(`UPDATE copilot_plans SET status = 'running', started_at = COALESCE(started_at, NOW(3)), finished_at = NULL, error = NULL WHERE workspace_id = ? AND id = ? AND status = 'approved'`, [ctx.workspaceId, id])) as any;
    if (Number(res?.affectedRows ?? 1) === 0) throw new PlanError(409, "not_runnable", "This plan is already running.");
    void livePlan(db, ctx, id, "start"); // Live Activity (no-op unless LIVE_ACTIVITIES_ENABLED)
    const work = executeSteps(db, ctx, id, deps).catch((err) => ctx.log?.error?.({ err: String(err?.message ?? err), plan: id }, "[copilot] plan runner crashed"));
    if (opts.wait) await work;
    return getPlan(db, ctx, id);
}

async function heartbeat(db: Db, ctx: PlanCtx, id: string) {
    await db.execute(`UPDATE copilot_plans SET updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'running'`, [ctx.workspaceId, id]);
}

async function executeSteps(db: Db, ctx: PlanCtx, planId: string, deps: PlanDeps) {
    const steps = (await db.query(`SELECT * FROM copilot_plan_steps WHERE workspace_id = ? AND plan_id = ? ORDER BY position`, [ctx.workspaceId, planId])) as any[];
    const created = new Map<number, string>(); // position -> id of the entity the step made (or changed)
    for (const s of steps) if (s.status === "done" && s.entity_id) created.set(Number(s.position), s.entity_id);
    let failed: string | null = null;
    for (const s of steps) {
        if (s.status !== "approved") continue;
        const plan = (await db.queryOne(`SELECT status FROM copilot_plans WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, planId])) as any;
        if (plan?.status !== "running") return; // cancelled while running: the cancel already skipped the rest
        const settings = await loadSettings(db, ctx.workspaceId);
        if (!settings.enabled) {
            failed = `${settings.name} was switched off, so the plan stopped.`;
            break;
        }
        const started = await db.execute(`UPDATE copilot_plan_steps SET status = 'running', started_at = NOW(3), error = NULL WHERE workspace_id = ? AND id = ? AND status = 'approved'`, [ctx.workspaceId, s.id]);
        if (Number((started as any)?.affectedRows ?? 1) === 0) continue;
        await heartbeat(db, ctx, planId);
        void livePlan(db, ctx, planId, "running");
        const args = parse<Record<string, unknown>>(s.args_json, {});
        let missingRef: number | null = null;
        const resolved = substituteRefs(args, (n) => {
            const v = created.get(n);
            if (!v) missingRef = n;
            return v ?? "";
        });
        let outcome: Awaited<ReturnType<PlanDeps["run"]>>;
        if (missingRef !== null) outcome = { ok: false, error: `Step ${missingRef} did not run, and this step needs what it creates.`, code: "dependency" };
        else {
            try {
                outcome = await deps.run(s.kind, resolved, suiteCtx(ctx, planId));
            } catch (err: any) {
                ctx.log?.error?.({ err: String(err?.message ?? err), tool: s.kind }, "[copilot] plan step threw");
                outcome = { ok: false, error: "That step failed unexpectedly. Nothing after it ran." };
            }
        }
        if (outcome.ok) {
            if (outcome.entity) created.set(Number(s.position), outcome.entity.id);
            await db.execute(
                `UPDATE copilot_plan_steps SET status = 'done', finished_at = NOW(3), action_id = ?, entity_type = ?, entity_id = ?, open_url = ?, result_json = ? WHERE workspace_id = ? AND id = ?`,
                [outcome.actionId, outcome.entity?.type ?? null, outcome.entity?.id ?? null, outcome.openUrl ? outcome.openUrl.slice(0, 255) : null, JSON.stringify({ summary: outcome.summary }), ctx.workspaceId, s.id],
            );
            await heartbeat(db, ctx, planId);
            void livePlan(db, ctx, planId, "running");
        } else {
            await db.execute(`UPDATE copilot_plan_steps SET status = 'failed', finished_at = NOW(3), error = ? WHERE workspace_id = ? AND id = ?`, [outcome.error.slice(0, 500), ctx.workspaceId, s.id]);
            failed = `Step ${s.position} failed: ${outcome.error}`;
            break;
        }
    }
    if (failed) {
        // stop on the first failure: later approved steps go back to pending so they can run after the problem is fixed
        await db.execute(`UPDATE copilot_plan_steps SET status = 'pending' WHERE workspace_id = ? AND plan_id = ? AND status = 'approved'`, [ctx.workspaceId, planId]);
        await db.execute(`UPDATE copilot_plans SET status = 'failed', error = ?, finished_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'running'`, [failed.slice(0, 500), ctx.workspaceId, planId]);
        void livePlan(db, ctx, planId, "needs_you");
        return;
    }
    const left = (await db.queryOne(`SELECT COUNT(*) AS n FROM copilot_plan_steps WHERE workspace_id = ? AND plan_id = ? AND status IN ('pending','approved')`, [ctx.workspaceId, planId])) as any;
    const next = Number(left?.n ?? 0) === 0 ? "done" : "draft";
    await db.execute(`UPDATE copilot_plans SET status = ?, finished_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'running'`, [next, ctx.workspaceId, planId]);
    void livePlan(db, ctx, planId, next === "done" ? "done" : "needs_you");
}

/** A failed plan can be run again from the failed step once the person has approved it again (the failed step returns to pending). */
export async function retryFailedStep(db: Db, ctx: PlanCtx, id: string): Promise<PlanView> {
    const row = await loadPlanRow(db, ctx, id);
    if (!row) throw new PlanError(404, "not_found", "Plan not found");
    if (row.status !== "failed") throw new PlanError(409, "not_retryable", "Only a failed plan can be retried.");
    await db.execute(`UPDATE copilot_plan_steps SET status = 'pending', error = NULL, started_at = NULL, finished_at = NULL WHERE workspace_id = ? AND plan_id = ? AND status = 'failed'`, [ctx.workspaceId, id]);
    await db.execute(`UPDATE copilot_plans SET status = 'draft', error = NULL, finished_at = NULL WHERE workspace_id = ? AND id = ? AND status = 'failed'`, [ctx.workspaceId, id]);
    return getPlan(db, ctx, id);
}

// ---- undo ---------------------------------------------------------------------------------------------------------------------------------

export type UndoReport = { undone: number; refused: { step: number; title: string; reason: string }[]; plan: PlanView };

/** Takes back what the plan did, last step first, through the ledger's own Undo. A step that changed since (or was already undone) is reported, never forced. */
export async function undoPlan(db: Db, ctx: PlanCtx, id: string, deps: PlanDeps): Promise<UndoReport> {
    const row = await loadPlanRow(db, ctx, id);
    if (!row) throw new PlanError(404, "not_found", "Plan not found");
    if (row.status === "running") throw new PlanError(409, "running", "Wait until the plan stops running, or cancel it first.");
    const steps = (await db.query(
        `SELECT s.position, s.title, s.action_id, a.status AS action_status, a.undo_json FROM copilot_plan_steps s JOIN agent_actions a ON a.id = s.action_id AND a.workspace_id = s.workspace_id
          WHERE s.workspace_id = ? AND s.plan_id = ? AND s.status = 'done' ORDER BY s.position DESC`,
        [ctx.workspaceId, id],
    )) as any[];
    if (steps.length === 0) throw new PlanError(409, "nothing_to_undo", "No step of this plan has run.");
    let undone = 0;
    const refused: UndoReport["refused"] = [];
    for (const s of steps) {
        if (s.action_status === "undone") continue;
        if (s.action_status !== "done" || !s.undo_json) {
            refused.push({ step: Number(s.position), title: s.title, reason: "This step cannot be undone from here." });
            continue;
        }
        try {
            await deps.undo(suiteCtx(ctx, id), s.action_id);
            undone++;
        } catch (err: any) {
            refused.push({ step: Number(s.position), title: s.title, reason: String(err?.message ?? "Could not undo").slice(0, 200) });
            break; // an earlier step may depend on this one: do not undo past a refusal
        }
    }
    if (refused.length === 0) await db.execute(`UPDATE copilot_plans SET undone_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
    return { undone, refused, plan: await getPlan(db, ctx, id) };
}
