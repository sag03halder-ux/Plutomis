/**
 * /api/v1/fundraising: the VC fund directory and the fundraising pipeline (migration 110).
 *
 *   GET  /api/v1/fundraising/funds?q&stage&sector&fund_type&cheque&city&active&cold_outreach&has_email&limit&offset   search, at most 50 a page; { items, total, next_offset } (fund_type: one or several, comma separated)
 *   GET  /api/v1/fundraising/funds/facets                                            the filter choices and the cities on file
 *   GET  /api/v1/fundraising/funds/:slug                                             one fund with its first 50 people, people_total and people_without_linkedin (404 when unknown)
 *   GET  /api/v1/fundraising/funds/:slug/people?limit&offset&include_unconfirmed     the people of a fund, 50 at a time: { items, total, unconfirmed_total, next_offset }; people whose name was not found on the fund's page (evidence "unconfirmed") only with include_unconfirmed=1, and `total` follows that
 *   POST /api/v1/fundraising/funds/save-list { name, fund_ids[] | filters, linkedin_account_id?, decision_makers_only? }   member and up
 *   GET  /api/v1/fundraising/pipeline?fund_id&lead_sheet_id                          the fundraising funnel of the workspace
 *   GET  /api/v1/fundraising/pipeline/people?stage&state&fund_id&lead_sheet_id&limit&offset the people behind a bar, 50 at a time: { total, items, next_offset }
 *   GET  /api/v1/fundraising/pipeline/leads/:leadId                                  one investor lead: stage and the history of marks
 *   POST /api/v1/fundraising/pipeline/mark { lead_id, stage, note? }                 member and up
 *   POST /api/v1/fundraising/pipeline/undo { lead_id }                               member and up (the person who marked, or an owner or admin)
 *
 * Runs behind authenticate + verifyWorkspaceAccess; the workspace comes from the verified request, never from the body or query. The funds are global
 * reference data (read-only here, loaded by the platform: routes/admin-vc-funds). Responses are { success: true, data } or
 * { success: false, error: { code, message } } with `violations[]` on validation errors, as in routes/funnel.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { requireFundingSuiteRoute } from "../../services/funding-raise/flag.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, notFound, type CrmContext } from "../../services/crm/common.js";
import { CHEQUE_BANDS, FUND_TYPES, MAX_PAGE, SECTORS, STAGES, facets, fundIdsMatching, fundPeople, fundProfile, searchFunds } from "../../services/fundraising/funds.service.js";
import { saveFundsAsList } from "../../services/fundraising/save-list.service.js";
import { MARKABLE, STATES, PIPELINE_STAGES, leadPipeline, markStage, pipelineFunnel, pipelinePeople, undoLastMark } from "../../services/fundraising/pipeline.service.js";

const id = z.string().min(1).max(64);
const flag = z.preprocess((v) => (v === "1" || v === "true" || v === true ? true : v === "0" || v === "false" || v === false ? false : v), z.boolean().optional());
const text = (max: number) => z.string().trim().max(max).optional();

/** fund_type=vc,accelerator or fund_type=vc&fund_type=accelerator */
const typeList = z.preprocess((v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",").map((t) => t.trim()).filter(Boolean) : v), z.array(z.enum(FUND_TYPES)).max(FUND_TYPES.length).optional());

export const fundFiltersSchema = z
    .object({
        q: text(80),
        stage: z.enum(STAGES).optional(),
        sector: z.enum(SECTORS).optional(),
        fund_type: typeList,
        cold_outreach: flag,
        has_email: flag,
        cheque: z.enum(CHEQUE_BANDS.map((b) => b.key) as [string, ...string[]]).optional(),
        city: text(120),
        active: flag,
    })
    .strict();
/** A page is at most 50 rows: a bigger limit is clamped, not refused (older clients may ask for more). */
const pageLimitField = z.coerce.number().int().min(1).transform((n) => Math.min(n, MAX_PAGE)).optional();
const offsetField = z.coerce.number().int().min(0).max(1_000_000).optional();
const searchQuery = fundFiltersSchema.extend({ limit: pageLimitField, offset: offsetField }).strict();
const peopleOfFundQuery = z.object({ limit: pageLimitField, offset: offsetField, include_unconfirmed: flag }).strict();
export const saveListBody = z
    .object({
        name: z.string().trim().min(1).max(255),
        fund_ids: z.array(id).max(300).optional(),
        filters: fundFiltersSchema.optional(),
        linkedin_account_id: id.nullable().optional(),
        decision_makers_only: z.boolean().optional(),
    })
    .strict()
    .refine((b) => (b.fund_ids?.length ?? 0) > 0 || !!b.filters, { message: "Choose funds or give filters", path: ["fund_ids"] });
export const markBody = z.object({ lead_id: id, stage: z.enum(MARKABLE), note: z.string().trim().max(500).optional() }).strict();
export const undoBody = z.object({ lead_id: id }).strict();
const pipelineQuery = z.object({ fund_id: id.optional(), lead_sheet_id: id.optional() }).strict();
const peopleQuery = pipelineQuery.extend({
    stage: z.enum(PIPELINE_STAGES.map((s) => s.key) as [string, ...string[]]).optional(),
    state: z.enum(STATES).optional(),
    limit: pageLimitField,
    offset: offsetField,
}).strict();

export default async function fundraisingRoutes(fastify: any) {
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // the Funding suite only (FUNDING_SUITE, an admin grant or a Funding plan): any other workspace gets 404 as if the route did not exist
    fastify.addHook("preHandler", requireFundingSuiteRoute);

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    const run = (fn: (ctx: CrmContext, request: any) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, data: await fn(ctxOf(request), request) });
        } catch (err: any) {
            if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message, ...(err.extra ?? {}) } });
            throw err;
        }
    };
    const validated = <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, source: "body" | "query", fn: (ctx: CrmContext, input: T, request: any) => Promise<unknown>) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(source === "body" ? (request.body ?? {}) : (request.query ?? {}));
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        return run((ctx, req) => fn(ctx, parsed.data, req))(request, reply);
    };
    const B = "/api/v1/fundraising";

    fastify.get(`${B}/funds`, validated(searchQuery, "query", async (_ctx, q) => searchFunds(q)));
    fastify.get(`${B}/funds/facets`, run(async () => facets()));
    fastify.get(`${B}/funds/:slug/people`, validated(peopleOfFundQuery, "query", async (_ctx, q, request) => {
        const page = await fundPeople(String(request.params.slug).slice(0, 120), q);
        if (!page) throw notFound("Fund");
        return page;
    }));
    fastify.get(`${B}/funds/:slug`, run(async (_ctx, request) => {
        const fund = await fundProfile(String(request.params.slug).slice(0, 120));
        if (!fund) throw notFound("Fund");
        return fund;
    }));
    fastify.post(`${B}/funds/save-list`, { config: { rateLimit: { max: 20, timeWindow: 60 * 1000 } } }, validated(saveListBody, "body", async (ctx, body, request) => {
        const fundIds = body.fund_ids?.length ? body.fund_ids : await fundIdsMatching(body.filters ?? {});
        return saveFundsAsList(ctx, { name: body.name, fund_ids: fundIds, linkedin_account_id: body.linkedin_account_id ?? null, decision_makers_only: body.decision_makers_only }, request.log);
    }));

    fastify.get(`${B}/pipeline`, validated(pipelineQuery, "query", async (ctx, q) => pipelineFunnel(ctx, q)));
    fastify.get(`${B}/pipeline/people`, validated(peopleQuery, "query", async (ctx, q) => pipelinePeople(ctx, q)));
    fastify.get(`${B}/pipeline/leads/:leadId`, run(async (ctx, request) => {
        const state = await leadPipeline(ctx, String(request.params.leadId).slice(0, 64));
        if (!state) throw notFound("Investor");
        return state;
    }));
    fastify.post(`${B}/pipeline/mark`, validated(markBody, "body", async (ctx, b) => markStage(ctx, b.lead_id, b.stage, b.note)));
    fastify.post(`${B}/pipeline/undo`, validated(undoBody, "body", async (ctx, b) => undoLastMark(ctx, b.lead_id)));
}
