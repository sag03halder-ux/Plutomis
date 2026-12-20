/**
 * /api/v1/copilot/... the proactive Pluto (migration 71). The workspace comes from x-workspace-id (verified by the guard); the role is the verified one.
 * Errors are `{ success:false, error:{ code, message } }`; validation errors add `violations[]`. A briefing and an interview can only be read by the person
 * they are for: a foreign or missing id is the same 404. Nothing here sends a message, starts a campaign or changes a limit.
 *
 *   GET  /copilot/briefings                          { briefings[] }  the person's newest briefings
 *   GET  /copilot/briefings/current?kind=daily       { briefing | null, prefs }
 *   POST /copilot/briefings/generate  { kind }       { briefing, created }  the briefing of this period (the same one when it exists)
 *   POST /copilot/briefings/:id/read                 { briefing }
 *   GET  /copilot/proactive/prefs                    { prefs, defaults }
 *   PUT  /copilot/proactive/prefs     { briefing_cadence?, briefing_hour?, tz?, quiet_days?, bell? }  { prefs }
 *   GET  /copilot/alerts                             { alerts[], heavy_ready, config?, specs }
 *   PUT  /copilot/alerts/settings     { cooldown_hours?, types?, revision? }  owner or admin
 *   GET  /copilot/setup                              { setup }  score, items, next step, whether this person closed the card
 *   POST /copilot/setup/skip          { key, skip }  { setup }
 *   POST /copilot/setup/card          { closed }     { setup }
 *   POST /copilot/setup/local-calendar { on }        owner or admin
 *   GET  /copilot/interview                          { interview | null, steps }
 *   POST /copilot/interview/start                    { interview, resumed }
 *   PUT  /copilot/interview/:id/answer { step, key, value }   { interview }
 *   POST /copilot/interview/:id/step   { step }      { interview }
 *   POST /copilot/interview/:id/skip   { step, skip } { interview }
 *   POST /copilot/interview/:id/review               { interview }
 *   POST /copilot/interview/:id/finish               { interview }  proposals only, nothing applied
 *   DELETE /copilot/interview/:id                    { deleted }
 *   DELETE /copilot/interview                        { deleted }  all of this person's interview data in this workspace
 *   GET  /copilot/plans/:id/checklist                { checklist | null }  what is still needed before pressing Start, for the campaign a plan made
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody } from "../../lib/limits-zod.js";
import { realDb } from "../../services/business-profile/profile.service.js";
import { ProactiveError, migrationMissing } from "../../services/proactive/common.js";
import { ensureBriefing, currentBriefing, listBriefings, markBriefingRead } from "../../services/proactive/briefing.service.js";
import { listAlerts } from "../../services/proactive/alerts.service.js";
import { defaultPrefs, loadAlertConfig, loadPrefs, saveAlertConfig, savePrefs, setSetupCardClosed } from "../../services/proactive/prefs.service.js";
import { chooseLocalCalendar, getSetupScore, skipSetupItem } from "../../services/proactive/setup.service.js";
import { deleteAllInterviews, deleteInterview, finishInterview, getInterview, saveAnswer, setStep, skipStep, startInterview, toReview } from "../../services/proactive/interview.service.js";
import { launchChecklist } from "../../services/proactive/launch.service.js";
import { PlanError, getPlan } from "../../services/copilot/plans.service.js";
import { ALERT_SPECS, ALERT_TYPES, COOLDOWN_HOURS } from "../../lib/proactive-alerts.js";
import { INTERVIEW } from "../../lib/interview.js";
import { planDeps } from "../copilot/index.js";

const idParam = z.object({ id: z.string().min(1).max(64) });
const kindQuery = z.object({ kind: z.enum(["daily", "weekly"]).optional() }).passthrough();
const kindBody = z.object({ kind: z.enum(["daily", "weekly"]) }).strict();
const skipBody = z.object({ key: z.string().min(1).max(40), skip: z.boolean() }).strict();
const closedBody = z.object({ closed: z.boolean() }).strict();
const onBody = z.object({ on: z.boolean() }).strict();
const stepBody = z.object({ step: z.string().min(1).max(24) }).strict();
const skipStepBody = z.object({ step: z.string().min(1).max(24), skip: z.boolean() }).strict();
const answerBody = z.object({ step: z.string().min(1).max(24), key: z.string().min(1).max(40), value: z.string().max(5000) }).strict();
const alertBody = z.object({ revision: z.number().int().min(0).optional() }).passthrough();

const proactiveRoutes = async (fastify: any) => {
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
            if (err instanceof ProactiveError || err instanceof PlanError) {
                const violations = (err as ProactiveError).violations;
                if (err.status === 400 && violations) return reply.code(400).send(violationBody(violations));
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            }
            if (migrationMissing(err)) return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "The proactive Pluto needs database migration 71." } });
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(r.error.issues.map((i) => ({ field: i.path.join(".") || "request", message: i.code === "unrecognized_keys" ? `${(i as any).keys.join(", ")} is not a field of this request` : i.message }))));
        return null;
    };

    // ---- briefings
    fastify.get("/api/v1/copilot/briefings", handle(async (_q, _r, ctx) => ok({ briefings: await listBriefings(db, ctx) })));
    fastify.get("/api/v1/copilot/briefings/current", handle(async (req, reply, ctx) => {
        const q = parse(kindQuery, req.query, reply);
        if (!q) return;
        const kind = q.kind ?? "daily";
        return ok({ briefing: ctx.role === "viewer" ? null : await currentBriefing(db, ctx, kind), prefs: await loadPrefs(db, ctx.workspaceId, ctx.userId), can_have_briefing: ctx.role !== "viewer" });
    }));
    fastify.post("/api/v1/copilot/briefings/generate", handle(async (req, reply, ctx) => {
        const b = parse(kindBody, req.body, reply);
        if (!b) return;
        return ok(await ensureBriefing(db, ctx, b.kind));
    }));
    fastify.post("/api/v1/copilot/briefings/:id/read", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ briefing: await markBriefingRead(db, ctx, p.id) });
    }));

    // ---- preferences
    fastify.get("/api/v1/copilot/proactive/prefs", handle(async (_q, _r, ctx) => ok({ prefs: await loadPrefs(db, ctx.workspaceId, ctx.userId), defaults: defaultPrefs() })));
    fastify.put("/api/v1/copilot/proactive/prefs", handle(async (req, _reply, ctx) => ok({ prefs: await savePrefs(db, ctx, req.body) })));

    // ---- alerts
    fastify.get("/api/v1/copilot/alerts", handle(async (_q, _r, ctx) => {
        const list = await listAlerts(db, ctx);
        const config = await loadAlertConfig(db, ctx.workspaceId);
        return ok({
            ...list, config, can_edit: ctx.role === "owner" || ctx.role === "admin",
            specs: ALERT_TYPES.map((t) => ({ type: t, label: ALERT_SPECS[t].label, description: ALERT_SPECS[t].description, kind: ALERT_SPECS[t].kind, params: ALERT_SPECS[t].params })),
            cooldown: COOLDOWN_HOURS,
        });
    }));
    fastify.put("/api/v1/copilot/alerts/settings", handle(async (req, reply, ctx) => {
        const body = parse(alertBody, req.body, reply);
        if (!body) return;
        const { revision, ...patch } = body as any;
        return ok({ config: await saveAlertConfig(db, ctx, patch, revision) });
    }));

    // ---- setup score
    const setupView = async (ctx: ReturnType<typeof ctxOf>, fresh = false) => {
        const prefs = await loadPrefs(db, ctx.workspaceId, ctx.userId);
        return getSetupScore(db, ctx.workspaceId, { fresh, cardClosed: prefs.setup_card_closed });
    };
    fastify.get("/api/v1/copilot/setup", handle(async (req, _r, ctx) => ok({ setup: await setupView(ctx, req.query?.fresh === "1") })));
    fastify.post("/api/v1/copilot/setup/skip", handle(async (req, reply, ctx) => {
        const b = parse(skipBody, req.body, reply);
        if (!b) return;
        await skipSetupItem(db, ctx, b.key, b.skip);
        return ok({ setup: await setupView(ctx) });
    }));
    fastify.post("/api/v1/copilot/setup/card", handle(async (req, reply, ctx) => {
        const b = parse(closedBody, req.body, reply);
        if (!b) return;
        await setSetupCardClosed(db, ctx, b.closed);
        return ok({ setup: await setupView(ctx) });
    }));
    fastify.post("/api/v1/copilot/setup/local-calendar", handle(async (req, reply, ctx) => {
        const b = parse(onBody, req.body, reply);
        if (!b) return;
        await chooseLocalCalendar(db, ctx, b.on);
        return ok({ setup: await setupView(ctx, true) });
    }));

    // ---- interview
    fastify.get("/api/v1/copilot/interview", handle(async (_q, _r, ctx) => ok({ interview: await getInterview(db, ctx), steps: INTERVIEW })));
    fastify.post("/api/v1/copilot/interview/start", handle(async (_q, _r, ctx) => ok(await startInterview(db, ctx))));
    fastify.put("/api/v1/copilot/interview/:id/answer", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(answerBody, req.body, reply);
        if (!p || !b) return;
        return ok({ interview: await saveAnswer(db, ctx, p.id, b) });
    }));
    fastify.post("/api/v1/copilot/interview/:id/step", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(stepBody, req.body, reply);
        if (!p || !b) return;
        return ok({ interview: await setStep(db, ctx, p.id, b.step) });
    }));
    fastify.post("/api/v1/copilot/interview/:id/skip", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(skipStepBody, req.body, reply);
        if (!p || !b) return;
        return ok({ interview: await skipStep(db, ctx, p.id, b.step, b.skip) });
    }));
    fastify.post("/api/v1/copilot/interview/:id/review", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ interview: await toReview(db, ctx, p.id) });
    }));
    fastify.post("/api/v1/copilot/interview/:id/finish", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return ok({ interview: await finishInterview(db, ctx, p.id, { plan: planDeps }) });
    }));
    fastify.delete("/api/v1/copilot/interview/:id", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        await deleteInterview(db, ctx, p.id);
        return ok({ deleted: 1 });
    }));
    fastify.delete("/api/v1/copilot/interview", handle(async (_q, _r, ctx) => ok({ deleted: await deleteAllInterviews(db, ctx) })));

    // ---- what is still needed before Start, for the campaign a plan made
    fastify.get("/api/v1/copilot/plans/:id/checklist", handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        const plan = await getPlan(db, ctx, p.id); // only the plan's own person: foreign and missing ids are the same 404
        const step = plan.steps.find((s) => s.kind === "create_campaign_draft" && s.status === "done" && s.entity?.type === "campaign");
        if (!step?.entity) return ok({ checklist: null });
        return ok({ checklist: await launchChecklist(db, ctx.workspaceId, step.entity.id) });
    }));
};

export default proactiveRoutes;
