/**
 * /api/v1/crm/*: people, companies, custom properties, tags, saved views, pipelines, deals, merges and the people
 * backfill (migration 39). Every route runs behind authenticate + verifyWorkspaceAccess; the workspace and the
 * caller's role come from the verified request, never from the body. A foreign or missing id answers 404 (the guard
 * does it for campaign ids, the services for the rest). Responses are { success: true, data } or
 * { success: false, error: { code, message } }, with `violations[]` on validation errors.
 *
 *   Pickers      POST people/list-options (lead sheets with their campaigns, counts per campaign state)
 *   Outreach     POST people/outreach-summary, POST people/outreach-export (CSV); people/list takes mode "outreach"
 *   People       POST people/list, GET people/:id, PATCH people/:id, GET people/:id/timeline, POST people/bulk-tag, POST people/bulk-owner
 *   Merge        POST merge/proposal, POST merge/apply, POST merge/:id/undo, GET merges   (owner/admin)
 *   Companies    POST companies/list, GET companies/:id, PATCH companies/:id
 *   Properties   GET/POST properties, PATCH/DELETE properties/:id                          (writes owner/admin)
 *   Tags         GET/POST tags, PATCH/DELETE tags/:id
 *   Views        GET/POST views, PATCH/DELETE views/:id
 *   Pipelines    GET/POST pipelines, PATCH/DELETE pipelines/:id, POST pipelines/:id/stages, POST pipelines/:id/stages/reorder,
 *                PATCH/DELETE stages/:id                                                    (writes owner/admin)
 *   Deals        POST deals/list, POST deals, GET/PATCH/DELETE deals/:id, POST deals/:id/move
 *   Backfill     POST backfill/start, GET backfill/report                                   (owner/admin)
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { PROPERTY_DATA_TYPES, PROPERTY_OBJECT_TYPES } from "../../lib/crm-properties.js";
import { CrmError, requireAdmin, type CrmContext } from "../../services/crm/common.js";
import * as people from "../../services/crm/people.service.js";
import * as props from "../../services/crm/properties.service.js";
import * as tv from "../../services/crm/tags-views.service.js";
import * as deals from "../../services/crm/deals.service.js";
import * as merge from "../../services/crm/merge.service.js";
import * as backfill from "../../services/crm/backfill.service.js";
import * as outreach from "../../services/crm/outreach.service.js";
import { CAMPAIGN_STATES } from "../../services/crm/lead-scope.js";
import { listOptions } from "../../services/crm/list-options.service.js";
import { FUNNEL_ANCHORS, FUNNEL_STATES } from "../../services/funnel/stages.js";

const id = z.string().min(1).max(64);
const objectType = z.enum(PROPERTY_OBJECT_TYPES);
const valueMap = z.record(z.string().min(1).max(64), z.unknown());
const filterSchema = z.object({
    q: z.string().max(200).optional(),
    company_id: id.optional(),
    owner: z.string().max(255).optional(),
    tag_ids: z.array(id).max(50).optional(),
    tag_mode: z.enum(["any", "all"]).optional(),
    campaign_id: id.optional(),
    lead_sheet_ids: z.array(id).max(20).optional(),
    campaign_state: z.enum(CAMPAIGN_STATES).optional(),
    funnel: z.object({
        stage: z.string().regex(/^[a-z_]{1,32}$/).optional(),
        state: z.enum(FUNNEL_STATES).optional(),
        anchor: z.enum(FUNNEL_ANCHORS).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        tz: z.string().min(1).max(64).optional(),
        // a saved funnel's step (phase F4): the funnel id, the 0-based step in its definition and, optionally, a version
        funnel_id: id.optional(),
        step: z.number().int().min(0).max(9).optional(),
        version: z.number().int().min(1).optional(),
    }).strict().optional(),
    has_email: z.boolean().optional(),
    has_notes: z.boolean().optional(),
    outreach_status: z.array(z.string().regex(/^[a-z_]{1,50}$/)).max(25).optional(),
    properties: z.array(z.object({ definition_id: id, op: z.string().max(24), value: z.unknown().optional() })).max(20).optional(),
}).strict();
const listSchema = z.object({
    filters: filterSchema.optional(),
    sort: z.object({ field: z.string().max(32), dir: z.enum(["asc", "desc"]).optional() }).optional(),
    cursor: z.string().max(500).nullish(),
    limit: z.number().int().min(1).max(200).optional(),
    view_id: id.optional(),
    include_outreach: z.boolean().optional(),
    mode: z.enum(["people", "outreach"]).optional(),
}).strict();
const outreachBody = z.object({ filters: filterSchema.optional(), view_id: id.optional() }).strict();

const personPatch = z.object({
    owner_user_id: z.string().max(255).nullable().optional(),
    hidden: z.boolean().optional(),
    company_id: id.nullable().optional(),
    full_name: z.string().max(255).optional(),
    headline: z.string().max(500).nullable().optional(),
    location: z.string().max(255).nullable().optional(),
    primary_email: z.string().max(255).nullable().optional(),
    properties: valueMap.optional(),
    tag_ids: z.array(id).max(100).optional(),
}).strict();
const companyPatch = z.object({
    owner_user_id: z.string().max(255).nullable().optional(),
    hidden: z.boolean().optional(),
    name: z.string().max(255).optional(),
    industry: z.string().max(255).nullable().optional(),
    size: z.string().max(64).nullable().optional(),
    website: z.string().max(500).nullable().optional(),
    properties: valueMap.optional(),
    tag_ids: z.array(id).max(100).optional(),
}).strict();
const optionSchema = z.object({ id: id.optional(), label: z.string().min(1).max(100), color: z.string().max(16).nullish() });
const dealBody = z.object({
    title: z.string().min(1).max(255),
    pipeline_id: id.optional(),
    stage_id: id.optional(),
    person_id: id.nullable().optional(),
    company_id: id.nullable().optional(),
    value: z.number().nullable().optional(),
    currency: z.string().length(3).optional(),
    expected_close: z.string().max(10).nullable().optional(),
    owner_user_id: z.string().max(255).nullable().optional(),
    properties: valueMap.optional(),
    tag_ids: z.array(id).max(100).optional(),
}).strict();

const RAW = Symbol("raw reply");

export default async function crmRoutes(fastify: any) {
    // a foreign or missing campaign id (the "in campaign" filter) answers the same 404 from the guard
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });

    /** Wraps a handler: zod and CrmError become the documented bodies, everything else goes to the global handler. */
    const h = <S extends z.ZodTypeAny | null>(schema: S, fn: (ctx: CrmContext, request: any, body: S extends z.ZodTypeAny ? z.infer<S> : undefined, reply: any) => Promise<unknown>) =>
        async (request: any, reply: any) => {
            try {
                let body: any;
                if (schema) {
                    const parsed = schema.safeParse(request.body ?? {});
                    if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
                    body = parsed.data;
                }
                const data = await fn(ctxOf(request), request, body, reply);
                if (data === RAW) return reply; // the handler sent a stream itself
                if (reply.sent) return;
                return reply.send({ success: true, data });
            } catch (err: any) {
                if (err instanceof CrmError) {
                    return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
                }
                throw err;
            }
        };

    const log = (request: any) => request.log;

    // ------------------------------------------------------------------------------------------ people
    fastify.post("/api/v1/crm/people/list", h(listSchema, (ctx, _r, body) => ((body as any).mode === "outreach" ? outreach.listOutreach(ctx, body as any) : people.listPeople(ctx, body as any))));
    fastify.post("/api/v1/crm/people/list-options", h(z.object({}).strict(), (ctx) => listOptions(ctx)));
    fastify.post("/api/v1/crm/people/outreach-summary", h(outreachBody, (ctx, _r, body) => outreach.outreachSummary(ctx, body as any)));
    fastify.post("/api/v1/crm/people/outreach-export", h(outreachBody, async (ctx, _r, body, reply) => {
        const out = await outreach.exportOutreach(ctx, body as any);
        reply
            .header("content-type", "text/csv; charset=utf-8")
            .header("content-disposition", `attachment; filename="outreach-${new Date().toISOString().slice(0, 10)}.csv"`)
            .header("x-export-rows", String(Math.min(out.matching, outreach.EXPORT_MAX)))
            .header("x-export-truncated", out.truncated ? "1" : "0")
            .header("cache-control", "no-store")
            .send(out.stream);
        return RAW;
    }));
    fastify.get("/api/v1/crm/people/:id", h(null, (ctx, r) => people.getPerson(ctx, r.params.id)));
    fastify.patch("/api/v1/crm/people/:id", h(personPatch, (ctx, r, body) => people.updatePerson(ctx, r.params.id, body as any, log(r))));
    fastify.get("/api/v1/crm/people/:id/timeline", h(null, (ctx, r) =>
        people.personTimeline(ctx, r.params.id, {
            before: typeof r.query?.before === "string" ? r.query.before : undefined,
            limit: r.query?.limit ? Number(r.query.limit) : undefined,
            actions: typeof r.query?.actions === "string" ? r.query.actions.split(",").filter(Boolean).slice(0, 20) : undefined,
        })));
    fastify.post("/api/v1/crm/people/bulk-tag", h(
        z.object({ person_ids: z.array(id).min(1).max(500), add_tag_ids: z.array(id).max(50).optional(), remove_tag_ids: z.array(id).max(50).optional() }).strict(),
        (ctx, _r, body) => people.bulkTagPeople(ctx, body as any),
    ));
    fastify.post("/api/v1/crm/people/bulk-owner", h(
        z.object({ person_ids: z.array(id).min(1).max(500), owner_user_id: id.nullable() }).strict(),
        (ctx, r, body) => people.bulkAssignOwner(ctx, body as any, log(r)),
    ));

    // ------------------------------------------------------------------------------------------ merge
    const pair = z.object({ survivor_id: id, merged_id: id }).strict();
    fastify.post("/api/v1/crm/merge/proposal", h(pair, (ctx, _r, b) => merge.proposeMerge(ctx, (b as any).survivor_id, (b as any).merged_id)));
    fastify.post("/api/v1/crm/merge/apply", h(pair.extend({ token: z.string().max(64).optional() }), (ctx, r, b) => merge.applyMerge(ctx, (b as any).survivor_id, (b as any).merged_id, { token: (b as any).token, log: log(r) })));
    fastify.post("/api/v1/crm/merge/:id/undo", h(null, (ctx, r) => merge.undoMerge(ctx, r.params.id, log(r))));
    fastify.get("/api/v1/crm/merges", h(null, (ctx, r) => merge.listMerges(ctx, typeof r.query?.person_id === "string" ? r.query.person_id : undefined)));

    // ------------------------------------------------------------------------------------------ companies
    fastify.post("/api/v1/crm/companies/list", h(listSchema, (ctx, _r, body) => people.listCompanies(ctx, body as any)));
    fastify.get("/api/v1/crm/companies/:id", h(null, (ctx, r) => people.getCompany(ctx, r.params.id)));
    fastify.patch("/api/v1/crm/companies/:id", h(companyPatch, (ctx, r, body) => people.updateCompany(ctx, r.params.id, body as any, log(r))));

    // ------------------------------------------------------------------------------------------ properties
    fastify.get("/api/v1/crm/properties", h(null, async (ctx, r) => {
        const t = r.query?.object_type;
        const parsed = t === undefined ? undefined : objectType.safeParse(t);
        if (parsed && !parsed.success) throw new CrmError(400, "invalid_request", "Unknown object type");
        return props.listDefinitions(ctx.workspaceId, parsed?.data);
    }));
    fastify.post("/api/v1/crm/properties", h(
        z.object({ object_type: objectType, label: z.string().min(1).max(100), key: z.string().max(64).optional(), data_type: z.enum(PROPERTY_DATA_TYPES), options: z.array(optionSchema).max(100).optional(), agent_writable: z.boolean().optional() }).strict(),
        async (ctx, _r, b, reply) => {
            const def = await props.createDefinition(ctx, b as any);
            reply.code(201);
            return def;
        },
    ));
    fastify.patch("/api/v1/crm/properties/:id", h(
        z.object({ label: z.string().min(1).max(100).optional(), options: z.array(optionSchema).max(100).optional(), agent_writable: z.boolean().optional() }).strict(),
        (ctx, r, b) => props.updateDefinition(ctx, r.params.id, b as any),
    ));
    fastify.delete("/api/v1/crm/properties/:id", h(null, async (ctx, r) => {
        await props.deleteDefinition(ctx, r.params.id);
        return { deleted: true };
    }));

    // ------------------------------------------------------------------------------------------ tags
    fastify.get("/api/v1/crm/tags", h(null, (ctx) => tv.listTags(ctx.workspaceId)));
    fastify.post("/api/v1/crm/tags", h(z.object({ name: z.string().min(1).max(64), color: z.string().max(16).nullish() }).strict(), async (ctx, _r, b, reply) => {
        const tag = await tv.createTag(ctx, b as any);
        reply.code(201);
        return tag;
    }));
    fastify.patch("/api/v1/crm/tags/:id", h(z.object({ name: z.string().min(1).max(64).optional(), color: z.string().max(16).nullish() }).strict(), (ctx, r, b) => tv.updateTag(ctx, r.params.id, b as any)));
    fastify.delete("/api/v1/crm/tags/:id", h(null, async (ctx, r) => {
        await tv.deleteTag(ctx, r.params.id);
        return { deleted: true };
    }));

    // ------------------------------------------------------------------------------------------ views
    const viewBody = z.object({
        name: z.string().min(1).max(100),
        visibility: z.enum(["workspace", "private"]).optional(),
        filters: filterSchema.nullish(),
        columns: z.array(z.string().max(80)).max(60).nullish(),
        sort: z.object({ field: z.string().max(32), dir: z.enum(["asc", "desc"]).optional() }).nullish(),
    }).strict();
    fastify.get("/api/v1/crm/views", h(null, (ctx, r) => {
        const parsed = objectType.safeParse(r.query?.object_type);
        if (!parsed.success) throw new CrmError(400, "invalid_request", "object_type is required");
        return tv.listViews(ctx, parsed.data);
    }));
    fastify.post("/api/v1/crm/views", h(viewBody.extend({ object_type: objectType }), async (ctx, _r, b, reply) => {
        const v = await tv.createView(ctx, b as any);
        reply.code(201);
        return v;
    }));
    fastify.patch("/api/v1/crm/views/:id", h(viewBody.partial(), (ctx, r, b) => tv.updateView(ctx, r.params.id, b as any)));
    fastify.delete("/api/v1/crm/views/:id", h(null, async (ctx, r) => {
        await tv.deleteView(ctx, r.params.id);
        return { deleted: true };
    }));

    // ------------------------------------------------------------------------------------------ pipelines
    const stageBody = z.object({ name: z.string().min(1).max(100), probability: z.number().int().min(0).max(100).optional(), kind: z.enum(["open", "won", "lost"]).optional() }).strict();
    fastify.get("/api/v1/crm/pipelines", h(null, (ctx) => deals.listPipelines(ctx)));
    fastify.post("/api/v1/crm/pipelines", h(z.object({ name: z.string().min(1).max(100) }).strict(), async (ctx, _r, b, reply) => {
        const p = await deals.createPipeline(ctx, b as any);
        reply.code(201);
        return p;
    }));
    fastify.patch("/api/v1/crm/pipelines/:id", h(z.object({ name: z.string().min(1).max(100).optional(), is_default: z.boolean().optional() }).strict(), (ctx, r, b) => deals.updatePipeline(ctx, r.params.id, b as any)));
    fastify.delete("/api/v1/crm/pipelines/:id", h(null, async (ctx, r) => {
        await deals.deletePipeline(ctx, r.params.id);
        return { deleted: true };
    }));
    fastify.post("/api/v1/crm/pipelines/:id/stages", h(stageBody, async (ctx, r, b, reply) => {
        const s = await deals.createStage(ctx, r.params.id, b as any);
        reply.code(201);
        return s;
    }));
    fastify.post("/api/v1/crm/pipelines/:id/stages/reorder", h(z.object({ stage_ids: z.array(id).min(1).max(50) }).strict(), (ctx, r, b) => deals.reorderStages(ctx, r.params.id, (b as any).stage_ids)));
    fastify.patch("/api/v1/crm/stages/:id", h(stageBody.partial(), (ctx, r, b) => deals.updateStage(ctx, r.params.id, b as any)));
    fastify.delete("/api/v1/crm/stages/:id", h(null, async (ctx, r) => {
        await deals.deleteStage(ctx, r.params.id);
        return { deleted: true };
    }));

    // ------------------------------------------------------------------------------------------ deals
    fastify.post("/api/v1/crm/deals/list", h(
        z.object({ pipeline_id: id.optional(), status: z.enum(["open", "won", "lost"]).optional(), owner: z.string().max(255).optional(), person_id: id.optional(), company_id: id.optional(), q: z.string().max(200).optional() }).strict(),
        (ctx, _r, b) => deals.listDeals(ctx, b as any),
    ));
    fastify.post("/api/v1/crm/deals", h(dealBody, async (ctx, r, b, reply) => {
        const d = await deals.createDeal(ctx, b as any, log(r));
        reply.code(201);
        return d;
    }));
    fastify.get("/api/v1/crm/deals/:id", h(null, (ctx, r) => deals.getDeal(ctx, r.params.id)));
    fastify.patch("/api/v1/crm/deals/:id", h(dealBody.omit({ pipeline_id: true, stage_id: true }).partial(), (ctx, r, b) => deals.updateDeal(ctx, r.params.id, b as any, log(r))));
    fastify.delete("/api/v1/crm/deals/:id", h(null, async (ctx, r) => {
        await deals.deleteDeal(ctx, r.params.id);
        return { deleted: true };
    }));
    fastify.post("/api/v1/crm/deals/:id/move", h(z.object({ stage_id: id, lost_reason: z.string().max(500).nullish() }).strict(), (ctx, r, b) => deals.moveDeal(ctx, r.params.id, b as any, log(r))));

    // ------------------------------------------------------------------------------------------ backfill
    fastify.post("/api/v1/crm/backfill/start", h(
        z.object({ dry_run: z.boolean().default(true), resume_run_id: id.optional() }).strict(),
        async (ctx, r, b, reply) => {
            requireAdmin(ctx);
            const body = b as { dry_run: boolean; resume_run_id?: string };
            let run;
            try {
                run = await backfill.createRun(ctx.workspaceId, { dry_run: body.dry_run, requested_by: ctx.userId, resume_run_id: body.resume_run_id });
            } catch (err: any) {
                if (err instanceof backfill.BackfillBusyError) throw new CrmError(409, "conflict", err.message, { run_id: err.runId });
                if (err?.message === "run_not_found") throw new CrmError(404, "not_found", "Run not found");
                throw err;
            }
            if (run.status !== "completed") {
                const queue = fastify.queues?.cron;
                if (queue) await queue.add(backfill.CRM_BACKFILL_JOB, { run_id: run.id, workspace_id: ctx.workspaceId }, { removeOnComplete: true, attempts: 1 });
                else void backfill.runBackfill(ctx.workspaceId, run.id, { log: log(r) }).catch((e) => log(r).error({ err: e?.message }, "[CRM_BACKFILL] inline run failed"));
            }
            reply.code(202);
            return run;
        },
    ));
    fastify.get("/api/v1/crm/backfill/report", h(null, async (ctx) => {
        requireAdmin(ctx);
        return backfill.backfillReport(ctx.workspaceId);
    }));
}
