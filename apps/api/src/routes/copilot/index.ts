/**
 * /api/v1/copilot and /api/v1/approvals (migration 69). The workspace comes from x-workspace-id (verified by the guard); the role is the verified one.
 * Errors are `{ success:false, error:{ code, message } }`; validation errors add `violations[]`. Foreign and missing plan ids are the same 404, and only the
 * person a plan is for can see or act on it. The model has no tool that reaches any route below that approves, runs, cancels or undoes: they take the session.
 *
 *   GET  /api/v1/copilot/settings                  { settings, usage, can_edit, domains, limits }
 *   PUT  /api/v1/copilot/settings                  { name?, enabled?, daily_call_budget?, modes?, ai_marking?, efficient_mode?, revision? }  owner or admin
 *   GET  /api/v1/copilot/plans                     { plans[] } the caller's newest plans
 *   GET  /api/v1/copilot/plans/:id                 { plan }  (poll this while a plan runs)
 *   POST /api/v1/copilot/plans/:id/approve         { steps: "all" | string[], acknowledge_step_ids? }  -> { plan }
 *   POST /api/v1/copilot/plans/:id/run             -> { plan } at once with status running; the steps run in the background
 *   POST /api/v1/copilot/plans/:id/cancel          -> { plan }
 *   POST /api/v1/copilot/plans/:id/retry           -> { plan } a failed plan goes back to draft so its failed step can be approved again
 *   POST /api/v1/copilot/plans/:id/undo            -> { undone, refused[], plan } takes back the steps that ran, last first
 *   GET  /api/v1/copilot/ai-created?entity_type=campaign|lead_sheet|template|doc    { items: [{ entity_type, entity_id, plan_id, created_by, created_at }], name }
 *   GET  /api/v1/approvals                         { total, bulk_approvable, read_only, groups[] }
 *   POST /api/v1/approvals/bulk-approve            { kinds?: ["memories","meeting_actions"] } internal items only -> { approved, failed }
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { COPILOT_BUDGET, COPILOT_DOMAINS, COPILOT_DOMAIN_LABELS, COPILOT_NAME_MAX } from "../../lib/copilot.js";
import { CopilotError, loadSettings, loadUsage, realDb, saveSettings } from "../../services/copilot/settings.service.js";
import { PlanError, approvePlan, cancelPlan, getPlan, listPlans, retryFailedStep, runPlan, undoPlan, type PlanDeps } from "../../services/copilot/plans.service.js";
import { AI_CREATED_TYPES, listAiCreated } from "../../services/copilot/ai-created.service.js";
import { loadApprovals } from "../../services/copilot/approvals.service.js";
import { approveInternal as approvePlaybookInternal } from "../../services/playbooks/actions.service.js";
import { approveInternal } from "../../services/meeting-notes/actions/execute.js";
import { TOOLS } from "../../services/agent/suite/registry.js";
import { confirmAction, runApprovedTool, undoAction } from "../../services/agent/suite/pipeline.js";
import { visibleSql } from "../../services/meeting-notes/access.js";

const planId = z.object({ id: z.string().min(1).max(64) });
const approveBody = z.object({ steps: z.union([z.literal("all"), z.array(z.string().min(1).max(64)).min(1).max(20)]), acknowledge_step_ids: z.array(z.string().min(1).max(64)).max(20).optional() }).strict();
const settingsBody = z.object({ revision: z.number().int().min(0).optional() }).passthrough();
const aiQuery = z.object({ entity_type: z.enum(AI_CREATED_TYPES) }).passthrough();
const bulkBody = z.object({ kinds: z.array(z.enum(["memories", "meeting_actions", "playbook_actions"])).min(1).max(3).optional() }).strict();

const byName = new Map(TOOLS.map((t) => [t.name, t] as const));
export const planDeps: PlanDeps = { tool: (n) => byName.get(n), run: runApprovedTool, undo: undoAction };

const copilotRoutes = async (fastify: any) => {
    fastify.removeContentTypeParser("application/json");
    fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_request: any, body: any, done: any) => {
        if (body === "" || body === undefined) return done(null, undefined);
        try {
            done(null, JSON.parse(body as string));
        } catch (err: any) {
            err.statusCode = 400;
            done(err, undefined);
        }
    });
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const db = realDb;
    const ctxOf = (request: any) => ({ workspaceId: request.workspace.id as string, userId: request.auth.userId as string, role: String(request.workspace.role ?? "viewer"), log: request.log, queues: fastify.queues });
    const ok = (data: unknown) => ({ success: true, data });

    const handle = (fn: (request: any, reply: any, ctx: ReturnType<typeof ctxOf>) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply, ctxOf(request));
        } catch (err: any) {
            if (err instanceof CopilotError || err instanceof PlanError) {
                if (err instanceof CopilotError && err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            }
            if ((err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) && /copilot_|ai_created/.test(String(err?.message))) {
                return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Pluto needs database migration 69." } });
            }
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(zodViolations(r.error)));
        return null;
    };

    // ---- settings
    fastify.get("/api/v1/copilot/settings", handle(async (_req, _reply, ctx) => {
        const settings = await loadSettings(db, ctx.workspaceId);
        const usage = await loadUsage(db, ctx.workspaceId, settings.daily_call_budget);
        return ok({
            settings, usage, can_edit: ctx.role === "owner" || ctx.role === "admin", role: ctx.role,
            domains: COPILOT_DOMAINS.map((key) => ({ key, label: COPILOT_DOMAIN_LABELS[key] })),
            limits: { name_max: COPILOT_NAME_MAX, budget: COPILOT_BUDGET },
        });
    }));
    fastify.put("/api/v1/copilot/settings", handle(async (req, reply, ctx) => {
        const body = parse(settingsBody, req.body, reply);
        if (!body) return;
        const { revision, ...patch } = body as any;
        const settings = await saveSettings(db, ctx, patch, revision);
        return ok({ settings, usage: await loadUsage(db, ctx.workspaceId, settings.daily_call_budget) });
    }));

    // ---- plans
    fastify.get("/api/v1/copilot/plans", handle(async (_req, _reply, ctx) => ok({ plans: await listPlans(db, ctx) })));
    fastify.get("/api/v1/copilot/plans/:id", handle(async (req, reply, ctx) => {
        const p = parse(planId, req.params, reply);
        if (!p) return;
        return ok({ plan: await getPlan(db, ctx, p.id) });
    }));
    fastify.post("/api/v1/copilot/plans/:id/approve", handle(async (req, reply, ctx) => {
        const p = parse(planId, req.params, reply);
        const b = parse(approveBody, req.body, reply);
        if (!p || !b) return;
        return ok({ plan: await approvePlan(db, ctx, p.id, { steps: b.steps, acknowledge_step_ids: b.acknowledge_step_ids }) });
    }));
    fastify.post("/api/v1/copilot/plans/:id/run", handle(async (req, reply, ctx) => {
        const p = parse(planId, req.params, reply);
        if (!p) return;
        return ok({ plan: await runPlan(db, ctx, p.id, planDeps) });
    }));
    fastify.post("/api/v1/copilot/plans/:id/cancel", handle(async (req, reply, ctx) => {
        const p = parse(planId, req.params, reply);
        if (!p) return;
        return ok({ plan: await cancelPlan(db, ctx, p.id) });
    }));
    fastify.post("/api/v1/copilot/plans/:id/retry", handle(async (req, reply, ctx) => {
        const p = parse(planId, req.params, reply);
        if (!p) return;
        return ok({ plan: await retryFailedStep(db, ctx, p.id) });
    }));
    fastify.post("/api/v1/copilot/plans/:id/undo", handle(async (req, reply, ctx) => {
        const p = parse(planId, req.params, reply);
        if (!p) return;
        return ok(await undoPlan(db, ctx, p.id, planDeps));
    }));

    // ---- what Pluto created (badges and the AI-created filter)
    fastify.get("/api/v1/copilot/ai-created", handle(async (req, reply, ctx) => {
        const q = parse(aiQuery, req.query, reply);
        if (!q) return;
        const settings = await loadSettings(db, ctx.workspaceId);
        return ok({ items: await listAiCreated(db, ctx.workspaceId, q.entity_type), name: settings.name });
    }));

    // ---- approval inbox
    fastify.get("/api/v1/approvals", handle(async (_req, _reply, ctx) => ok(await loadApprovals(db, ctx))));
    fastify.post("/api/v1/approvals/bulk-approve", handle(async (req, reply, ctx) => {
        const b = parse(bulkBody, req.body, reply);
        if (!b) return;
        if (ctx.role === "viewer") throw new PlanError(403, "forbidden", "Viewers cannot approve.");
        const kinds = new Set(b.kinds ?? ["memories", "meeting_actions", "playbook_actions"]);
        const approved = { memories: 0, meeting_actions: 0, playbook_actions: 0 };
        const failed: { kind: string; id: string; error: string }[] = [];
        if (kinds.has("memories")) {
            const rows = (await db.query(`SELECT id FROM agent_actions WHERE workspace_id = ? AND user_id = ? AND kind = 'memory_proposal' AND status = 'pending' AND (expires_at IS NULL OR expires_at > NOW(3)) LIMIT 50`, [ctx.workspaceId, ctx.userId])) as any[];
            for (const r of rows) {
                try {
                    await confirmAction({ db, workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log } as any, r.id);
                    approved.memories++;
                } catch (err: any) {
                    failed.push({ kind: "memory", id: r.id, error: String(err?.message ?? "failed").slice(0, 160) });
                }
            }
        }
        if (kinds.has("meeting_actions")) {
            const vis = visibleSql({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role }, "r");
            const notes = (await db.query(
                `SELECT DISTINCT na.note_id FROM meeting_note_actions na JOIN meeting_recordings r ON r.workspace_id = na.workspace_id AND r.id = na.note_id WHERE na.workspace_id = ? AND na.status = 'proposed' AND ${vis.sql} LIMIT 25`,
                [ctx.workspaceId, ...vis.params],
            )) as any[];
            for (const n of notes) {
                try {
                    const out = await approveInternal({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log }, n.note_id);
                    approved.meeting_actions += out.executed.length;
                    for (const f of out.failed) failed.push({ kind: "meeting_action", id: f.id, error: f.error });
                } catch (err: any) {
                    failed.push({ kind: "meeting_note", id: n.note_id, error: String(err?.message ?? "failed").slice(0, 160) });
                }
            }
        }
        if (kinds.has("playbook_actions")) {
            // tasks and CRM notes or fields with nothing to check; messages, quotes, meetings, stage moves and SOP changes are never in it
            try {
                const out = await approvePlaybookInternal({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log });
                approved.playbook_actions += out.executed.length;
                for (const f of out.failed) failed.push({ kind: "playbook_action", id: f.id, error: f.error });
            } catch (err: any) {
                failed.push({ kind: "playbook_actions", id: "all", error: String(err?.message ?? "failed").slice(0, 160) });
            }
        }
        return ok({ approved, failed, approvals: await loadApprovals(db, ctx) });
    }));
};

export default copilotRoutes;
