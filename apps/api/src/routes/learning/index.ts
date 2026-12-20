/**
 * /api/v1/learning: the learning loop and the AI quality view (migration 72). The workspace comes from x-workspace-id (verified by the guard). Errors are
 * `{ success:false, error:{ code, message } }`; validation errors add `violations[]`. Ids in URLs are looked up inside the workspace (a foreign and a missing id
 * are the same 404). Everything here proposes or measures: no route sends, starts or applies anything by itself. Accepting needs an admin or owner.
 *
 *   GET    /overview                       { counts{signals,proposals}, settings, budget, last_scan_at, permissions }
 *   GET    /summary                        { proposals_open, oldest, signals_qualifying } for the Docs strip and Today
 *   GET    /settings    PUT /settings      weekly scan, the minimum occurrences, the default experiment sample (admin to change)
 *   POST   /scan                           member+: collect signals, then propose within the Brain's model budget -> { scan, proposals{state,created[],suppressed,dropped[],message} }
 *   GET    /signals?status=&kind=          the redacted signals with their counts and whether they reach the minimum
 *   POST   /signals/:id/dismiss|reopen     member+
 *   GET    /proposals?status=&kind=        proposals with their diff lines and the signals they cite
 *   GET    /proposals/:id
 *   POST   /proposals/:id/accept           admin+: { edits?{title,body} } runs it through the existing service, ledger row with Undo (agent/actions/undo)
 *   POST   /proposals/:id/dismiss          member+: { note? } remembered for 30 days
 *   POST   /proposals/dismiss              member+: { ids[] } bulk
 *   GET    /experiments    POST /experiments            create a proposed experiment (member+)
 *   GET    /experiments/:id                arms with live numbers and the honest comparison
 *   POST   /experiments/:id/setup          admin+: create the variant B template
 *   POST   /experiments/:id/arms/:label    admin+: { campaign_id } assign the campaign that uses that text (starts nothing)
 *   POST   /experiments/:id/stop|dismiss   admin+ | member+
 *   POST   /experiments/:id/adopt          member+: turn a winner into an improvement proposal
 *   GET    /quality?days=                  the AI quality summary (read only)
 *   POST   /quality/golden                 admin+: { mode: fake | real } run Pluto scenarios (tool calls are recorded, never executed)
 *   GET    /quality/golden/:id             one run with every scenario's verdict
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { LEARNING_RANGES } from "../../lib/learning.js";
import { getBrainLlm } from "../../services/brain-check/sweep.js";
import { budgetView } from "../../services/brain-check/settings.service.js";
import { LearningError, missingTable, notFound, permissionsOf, type LearningCtx } from "../../services/learning/common.js";
import { getSettings, listSignals, dismissSignal, reopenSignal, scanSignals, signalCounts, updateSettings } from "../../services/learning/signals.service.js";
import { acceptProposal, dismissMany, dismissProposal, generateProposals, getProposal, listProposals, openProposalCount, proposalCounts, syncProposals } from "../../services/learning/proposals.service.js";
import { assignArm, createExperiment, dismissExperiment, getExperiment, listExperiments, proposeAdoption, setupVariants, stopExperiment } from "../../services/learning/experiments.service.js";
import { qualitySummary } from "../../services/learning/quality.service.js";
import { getGoldenRun, runGolden } from "../../services/learning/golden.service.js";
import "../../services/learning/briefing-source.js";

const idParam = z.object({ id: z.string().min(1).max(64) });
const armParam = z.object({ id: z.string().min(1).max(64), label: z.enum(["A", "B"]) });
const signalsQuery = z.object({ status: z.enum(["all", "new", "used", "dismissed"]).optional(), kind: z.string().max(24).optional() }).strict();
const proposalsQuery = z.object({ status: z.enum(["all", "proposed", "accepted", "dismissed", "stale"]).optional(), kind: z.string().max(32).optional() }).strict();
const acceptBody = z.object({ edits: z.object({ title: z.string().trim().min(1).max(300).optional(), body: z.string().trim().min(1).max(1500).optional() }).strict().optional() }).strict();
const dismissBody = z.object({ note: z.string().trim().max(300).nullish() }).strict();
const bulkBody = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(100) }).strict();
const settingsBody = z.object({
    weekly_enabled: z.boolean().optional(),
    min_occurrences: z.number().int().min(LEARNING_RANGES.min_occurrences.min).max(LEARNING_RANGES.min_occurrences.max).optional(),
    experiment_min_sample: z.number().int().min(LEARNING_RANGES.experiment_min_sample.min).max(LEARNING_RANGES.experiment_min_sample.max).optional(),
}).strict();
const experimentBody = z.object({
    name: z.string().trim().min(1).max(160), hypothesis: z.string().trim().max(500).nullish(), template_id: z.string().min(1).max(64), variant_text: z.string().trim().min(1).max(2000),
    metric: z.enum(["reply_rate", "acceptance_rate"]), min_sample: z.number().int().optional(), stop_rule: z.enum(["min_sample", "manual"]).optional(),
}).strict();
const assignBody = z.object({ campaign_id: z.string().min(1).max(64) }).strict();
const qualityQuery = z.object({ days: z.coerce.number().int().min(14).max(180).optional() }).strict();
const goldenBody = z.object({ mode: z.enum(["fake", "real"]) }).strict();

const learningRoutes = async (fastify: any) => {
    // fetch clients send content-type json with an empty body on POSTs that carry nothing
    fastify.removeContentTypeParser("application/json");
    fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_request: any, body: any, done: any) => {
        if (body === "" || body === undefined) return done(null, undefined);
        try { done(null, JSON.parse(body as string)); } catch (err: any) { err.statusCode = 400; done(err, undefined); }
    });
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const ctxOf = (request: any): LearningCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });
    const ok = (data: unknown) => ({ success: true, data });
    const handle = (fn: (request: any, reply: any, ctx: LearningCtx) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply, ctxOf(request));
        } catch (err: any) {
            if (err instanceof LearningError) {
                if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.data ?? {}) });
            }
            if (missingTable(err)) return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "The learning loop needs database migration 72." } });
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(zodViolations(r.error)));
        return null;
    };
    const P = "/api/v1/learning";

    fastify.get(`${P}/overview`, handle(async (_req, _reply, ctx) => {
        const settings = await getSettings(ctx.workspaceId);
        await syncProposals(ctx.workspaceId).catch(() => {});
        const [signals, proposals, budget] = await Promise.all([signalCounts(ctx.workspaceId, settings.min_occurrences), proposalCounts(ctx.workspaceId), budgetView(ctx.workspaceId).catch(() => null)]);
        return ok({ settings, signals, proposals, budget, last_scan_at: settings.last_scan_at, permissions: permissionsOf(ctx) });
    }));
    fastify.get(`${P}/summary`, handle(async (_req, _reply, ctx) => {
        const settings = await getSettings(ctx.workspaceId);
        const [open, signals] = await Promise.all([openProposalCount(ctx.workspaceId), signalCounts(ctx.workspaceId, settings.min_occurrences)]);
        return ok({ proposals_open: open.n, oldest: open.oldest, signals_qualifying: signals.qualifying });
    }));
    fastify.get(`${P}/settings`, handle(async (_req, _reply, ctx) => ok(await getSettings(ctx.workspaceId))));
    fastify.put(`${P}/settings`, handle(async (req, reply, ctx) => {
        const b = parse(settingsBody, req.body, reply);
        if (!b) return;
        return ok(await updateSettings(ctx, b));
    }));

    fastify.post(`${P}/scan`, handle(async (_req, _reply, ctx) => {
        if (ctx.role === "viewer") throw new LearningError(403, "forbidden", "Viewers can read this but cannot look for improvements");
        const scan = await scanSignals(ctx);
        const proposals = await generateProposals(ctx, { llm: getBrainLlm() }, { source: "manual" });
        return ok({ scan, proposals });
    }));

    fastify.get(`${P}/signals`, handle(async (req, reply, ctx) => {
        const q = parse(signalsQuery, req.query, reply);
        if (!q) return;
        const settings = await getSettings(ctx.workspaceId);
        return ok({ signals: await listSignals(ctx, q), min_occurrences: settings.min_occurrences });
    }));
    fastify.post(`${P}/signals/:id/dismiss`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ signal: await dismissSignal(ctx, p.id) });
    }));
    fastify.post(`${P}/signals/:id/reopen`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ signal: await reopenSignal(ctx, p.id) });
    }));

    fastify.get(`${P}/proposals`, handle(async (req, reply, ctx) => {
        const q = parse(proposalsQuery, req.query, reply);
        if (!q) return;
        return ok({ proposals: await listProposals(ctx, q) });
    }));
    fastify.post(`${P}/proposals/dismiss`, handle(async (req, reply, ctx) => {
        const b = parse(bulkBody, req.body, reply);
        if (!b) return;
        return ok(await dismissMany(ctx, b.ids));
    }));
    fastify.get(`${P}/proposals/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ proposal: await getProposal(ctx, p.id) });
    }));
    fastify.post(`${P}/proposals/:id/accept`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply); const b = parse(acceptBody, req.body, reply);
        if (!p || !b) return;
        return ok(await acceptProposal(ctx, p.id, b));
    }));
    fastify.post(`${P}/proposals/:id/dismiss`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply); const b = parse(dismissBody, req.body, reply);
        if (!p || !b) return;
        return ok({ proposal: await dismissProposal(ctx, p.id, b) });
    }));

    fastify.get(`${P}/experiments`, handle(async (_req, _reply, ctx) => ok({ experiments: await listExperiments(ctx) })));
    fastify.post(`${P}/experiments`, handle(async (req, reply, ctx) => {
        const b = parse(experimentBody, req.body, reply);
        if (!b) return;
        return reply.code(201).send(ok({ experiment: await createExperiment(ctx, b as any) }));
    }));
    fastify.get(`${P}/experiments/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ experiment: await getExperiment(ctx, p.id) });
    }));
    fastify.post(`${P}/experiments/:id/setup`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ experiment: await setupVariants(ctx, p.id) });
    }));
    fastify.post(`${P}/experiments/:id/arms/:label`, handle(async (req, reply, ctx) => {
        const p = parse(armParam, req.params, reply); const b = parse(assignBody, req.body, reply);
        if (!p || !b) return;
        return ok({ experiment: await assignArm(ctx, p.id, p.label, b.campaign_id) });
    }));
    fastify.post(`${P}/experiments/:id/stop`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ experiment: await stopExperiment(ctx, p.id) });
    }));
    fastify.post(`${P}/experiments/:id/dismiss`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ experiment: await dismissExperiment(ctx, p.id) });
    }));
    fastify.post(`${P}/experiments/:id/adopt`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok(await proposeAdoption(ctx, p.id));
    }));

    fastify.get(`${P}/quality`, handle(async (req, reply, ctx) => {
        const q = parse(qualityQuery, req.query, reply);
        if (!q) return;
        return ok(await qualitySummary(ctx, { days: q.days }));
    }));
    fastify.post(`${P}/quality/golden`, handle(async (req, reply, ctx) => {
        const b = parse(goldenBody, req.body, reply);
        if (!b) return;
        return ok({ run: await runGolden(ctx, b) });
    }));
    fastify.get(`${P}/quality/golden/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        const run = await getGoldenRun(ctx.workspaceId, p.id);
        if (!run) throw notFound("Run");
        return ok({ run });
    }));
};

export default learningRoutes;
