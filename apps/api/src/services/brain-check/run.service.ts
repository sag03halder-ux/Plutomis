/**
 * Running the Brain Check (migration 68), reading its findings, and what a person does with them.
 *
 *   run         collects the workspace inputs, runs the deterministic checks, then (when allowed) the judged ones through the meter, reconciles the
 *               findings by fingerprint, computes the SOP health score and stores a run. Unchanged inputs (same hash) cost nothing: the previous result
 *               is returned. Judged answers are cached by the hash of their inputs.
 *   reconcile   a finding is created once; dismissed and snoozed findings stay so by fingerprint; an open finding that a run no longer detects (and whose
 *               check ran) becomes `fixed`; a fixed one that comes back reopens.
 *   fix         previews and applies a finding's fix proposal through fixes.ts (admin only, ledger row with undo).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { LlmFn } from "../bot/llm.js";
import { AREA_LABEL, SEVERITY_RANK, computeHealthScore, type Area, type FindingDraft, type FindingStatus, type Severity } from "../../lib/brain-check.js";
import { BrainError, conflict, invalid, iso, notFound, parseJson, permissionsOf, requireAdmin, requireRunner, type BrainCtx } from "./common.js";
import { collectInputs, fingerprintInputs, type Inputs } from "./collect.js";
import { runDeterministic } from "./checks.js";
import { runJudged } from "./judged.js";
import { applyFix, previewFix } from "./fixes.js";
import { budgetView, createMeter, getSettings } from "./settings.service.js";
import { SOP_ROLES } from "./sources.js";

export type RunTrigger = "manual" | "weekly" | "debounced" | "agent";
export type ModelState = "used" | "not_requested" | "disabled" | "budget" | "unavailable";

export type FindingView = {
    id: string; fingerprint: string; check_id: string; area: Area; area_label: string; severity: Severity; title: string; detail: string;
    evidence: FindingDraft["evidence"]; fix: { kind: string; label: string } | null; status: FindingStatus; snoozed_until: string | null;
    first_seen_at: string | null; last_seen_at: string | null; resolved_at: string | null; decided_by: string | null; decided_at: string | null; fix_action_id: string | null; is_new: boolean;
};

const toView = (r: any, latestRun: string | null): FindingView => {
    const fix = parseJson<any>(r.fix_json, null);
    return {
        id: String(r.id), fingerprint: String(r.fingerprint), check_id: String(r.check_id), area: r.area, area_label: AREA_LABEL[r.area as Area] ?? r.area, severity: r.severity,
        title: String(r.title), detail: String(r.detail ?? ""), evidence: parseJson(r.evidence_json, {}), fix: fix ? { kind: String(fix.kind), label: String(fix.label) } : null,
        status: r.status, snoozed_until: iso(r.snoozed_until), first_seen_at: iso(r.first_seen_at), last_seen_at: iso(r.last_seen_at), resolved_at: iso(r.resolved_at),
        decided_by: r.decided_by ?? null, decided_at: iso(r.decided_at), fix_action_id: r.fix_action_id ?? null, is_new: !!latestRun && r.first_run_id === latestRun,
    };
};

export type RunView = {
    id: string; trigger: RunTrigger; status: "running" | "done" | "failed"; cached: boolean; model_state: ModelState; score: number | null; components: any[]; score_notes: string[];
    basis: "complete" | "deterministic_only" | null; findings_open: number; findings_new: number; findings_resolved: number; calls: number; tokens: number; skipped: { check: string; reason: string }[];
    error: string | null; started_at: string | null; finished_at: string | null;
};
const runView = (r: any): RunView => {
    const c = parseJson<any>(r.components_json, null);
    return {
        id: String(r.id), trigger: r.trigger_source, status: r.status, cached: Boolean(r.cached), model_state: r.model_state, score: r.score === null || r.score === undefined ? null : Number(r.score),
        components: c?.components ?? [], score_notes: c?.notes ?? [], basis: c?.basis ?? null, findings_open: Number(r.findings_open), findings_new: Number(r.findings_new), findings_resolved: Number(r.findings_resolved),
        calls: Number(r.calls), tokens: Number(r.tokens_in) + Number(r.tokens_out), skipped: c?.skipped ?? [], error: r.error ?? null, started_at: iso(r.started_at), finished_at: iso(r.finished_at),
    };
};

/** The checks that need the model: a finding of these families is only resolved by a run in which that check ran. */
const JUDGED_FAMILY: Record<string, string> = { pricing: "pricing", bot: "bot_setup", consistency: "contradictions" };
const familyOf = (checkId: string) => JUDGED_FAMILY[checkId.split(".")[0]!];

export async function reopenExpiredSnoozes(ws: string): Promise<void> {
    await execute(`UPDATE brain_check_findings SET status = 'open', snoozed_until = NULL WHERE workspace_id = ? AND status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= NOW(3)`, [ws]);
}

export type RunOptions = { trigger?: RunTrigger; include_model?: boolean; force?: boolean };

export async function runBrainCheck(ctx: BrainCtx, deps: { llm: LlmFn }, opts: RunOptions = {}): Promise<{ run: RunView; reused: boolean }> {
    const trigger = opts.trigger ?? "manual";
    if (trigger === "manual" || trigger === "agent") requireRunner(ctx);
    const ws = ctx.workspaceId;
    await execute(`UPDATE brain_check_runs SET status = 'failed', error = 'Did not finish', finished_at = NOW(3) WHERE workspace_id = ? AND status = 'running' AND started_at < (NOW(3) - INTERVAL 10 MINUTE)`, [ws]);
    const running = (await queryOne(`SELECT id FROM brain_check_runs WHERE workspace_id = ? AND status = 'running' LIMIT 1`, [ws])) as any;
    if (running) throw conflict("running", "A check is already running. Wait for it to finish.");

    const settings = await getSettings(ws);
    const wantModel = opts.include_model ?? settings.model_checks_enabled;
    const runId = randomUUID();
    await execute(`INSERT INTO brain_check_runs (workspace_id, id, trigger_source, status, created_by) VALUES (?, ?, ?, 'running', ?)`, [ws, runId, trigger, ctx.userId.startsWith("system") ? null : ctx.userId]);
    try {
        const inputs = await collectInputs(ws);
        const hash = fingerprintInputs(inputs);
        let modelState: ModelState = wantModel ? "used" : trigger === "manual" || trigger === "agent" ? "not_requested" : "disabled";
        if (wantModel) {
            const b = await budgetView(ws);
            if (b.state === "exhausted") modelState = "budget";
        }
        // unchanged inputs and nothing new to learn from the model: the last result still holds
        const prev = (await queryOne(`SELECT * FROM brain_check_runs WHERE workspace_id = ? AND status = 'done' AND inputs_hash IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 1`, [ws])) as any;
        const sameModel = prev && (modelState !== "used" || prev.model_state === "used");
        if (!opts.force && prev && prev.inputs_hash === hash && sameModel) {
            await reopenExpiredSnoozes(ws);
            await execute(
                `UPDATE brain_check_runs SET status = 'done', cached = 1, model_state = ?, inputs_hash = ?, score = ?, components_json = ?, findings_open = ?, findings_new = 0, findings_resolved = 0, finished_at = NOW(3) WHERE workspace_id = ? AND id = ?`,
                [prev.model_state, hash, prev.score, prev.components_json, prev.findings_open, ws, runId],
            );
            if (trigger === "weekly") await execute(`INSERT INTO brain_check_settings (workspace_id, last_weekly_at) VALUES (?, NOW(3)) ON DUPLICATE KEY UPDATE last_weekly_at = NOW(3)`, [ws]);
            return { run: runView((await queryOne(`SELECT * FROM brain_check_runs WHERE workspace_id = ? AND id = ?`, [ws, runId])) as any), reused: true };
        }

        let judged: Awaited<ReturnType<typeof runJudged>> = { findings: [], ran: [], skipped: [], answers: new Map() };
        let meter = null as Awaited<ReturnType<typeof createMeter>> | null;
        const modelName = { value: null as string | null };
        if (modelState === "used") {
            meter = await createMeter(ws, settings.budget.run_max_calls);
            judged = await runJudged(inputs, { llm: deps.llm, meter, workspaceId: ws, userId: ctx.userId, modelName });
            if (judged.ran.length === 0 && judged.skipped.some((s) => s.reason === "budget")) modelState = "budget";
            else if (judged.ran.length === 0 && judged.skipped.some((s) => s.reason === "unavailable")) modelState = "unavailable";
        }
        const drafts = [...runDeterministic(inputs, Date.now(), judged.answers), ...judged.findings];
        const { created, resolved } = await reconcile(ws, runId, drafts, new Set(judged.ran));
        await reopenExpiredSnoozes(ws);
        const rows = (await query(`SELECT area, check_id, severity, status FROM brain_check_findings WHERE workspace_id = ?`, [ws])) as any[];
        const hasSop = inputs.docs.some((d) => d.role && (SOP_ROLES as readonly string[]).includes(d.role));
        const score = computeHealthScore(rows.map((r) => ({ area: r.area, check_id: r.check_id, severity: r.severity, status: r.status })), { modelRan: judged.ran.includes("pricing") || judged.ran.includes("bot_setup") || judged.ran.includes("contradictions"), hasSop });
        const openNow = rows.filter((r) => r.status === "open").length;
        await execute(
            `UPDATE brain_check_runs SET status = 'done', model_state = ?, inputs_hash = ?, score = ?, components_json = ?, findings_open = ?, findings_new = ?, findings_resolved = ?, calls = ?, tokens_in = ?, tokens_out = ?, finished_at = NOW(3) WHERE workspace_id = ? AND id = ?`,
            [modelState, hash, score.score, JSON.stringify({ components: score.components, notes: score.notes, basis: score.basis, skipped: judged.skipped }), openNow, created, resolved, meter?.calls ?? 0, meter?.tokensIn ?? 0, meter?.tokensOut ?? 0, ws, runId],
        );
        if (trigger === "weekly") await execute(`INSERT INTO brain_check_settings (workspace_id, last_weekly_at) VALUES (?, NOW(3)) ON DUPLICATE KEY UPDATE last_weekly_at = NOW(3)`, [ws]);
        return { run: runView((await queryOne(`SELECT * FROM brain_check_runs WHERE workspace_id = ? AND id = ?`, [ws, runId])) as any), reused: false };
    } catch (err: any) {
        await execute(`UPDATE brain_check_runs SET status = 'failed', error = ?, finished_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [String(err?.message ?? err).slice(0, 290), ws, runId]);
        throw err;
    }
}

export async function reconcile(ws: string, runId: string, drafts: FindingDraft[], judgedRan: Set<string>): Promise<{ created: number; resolved: number }> {
    const existing = (await query(`SELECT id, fingerprint, check_id, status, snoozed_until FROM brain_check_findings WHERE workspace_id = ?`, [ws])) as any[];
    const byFp = new Map(existing.map((r) => [String(r.fingerprint), r]));
    const seen = new Set<string>();
    let created = 0;
    for (const d of drafts) {
        if (seen.has(d.fingerprint)) continue;
        seen.add(d.fingerprint);
        const row = byFp.get(d.fingerprint);
        const common = [d.check_id, d.area, d.severity, d.title.slice(0, 300), d.detail, JSON.stringify(d.evidence), d.fix ? JSON.stringify(d.fix) : null];
        if (!row) {
            await execute(
                `INSERT INTO brain_check_findings (workspace_id, id, fingerprint, check_id, area, severity, title, detail, evidence_json, fix_json, status, first_run_id, last_run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
                [ws, randomUUID(), d.fingerprint, ...common, runId, runId],
            );
            created++;
            continue;
        }
        const reopen = row.status === "fixed";
        await execute(
            `UPDATE brain_check_findings SET check_id = ?, area = ?, severity = ?, title = ?, detail = ?, evidence_json = ?, fix_json = ?, last_run_id = ?, last_seen_at = NOW(3)${reopen ? ", status = 'open', resolved_at = NULL, first_run_id = ?" : ""} WHERE workspace_id = ? AND id = ?`,
            [...common, runId, ...(reopen ? [runId] : []), ws, row.id],
        );
        if (reopen) created++;
    }
    let resolved = 0;
    for (const r of existing) {
        if (seen.has(String(r.fingerprint)) || (r.status !== "open" && r.status !== "snoozed")) continue;
        const fam = familyOf(String(r.check_id));
        if (fam && !judgedRan.has(fam)) continue; // that judgment did not run this time: it is not known to be fixed
        await execute(`UPDATE brain_check_findings SET status = 'fixed', resolved_at = NOW(3), snoozed_until = NULL WHERE workspace_id = ? AND id = ?`, [ws, r.id]);
        resolved++;
    }
    return { created, resolved };
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

export async function listFindings(ctx: BrainCtx, f: { status?: string; area?: string; severity?: string } = {}) {
    const ws = ctx.workspaceId;
    await reopenExpiredSnoozes(ws);
    const where = ["workspace_id = ?"];
    const params: any[] = [ws];
    if (f.status && f.status !== "all") { where.push("status = ?"); params.push(f.status); }
    if (f.area) { where.push("area = ?"); params.push(f.area); }
    if (f.severity) { where.push("severity = ?"); params.push(f.severity); }
    const rows = (await query(`SELECT * FROM brain_check_findings WHERE ${where.join(" AND ")} ORDER BY FIELD(severity, 'high','medium','low','info'), last_seen_at DESC, id ASC LIMIT 300`, params)) as any[];
    const latest = (await queryOne(`SELECT id FROM brain_check_runs WHERE workspace_id = ? AND status = 'done' AND cached = 0 ORDER BY started_at DESC LIMIT 1`, [ws])) as any;
    return rows.map((r) => toView(r, latest?.id ?? null)).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

export async function getOverview(ctx: BrainCtx) {
    const ws = ctx.workspaceId;
    await reopenExpiredSnoozes(ws);
    const last = (await queryOne(`SELECT * FROM brain_check_runs WHERE workspace_id = ? AND status = 'done' ORDER BY started_at DESC, id DESC LIMIT 1`, [ws])) as any;
    const running = (await queryOne(`SELECT * FROM brain_check_runs WHERE workspace_id = ? AND status = 'running' AND started_at > (NOW(3) - INTERVAL 10 MINUTE) LIMIT 1`, [ws])) as any;
    const counts = (await query(`SELECT severity, status, COUNT(*) AS n FROM brain_check_findings WHERE workspace_id = ? GROUP BY severity, status`, [ws])) as any[];
    const open: Record<Severity, number> = { high: 0, medium: 0, low: 0, info: 0 };
    let dismissed = 0, snoozed = 0, fixed = 0;
    for (const c of counts) {
        if (c.status === "open") open[c.severity as Severity] = Number(c.n);
        else if (c.status === "dismissed") dismissed += Number(c.n);
        else if (c.status === "snoozed") snoozed += Number(c.n);
        else if (c.status === "fixed") fixed += Number(c.n);
    }
    const dirty = (await queryOne(`SELECT dirty_at FROM brain_check_settings WHERE workspace_id = ? LIMIT 1`, [ws])) as any;
    const settings = await getSettings(ws);
    const todo = (await listFindings(ctx, { status: "open" })).slice(0, 8);
    return {
        last_run: last ? runView(last) : null, running: running ? runView(running) : null, open, dismissed, snoozed, fixed,
        todo, budget: await budgetView(ws), settings: { model_checks_enabled: settings.model_checks_enabled, weekly_enabled: settings.weekly_enabled, budget: settings.budget, overrides: settings.overrides },
        pending_change: !!dirty?.dirty_at, permissions: permissionsOf(ctx),
    };
}

export async function listRuns(ctx: BrainCtx, limit = 20) {
    const rows = (await query(`SELECT * FROM brain_check_runs WHERE workspace_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`, [ctx.workspaceId, Math.min(50, Math.max(1, limit))])) as any[];
    return rows.map(runView);
}

// ---------------------------------------------------------------------------
// decisions on a finding
// ---------------------------------------------------------------------------

async function load(ctx: BrainCtx, id: string) {
    const r = (await queryOne(`SELECT * FROM brain_check_findings WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, String(id).slice(0, 64)])) as any;
    if (!r) throw notFound("Finding");
    return r;
}
const view1 = async (ctx: BrainCtx, id: string) => toView(await load(ctx, id), null);

export async function dismissFinding(ctx: BrainCtx, id: string, note?: string | null) {
    requireRunner(ctx);
    const r = await load(ctx, id);
    if (r.status === "fixed") throw conflict("already_fixed", "This was already fixed.");
    await execute(`UPDATE brain_check_findings SET status = 'dismissed', snoozed_until = NULL, decided_by = ?, decided_at = NOW(3), decision_note = ? WHERE workspace_id = ? AND id = ?`, [ctx.userId, note ? String(note).slice(0, 300) : null, ctx.workspaceId, r.id]);
    return view1(ctx, id);
}

export async function snoozeFinding(ctx: BrainCtx, id: string, days: number) {
    requireRunner(ctx);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw invalid("days", "Snooze for 1 to 90 days");
    const r = await load(ctx, id);
    if (r.status === "fixed") throw conflict("already_fixed", "This was already fixed.");
    await execute(`UPDATE brain_check_findings SET status = 'snoozed', snoozed_until = (NOW(3) + INTERVAL ? DAY), decided_by = ?, decided_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [days, ctx.userId, ctx.workspaceId, r.id]);
    return view1(ctx, id);
}

export async function reopenFinding(ctx: BrainCtx, id: string) {
    requireRunner(ctx);
    const r = await load(ctx, id);
    if (r.status === "open") return view1(ctx, id);
    await execute(`UPDATE brain_check_findings SET status = 'open', snoozed_until = NULL, resolved_at = NULL, decided_by = ?, decided_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [ctx.userId, ctx.workspaceId, r.id]);
    return view1(ctx, id);
}

export async function previewFindingFix(ctx: BrainCtx, id: string) {
    const r = await load(ctx, id);
    const fix = parseJson<any>(r.fix_json, null);
    if (!fix) throw new BrainError(422, "no_fix", "There is no one-click fix for this finding. Use the link to change it yourself.");
    return { finding: toView(r, null), preview: await previewFix(ctx, fix) };
}

export async function applyFindingFix(ctx: BrainCtx, id: string, body: { edits?: unknown } = {}) {
    requireAdmin(ctx, "apply a fix");
    const r = await load(ctx, id);
    const fix = parseJson<any>(r.fix_json, null);
    if (!fix) throw new BrainError(422, "no_fix", "There is no one-click fix for this finding.");
    if (r.status === "fixed") throw conflict("already_fixed", "This was already fixed.");
    // claim: one conditional update so a double click cannot run the fix twice
    const claim: any = await execute(`UPDATE brain_check_findings SET decided_by = ?, decided_at = NOW(3), decision_note = 'applying' WHERE workspace_id = ? AND id = ? AND status IN ('open','snoozed') AND (decision_note IS NULL OR decision_note <> 'applying' OR decided_at < (NOW(3) - INTERVAL 2 MINUTE))`, [ctx.userId, ctx.workspaceId, r.id]);
    if (Number(claim?.affectedRows ?? 0) === 0) throw conflict("busy", "This fix is already being applied.");
    try {
        const out = await applyFix(ctx, fix, { edits: body.edits, source: { type: "brain_check", finding_id: String(r.id), fingerprint: String(r.fingerprint) } });
        await execute(`UPDATE brain_check_findings SET status = 'fixed', resolved_at = NOW(3), snoozed_until = NULL, fix_action_id = ?, decision_note = NULL WHERE workspace_id = ? AND id = ?`, [out.action_id, ctx.workspaceId, r.id]);
        return { result: out, finding: await view1(ctx, id) };
    } catch (err) {
        await execute(`UPDATE brain_check_findings SET decision_note = NULL WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, r.id]);
        throw err;
    }
}

export type { Inputs };
