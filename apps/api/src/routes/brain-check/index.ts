/**
 * /api/v1/brain-check: the Company Brain's audit (Brain Check) and "Fill from your SOPs" (migration 68). The workspace comes from x-workspace-id (verified
 * by the guard). Errors are `{ success:false, error:{ code, message } }`; validation errors add `violations[]`. Viewers read, members run checks and
 * dismiss or snooze findings, admins and owners apply fixes, decide on proposals and change the settings. Ids in URLs are looked up inside the workspace
 * (a foreign and a missing id are the same 404).
 *
 *   GET    /overview                         { last_run, running, open{high,medium,low,info}, dismissed, snoozed, fixed, todo[], budget, settings, pending_change, permissions }
 *   GET    /summary                          { score, high, open, last_run_at } for the Docs header strip
 *   POST   /runs                             { include_model?, force? } run the check now (member+) -> { run, reused }
 *   GET    /runs                             recent runs
 *   GET    /findings?status=&area=&severity= findings (status all|open|dismissed|snoozed|fixed)
 *   POST   /findings/:id/dismiss             { note? }       member+
 *   POST   /findings/:id/snooze              { days }        member+
 *   POST   /findings/:id/reopen                              member+
 *   POST   /findings/:id/fix/preview                         what the fix would change (any role)
 *   POST   /findings/:id/fix                 { edits? }      admin+: runs the fix through the same services as the screens, ledger row with undo
 *   GET    /settings    PUT /settings        model checks, weekly run, budgets (admin to change)
 *   GET    /fill                             the latest proposal sets, the "SOP changed" banner, the budget
 *   POST   /fill                             { force? } fill from the SOPs (member+): creates a profile_fill and a settings_sync set, applies nothing
 *   GET    /fill/:id                         one proposal set
 *   POST   /fill/:id/decide                  { decisions:[{ entry_id, action: accept|dismiss, value?, edits? }], revision? } admin+
 * Undo of a fix goes through the existing POST /api/v1/agent/actions/undo with the action_id the fix returned.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { BRAIN_BUDGET_RANGES } from "../../lib/brain-check.js";
import { BrainError, missingTable, type BrainCtx } from "../../services/brain-check/common.js";
import { getBrainLlm } from "../../services/brain-check/sweep.js";
import { meteredLlm } from "../../services/ai-credits/meter.js";
import { applyFindingFix, dismissFinding, getOverview, listFindings, listRuns, previewFindingFix, reopenFinding, runBrainCheck, snoozeFinding } from "../../services/brain-check/run.service.js";
import { decide, getFillOverview, getProposal, runFill } from "../../services/brain-check/fill.service.js";
import { getSettings, updateSettings } from "../../services/brain-check/settings.service.js";
import { query, queryOne } from "@plutomis/db";
import { withKeepAlive } from "../../lib/keep-alive-route.js";

const idParam = z.object({ id: z.string().min(1).max(64) });
const runBody = z.object({ include_model: z.boolean().optional(), force: z.boolean().optional() }).strict();
const noteBody = z.object({ note: z.string().trim().max(300).nullish() }).strict();
const snoozeBody = z.object({ days: z.number().int().min(1).max(90) }).strict();
const fixBody = z.object({ edits: z.record(z.unknown()).optional() }).strict();
const findingsQuery = z.object({
    status: z.enum(["all", "open", "dismissed", "snoozed", "fixed"]).optional(), area: z.string().max(24).optional(), severity: z.enum(["high", "medium", "low", "info"]).optional(),
}).strict();
const num = (k: keyof typeof BRAIN_BUDGET_RANGES) => z.number().int().min(BRAIN_BUDGET_RANGES[k].min).max(BRAIN_BUDGET_RANGES[k].max).nullable().optional();
const settingsBody = z.object({
    model_checks_enabled: z.boolean().optional(), weekly_enabled: z.boolean().optional(),
    run_max_calls: num("run_max_calls"), fill_max_calls: num("fill_max_calls"), day_max_calls: num("day_max_calls"), day_max_tokens: num("day_max_tokens"),
}).strict();
const fillBody = z.object({ force: z.boolean().optional() }).strict();
const decideBody = z.object({
    revision: z.number().int().min(0).optional(),
    decisions: z.array(z.object({ entry_id: z.string().min(1).max(40), action: z.enum(["accept", "dismiss"]), value: z.unknown().optional(), edits: z.record(z.unknown()).optional() }).strict()).min(1).max(100),
}).strict();

const brainCheckRoutes = async (fastify: any) => {
    // DELETE-less API, but fetch clients send content-type json with an empty body on POSTs that carry nothing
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

    const ctxOf = (request: any): BrainCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });
    const ok = (data: unknown) => ({ success: true, data });
    const handle = (fn: (request: any, reply: any, ctx: BrainCtx) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply, ctxOf(request));
        } catch (err: any) {
            if (err instanceof BrainError) {
                if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.data ?? {}) });
            }
            if (missingTable(err)) return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "The Brain check needs database migration 68." } });
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(zodViolations(r.error)));
        return null;
    };
    const P = "/api/v1/brain-check";

    fastify.get(`${P}/overview`, handle(async (_req, _reply, ctx) => ok(await getOverview(ctx))));

    fastify.get(`${P}/summary`, handle(async (_req, _reply, ctx) => {
        const last = (await queryOne(`SELECT score, started_at, model_state FROM brain_check_runs WHERE workspace_id = ? AND status = 'done' ORDER BY started_at DESC, id DESC LIMIT 1`, [ctx.workspaceId])) as any;
        const rows = (await query(`SELECT severity, COUNT(*) AS n FROM brain_check_findings WHERE workspace_id = ? AND status = 'open' GROUP BY severity`, [ctx.workspaceId])) as any[];
        const n = (s: string) => Number(rows.find((r) => r.severity === s)?.n ?? 0);
        return ok({ has_run: !!last, score: last ? Number(last.score) : null, high: n("high"), open: n("high") + n("medium") + n("low") + n("info"), last_run_at: last ? new Date(last.started_at).toISOString() : null });
    }));

    fastify.post(`${P}/runs`, handle(async (req, reply, ctx) => {
        const body = parse(runBody, req.body, reply);
        if (!body) return;
        return ok(await runBrainCheck(ctx, { llm: meteredLlm(getBrainLlm(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "knowledge.brain_run", idempotencyKey: `brain-run:${req.id}` }) }, { trigger: "manual", include_model: body.include_model, force: body.force }));
    }));
    fastify.get(`${P}/runs`, handle(async (_req, _reply, ctx) => ok({ runs: await listRuns(ctx) })));

    fastify.get(`${P}/findings`, handle(async (req, reply, ctx) => {
        const q = parse(findingsQuery, req.query, reply);
        if (!q) return;
        return ok({ findings: await listFindings(ctx, q) });
    }));
    fastify.post(`${P}/findings/:id/dismiss`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply); const b = parse(noteBody, req.body, reply);
        if (!p || !b) return;
        return ok({ finding: await dismissFinding(ctx, p.id, b.note) });
    }));
    fastify.post(`${P}/findings/:id/snooze`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply); const b = parse(snoozeBody, req.body, reply);
        if (!p || !b) return;
        return ok({ finding: await snoozeFinding(ctx, p.id, b.days) });
    }));
    fastify.post(`${P}/findings/:id/reopen`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ finding: await reopenFinding(ctx, p.id) });
    }));
    fastify.post(`${P}/findings/:id/fix/preview`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok(await previewFindingFix(ctx, p.id));
    }));
    fastify.post(`${P}/findings/:id/fix`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply); const b = parse(fixBody, req.body, reply);
        if (!p || !b) return;
        return ok(await applyFindingFix(ctx, p.id, b));
    }));

    fastify.get(`${P}/settings`, handle(async (_req, _reply, ctx) => ok(await getSettings(ctx.workspaceId))));
    fastify.put(`${P}/settings`, handle(async (req, reply, ctx) => {
        const b = parse(settingsBody, req.body, reply);
        if (!b) return;
        return ok(await updateSettings(ctx, b));
    }));

    fastify.get(`${P}/fill`, handle(async (_req, _reply, ctx) => ok(await getFillOverview(ctx))));
    // a model that thinks can take minutes: the answer is kept alive past the web proxy's 100 seconds (see lib/keep-alive-route.ts)
    fastify.post(`${P}/fill`, withKeepAlive(handle(async (req, reply, ctx) => {
        const b = parse(fillBody, req.body, reply);
        if (!b) return;
        return ok(await runFill(ctx, { llm: meteredLlm(getBrainLlm(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "knowledge.fill", idempotencyKey: `brain-fill:${req.id}` }) }, { force: b.force }));
    })));
    fastify.get(`${P}/fill/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok(await getProposal(ctx, p.id));
    }));
    fastify.post(`${P}/fill/:id/decide`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply); const b = parse(decideBody, req.body, reply);
        if (!p || !b) return;
        return ok(await decide(ctx, p.id, { decisions: b.decisions as any, revision: b.revision }));
    }));
};

export default brainCheckRoutes;
