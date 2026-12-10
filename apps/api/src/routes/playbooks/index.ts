/**
 * /api/v1/playbooks: rules "when X happens, propose Y" (migration 70). The workspace comes from x-workspace-id (verified by the guard). Errors are
 * `{ success:false, error:{ code, message } }`; validation errors add `violations[]`. Viewers read, members approve what playbooks propose, admins and owners
 * create, edit, switch on and off, compile and change the settings. Ids in URLs are looked up inside the workspace (foreign and missing ids are the same 404).
 * A playbook never sends a message, books without a click, starts or stops a campaign or touches a limit: it proposes, and a person approves.
 *
 *   GET    /overview                         { settings, waiting, proposals_last_24h, playbooks_on, playbooks_total, permissions }
 *   GET    /settings    PUT /settings        { kill_switch, daily_cap (1..500, default 50), quiet_start, quiet_end, timezone }   admin to change
 *   GET    /                                 { playbooks:[{ id, name, status, source, scope, rule_count, needs_review, sop_changed, waiting, last_triggered_at ... }] }
 *   POST   /                                 { name, description?, scope?, rules? } -> { playbook } (a draft)
 *   GET    /:id                              { playbook:{ ..., rules:[Rule] } }   Rule: trigger, conditions, conditions_text[], actions, actions_text[], autonomy, cooldown_hours, max_per_lead_per_week, delay_minutes, review_state, source, sop_changed
 *   PATCH  /:id                              { name?, description?, scope?, revision? }
 *   POST   /:id/status                       { status: on|off, revision? }  422 needs_review | no_active_rules
 *   DELETE /:id                              (must be off or draft)
 *   POST   /:id/rules   PUT /:id/rules/:rid  DELETE /:id/rules/:rid   POST /:id/rules/order { order[] }   POST /:id/rules/:rid/review { decision: accept|dismiss, edits? }
 *   GET    /:id/runs                         { runs:[{ status, reason_text, subject, actions, executed, waiting }] }
 *   GET    /test-targets                     recent leads, meetings and deals to test with
 *   POST   /:id/test                         { target:{ type: lead|booking|deal, id } } -> what WOULD be proposed; writes nothing
 *   GET    /templates   POST /templates/:key/enable { name? } -> { playbook } (a draft)
 *   POST   /compile                          admin: read the SOPs, create a draft playbook of rules that need review
 *   GET    /actions?status=waiting|done|all&lead_id|person_id|deal_id|playbook_id   { total, actions:[Action] }
 *   GET    /approvals                        the aggregator for the approvals inbox: { source:"playbook", total, items[] }
 *   POST   /actions/:id/approve              { edits?, confirm_flags? } -> { action }; 409 flags_unconfirmed { flags } | in_progress | expired, 422 refusals
 *   POST   /actions/:id/skip   POST /actions/:id/undo   POST /actions/:id/slots (new offered times)   POST /actions/approve-internal { lead_id?|deal_id?|person_id? }
 *   POST   /meetings/:bookingId/result       { result: went_well | not_now } how a held meeting went
 *   GET    /meeting-prompts?lead_id|person_id  held meetings nobody said anything about
 */
import { requestIp } from "../../lib/geo.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { PLAYBOOK_LIMITS } from "../../lib/playbooks.js";
import { PlaybookError, getSettings, missingTable, permissionsOf, updateSettings, type PbCtx } from "../../services/playbooks/common.js";
import { addRule, createPlaybook, deletePlaybook, deleteRule, getPlaybook, listPlaybooks, reorderRules, reviewRule, setPlaybookStatus, updatePlaybook, updateRule } from "../../services/playbooks/store.service.js";
import { approveAction, approveInternal, getAction, listActions, listPlaybookApprovals, refreshSlots, skipAction, undoAction } from "../../services/playbooks/actions.service.js";
import { dryRunPlaybook, listTestTargets } from "../../services/playbooks/dry-run.js";
import { listRuns, markMeetingResult, meetingPrompts, overview } from "../../services/playbooks/history.service.js";
import { enableTemplate, listTemplates } from "../../services/playbooks/templates.service.js";
import { compileFromSops } from "../../services/playbooks/compile.service.js";
import { withKeepAlive } from "../../lib/keep-alive-route.js";
import { getBrainLlm } from "../../services/brain-check/sweep.js";
import { meteredLlm } from "../../services/ai-credits/meter.js";

const idParam = z.object({ id: z.string().min(1).max(64) });
const ruleParam = z.object({ id: z.string().min(1).max(64), ruleId: z.string().min(1).max(64) });
const patchBody = z.object({
    name: z.string().trim().min(1).max(PLAYBOOK_LIMITS.name).optional(), description: z.string().trim().max(PLAYBOOK_LIMITS.description).nullable().optional(),
    scope: z.object({ type: z.enum(["workspace", "segment", "campaign"]), id: z.string().trim().min(1).max(64).optional() }).strict().optional(), revision: z.number().int().min(1).optional(),
}).strict();
const statusBody = z.object({ status: z.enum(["on", "off"]), revision: z.number().int().min(1).optional() }).strict();
const orderBody = z.object({ order: z.array(z.string().min(1).max(64)).min(1).max(PLAYBOOK_LIMITS.rules) }).strict();
const reviewBody = z.object({ decision: z.enum(["accept", "dismiss"]), edits: z.record(z.unknown()).optional() }).strict();
const settingsBody = z.object({
    kill_switch: z.boolean().optional(), daily_cap: z.number().int().min(PLAYBOOK_LIMITS.daily_cap.min).max(PLAYBOOK_LIMITS.daily_cap.max).optional(),
    quiet_start: z.number().int().min(0).max(23).nullable().optional(), quiet_end: z.number().int().min(0).max(23).nullable().optional(), timezone: z.string().trim().min(1).max(64).optional(),
}).strict();
const testBody = z.object({ target: z.object({ type: z.enum(["lead", "booking", "deal"]), id: z.string().min(1).max(64) }).strict() }).strict();
const enableBody = z.object({ name: z.string().trim().min(1).max(PLAYBOOK_LIMITS.name).optional() }).strict();
const actionsQuery = z.object({
    status: z.enum(["waiting", "done", "all"]).optional(), lead_id: z.string().min(1).max(64).optional(), person_id: z.string().min(1).max(64).optional(), deal_id: z.string().min(1).max(64).optional(),
    playbook_id: z.string().min(1).max(64).optional(), run_id: z.string().min(1).max(64).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();
const approveBody = z.object({ edits: z.record(z.unknown()).optional(), confirm_flags: z.boolean().optional() }).strict();
const internalBody = z.object({ lead_id: z.string().min(1).max(64).optional(), deal_id: z.string().min(1).max(64).optional(), person_id: z.string().min(1).max(64).optional() }).strict();
const resultBody = z.object({ result: z.enum(["went_well", "not_now"]) }).strict();
const promptsQuery = z.object({ lead_id: z.string().min(1).max(64).optional(), person_id: z.string().min(1).max(64).optional() }).strict();
const runsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }).strict();
const aId = z.object({ id: z.string().min(1).max(64) });

const hashKey = (v: unknown) => createHash("sha256").update(String(v ?? "")).digest("hex").slice(0, 24);
const limited = (max: number, prefix: string) => ({ config: { rateLimit: { max, timeWindow: 60 * 1000, keyGenerator: (req: any) => `${prefix}:${hashKey(req.headers.authorization || req.headers.cookie || requestIp(req))}` } } });

const playbooksRoutes = async (fastify: any) => {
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

    const ctxOf = (request: any): PbCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });
    const ok = (data: Record<string, unknown>) => ({ success: true, ...data });
    const handle = (fn: (request: any, reply: any, ctx: PbCtx) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply, ctxOf(request));
        } catch (err: any) {
            if (err instanceof PlaybookError) {
                if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.data ?? {}) });
            }
            if (missingTable(err)) return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Playbooks need database migration 70." } });
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(zodViolations(r.error)));
        return null;
    };
    const P = "/api/v1/playbooks";

    fastify.get(`${P}/overview`, handle(async (_q, reply, ctx) => reply.send(ok(await overview(ctx)))));
    fastify.get(`${P}/settings`, handle(async (_q, reply, ctx) => reply.send(ok({ settings: await getSettings(ctx.workspaceId), permissions: permissionsOf(ctx) }))));
    fastify.put(`${P}/settings`, handle(async (req, reply, ctx) => {
        const b = parse(settingsBody, req.body, reply);
        if (!b) return;
        return reply.send(ok({ settings: await updateSettings(ctx, b) }));
    }));

    fastify.get(`${P}/templates`, handle(async (_q, reply, ctx) => reply.send(ok({ templates: await listTemplates(ctx) }))));
    fastify.post(`${P}/templates/:key/enable`, handle(async (req, reply, ctx) => {
        const key = parse(z.object({ key: z.string().min(1).max(48) }), req.params, reply);
        const b = parse(enableBody, req.body, reply);
        if (!key || !b) return;
        return reply.code(201).send(ok({ playbook: await enableTemplate(ctx, key.key, b.name) }));
    }));
    // a model that thinks can take minutes: the answer is kept alive past the web proxy's 100 seconds (see lib/keep-alive-route.ts)
    fastify.post(`${P}/compile`, limited(5, "pb-compile"), withKeepAlive(handle(async (req, reply, ctx) => reply.code(201).send(ok(await compileFromSops(ctx, { llm: meteredLlm(getBrainLlm(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "knowledge.playbooks", idempotencyKey: `pb-compile:${req.id}` }) }))))));

    fastify.get(`${P}/test-targets`, handle(async (_q, reply, ctx) => reply.send(ok(await listTestTargets(ctx)))));
    fastify.get(`${P}/meeting-prompts`, handle(async (req, reply, ctx) => {
        const q = parse(promptsQuery, req.query, reply);
        if (!q) return;
        return reply.send(ok({ prompts: await meetingPrompts(ctx, q) }));
    }));
    fastify.post(`${P}/meetings/:id/result`, limited(30, "pb-result"), handle(async (req, reply, ctx) => {
        const p = parse(aId, req.params, reply);
        const b = parse(resultBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok(await markMeetingResult(ctx, p.id, b.result, { llm: getBrainLlm(), log: req.log })));
    }));

    // ---- proposals --------------------------------------------------------------------------------------------------
    fastify.get(`${P}/actions`, handle(async (req, reply, ctx) => {
        const q = parse(actionsQuery, req.query, reply);
        if (!q) return;
        return reply.send(ok(await listActions(ctx, q)));
    }));
    fastify.get(`${P}/approvals`, handle(async (_q, reply, ctx) => reply.send(ok(await listPlaybookApprovals(ctx)))));
    fastify.post(`${P}/actions/approve-internal`, limited(20, "pb-actions"), handle(async (req, reply, ctx) => {
        const b = parse(internalBody, req.body, reply);
        if (!b) return;
        return reply.send(ok(await approveInternal(ctx, b)));
    }));
    fastify.get(`${P}/actions/:id`, handle(async (req, reply, ctx) => {
        const p = parse(aId, req.params, reply);
        if (!p) return;
        return reply.send(ok({ action: await getAction(ctx, p.id) }));
    }));
    fastify.post(`${P}/actions/:id/approve`, limited(60, "pb-actions"), handle(async (req, reply, ctx) => {
        const p = parse(aId, req.params, reply);
        const b = parse(approveBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok({ action: await approveAction(ctx, p.id, b) }));
    }));
    fastify.post(`${P}/actions/:id/skip`, handle(async (req, reply, ctx) => {
        const p = parse(aId, req.params, reply);
        if (!p) return;
        return reply.send(ok({ action: await skipAction(ctx, p.id) }));
    }));
    fastify.post(`${P}/actions/:id/slots`, limited(20, "pb-actions"), handle(async (req, reply, ctx) => {
        const p = parse(aId, req.params, reply);
        if (!p) return;
        return reply.send(ok({ action: await refreshSlots(ctx, p.id) }));
    }));
    fastify.post(`${P}/actions/:id/undo`, limited(30, "pb-actions"), handle(async (req, reply, ctx) => {
        const p = parse(aId, req.params, reply);
        if (!p) return;
        return reply.send(ok({ action: await undoAction(ctx, p.id) }));
    }));

    // ---- playbooks and rules ---------------------------------------------------------------------------------------------
    fastify.get(P, handle(async (_q, reply, ctx) => reply.send(ok({ playbooks: await listPlaybooks(ctx) }))));
    fastify.post(P, handle(async (req, reply, ctx) => reply.code(201).send(ok({ playbook: await createPlaybook(ctx, req.body) }))));
    fastify.get(`${P}/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return reply.send(ok({ playbook: await getPlaybook(ctx, p.id), permissions: permissionsOf(ctx) }));
    }));
    fastify.patch(`${P}/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(patchBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok({ playbook: await updatePlaybook(ctx, p.id, b) }));
    }));
    fastify.post(`${P}/:id/status`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(statusBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok({ playbook: await setPlaybookStatus(ctx, p.id, b.status, b.revision) }));
    }));
    fastify.delete(`${P}/:id`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return reply.send(ok(await deletePlaybook(ctx, p.id)));
    }));
    fastify.post(`${P}/:id/rules`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        if (!p) return;
        return reply.code(201).send(ok({ playbook: await addRule(ctx, p.id, req.body) }));
    }));
    fastify.post(`${P}/:id/rules/order`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(orderBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok({ playbook: await reorderRules(ctx, p.id, b.order) }));
    }));
    fastify.put(`${P}/:id/rules/:ruleId`, handle(async (req, reply, ctx) => {
        const p = parse(ruleParam, req.params, reply);
        if (!p) return;
        return reply.send(ok({ playbook: await updateRule(ctx, p.id, p.ruleId, req.body) }));
    }));
    fastify.delete(`${P}/:id/rules/:ruleId`, handle(async (req, reply, ctx) => {
        const p = parse(ruleParam, req.params, reply);
        if (!p) return;
        return reply.send(ok({ playbook: await deleteRule(ctx, p.id, p.ruleId) }));
    }));
    fastify.post(`${P}/:id/rules/:ruleId/review`, handle(async (req, reply, ctx) => {
        const p = parse(ruleParam, req.params, reply);
        const b = parse(reviewBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok({ playbook: await reviewRule(ctx, p.id, p.ruleId, b.decision, b.edits) }));
    }));
    fastify.get(`${P}/:id/runs`, handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const q = parse(runsQuery, req.query, reply);
        if (!p || !q) return;
        return reply.send(ok({ runs: await listRuns(ctx, p.id, q) }));
    }));
    fastify.post(`${P}/:id/test`, limited(30, "pb-test"), handle(async (req, reply, ctx) => {
        const p = parse(idParam, req.params, reply);
        const b = parse(testBody, req.body, reply);
        if (!p || !b) return;
        return reply.send(ok(await dryRunPlaybook(ctx, p.id, b.target)));
    }));
};

export default playbooksRoutes;
