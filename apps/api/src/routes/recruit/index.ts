/**
 * /api/v1/recruit: Plutomis Recruit v1 (migration 120, flag RECRUITER_SUITE, off by default).
 *
 *   GET    /status                                 { enabled }                     never gated by the flag
 *   GET    /accounts?budget=1                      LinkedIn accounts with what each can search (and calls left today with budget=1)
 *   GET    /jobs?status&client_id                  jobs with counts per stage (client_id: agency mode, see agency.ts)
 *   POST   /jobs                                   create (also creates the job's list)                    member and up
 *   GET    /jobs/:id                               one job, plus the criteria the sourcing tab opens with
 *   PATCH  /jobs/:id                                                                                       member and up
 *   DELETE /jobs/:id                               the pipeline goes; the job's list and its leads stay       member and up
 *   POST   /jobs/:id/search { criteria, api?, cursor?, account_id? }   one page of a LinkedIn people search (one counted call)
 *   GET    /jobs/:id/candidates?stage&q&tier&tag&sort&limit&offset
 *   POST   /jobs/:id/candidates { people[] }       save people from a search (deduped per job)            member and up
 *   POST   /jobs/:id/candidates/bulk { ids, stage?, rejection_reason?, add_tags?, remove_tags?, remove? }   member and up
 *   POST   /jobs/:id/rescore                       the rules-based fit again for everyone (no LinkedIn, no AI)  member and up
 *   POST   /jobs/:id/linkedin/prepare { company_name }   a DRAFT posting on LinkedIn                       member and up
 *   POST   /jobs/:id/linkedin/publish              publish the draft for free                             member and up
 *   POST   /jobs/:id/linkedin/close                                                                       member and up
 *   POST   /jobs/:id/applicants/import             people who applied to the posting become candidates    member and up
 *   GET    /candidates/:id                         with history, notes, profile and other jobs
 *   PATCH  /candidates/:id { stage?, rejection_reason?, tags? }                                           member and up
 *   POST   /candidates/:id/refresh                 full LinkedIn profile (one counted call), fit again        member and up
 *   POST   /candidates/:id/explain                 the one-line AI explanation (AI credits)               member and up
 *   POST   /candidates/:id/notes { body }  DELETE /candidates/:id/notes/:noteId                           member and up
 *
 * authenticate + verifyWorkspaceAccess + the flag (off: 404 as if the route did not exist). The workspace comes from the verified request; a job,
 * candidate or account of another workspace answers the same 404 as a missing one (and the guard refuses a foreign account_id before the handler).
 * Nothing here sends a message: outreach is a campaign a person starts on the job's list.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, type CrmContext } from "../../services/crm/common.js";
import { recruitSuiteEnabled } from "../../services/recruit/flag.js";
import { ensureFreshGrants, suiteWriteRefusal } from "../../services/suite-plans/grants.js";
import { ALL_REJECTION_REASONS, ALL_STAGES } from "../../services/recruit/agency-stages.js";
import { SEARCH_APIS, SENIORITIES } from "../../services/recruit/search.js";
import { explainFitWithAi } from "../../services/recruit/fit-ai.js";
import {
    EMPLOYMENT_TYPES, JOB_SENIORITIES, JOB_STATUSES, SALARY_PERIODS, WORKPLACES,
    addCandidates, addNote, bulkCandidates, closeLinkedInPosting, createJob, deleteJob, deleteNote, getCandidate, getJob, importApplicants, listAccounts,
    listCandidates, listJobs, patchCandidate, prepareLinkedInPosting, publishLinkedInPosting, refreshCandidateProfile, rescoreJob, searchCandidates,
    startingCriteria, updateJob,
} from "../../services/recruit/jobs.service.js";

const id = z.string().min(1).max(64);
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optText = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullable().optional());
const years = z.preprocess(blankToNull, z.coerce.number().int().min(0).max(50).nullable().optional());
const money = z.preprocess(blankToNull, z.coerce.number().int().min(0).max(100_000_000).nullable().optional());
const location = z.object({ id: z.string().regex(/^\d{1,20}$/), title: z.string().max(120).nullable().optional() }).strict();
const list = (max: number, len = 120) => z.array(z.string().max(len)).max(max).optional();

const jobFields = {
    title: z.string().trim().min(1, "Give the job a title").max(200),
    status: z.enum(JOB_STATUSES).optional(),
    location_text: optText(200),
    locations: z.array(location).max(10).optional(),
    workplace: z.enum(WORKPLACES).nullable().optional(),
    employment_type: z.enum(EMPLOYMENT_TYPES).nullable().optional(),
    seniority: z.enum(JOB_SENIORITIES).nullable().optional(),
    min_years: years,
    max_years: years,
    description: optText(20000),
    must_haves: list(15),
    nice_to_haves: list(15),
    salary_min: money,
    salary_max: money,
    salary_currency: z.preprocess(blankToNull, z.string().regex(/^[A-Za-z]{3}$/, "Use a three letter currency code").nullable().optional()),
    salary_period: z.enum(SALARY_PERIODS).nullable().optional(),
    hiring_manager_id: z.preprocess(blankToNull, id.nullable().optional()),
    hiring_manager_name: optText(120),
    linkedin_account_id: z.preprocess(blankToNull, id.nullable().optional()),
    meeting_type_id: z.preprocess(blankToNull, id.nullable().optional()),
    // agency mode only (the service refuses it in-house)
    client_id: z.preprocess(blankToNull, id.nullable().optional()),
};
export const createJobBody = z.object(jobFields).strict();
export const patchJobBody = z
    .object({ ...jobFields, title: jobFields.title.optional() })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["title"] });

export const criteriaSchema = z
    .object({
        keywords: optText(300),
        titles: list(10, 80),
        skills: list(15, 80),
        required_skills: list(8, 80),
        locations: z.array(location).max(10).optional(),
        min_years: years,
        max_years: years,
        seniority: z.array(z.enum(SENIORITIES)).max(SENIORITIES.length).optional(),
        open_to_work: z.boolean().optional(),
        exclude_companies: list(10, 80),
        hide_viewed_days: z.preprocess(blankToNull, z.coerce.number().int().min(1).max(365).nullable().optional()),
    })
    .strict();
export const searchBody = z.object({ criteria: criteriaSchema, api: z.enum(SEARCH_APIS as [string, ...string[]]).optional(), cursor: z.string().min(1).max(2000).nullable().optional(), account_id: id.nullable().optional() }).strict();
// a saved person is the item the search returned (or a LinkedIn profile URL typed by hand): the service reads only the fields it knows, bounded
const person = z.record(z.unknown()).refine((o) => JSON.stringify(o).length <= 20000, { message: "This person's data is too large" });
export const addBody = z.object({ people: z.array(person).min(1, "Choose at least one person").max(100) }).strict();
export const candidatesQuery = z
    .object({
        stage: z.enum(ALL_STAGES).optional(),
        q: z.string().trim().max(120).optional(),
        tier: z.enum(["strong", "good", "weak", "unknown"]).optional(),
        tag: z.string().trim().max(24).optional(),
        sort: z.enum(["fit", "newest", "name"]).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        offset: z.coerce.number().int().min(0).max(10000).optional(),
    })
    .strict();
export const patchCandidateBody = z
    .object({ stage: z.enum(ALL_STAGES).optional(), rejection_reason: z.enum(ALL_REJECTION_REASONS).nullable().optional(), tags: z.array(z.string().max(60)).max(30).optional() })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["stage"] });
export const bulkBody = z
    .object({
        ids: z.array(id).min(1, "Choose at least one candidate").max(200),
        stage: z.enum(ALL_STAGES).optional(),
        rejection_reason: z.enum(ALL_REJECTION_REASONS).nullable().optional(),
        add_tags: z.array(z.string().max(60)).max(12).optional(),
        remove_tags: z.array(z.string().max(60)).max(12).optional(),
        remove: z.literal(true).optional(),
    })
    .strict()
    .refine((b) => b.stage !== undefined || b.add_tags?.length || b.remove_tags?.length || b.remove, { message: "Choose what to change", path: ["stage"] });
export const noteBody = z.object({ body: z.string().trim().min(1, "Write the note first").max(5000) }).strict();
export const prepareBody = z.object({ company_name: z.string().trim().min(1, "Add the company name").max(200) }).strict();

export default async function recruitRoutes(fastify: any) {
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    const B = "/api/v1/recruit";
    fastify.addHook("preHandler", async (request: any, reply: any) => {
        if (reply.sent) return;
        const path = String(request.url).split("?")[0].replace(/\/+$/, "");
        if (path === `${B}/status`) return;
        if (!recruitSuiteEnabled(request.workspace?.id)) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
        const refusal = suiteWriteRefusal("recruit", request.workspace?.id, request.method);
        if (refusal) return reply.code(402).send(refusal);
    });

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    const run = (fn: (ctx: CrmContext, request: any) => Promise<unknown>, status = 200) => async (request: any, reply: any) => {
        try {
            return reply.code(status).send({ success: true, data: await fn(ctxOf(request), request) });
        } catch (err: any) {
            if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message, ...(err.extra ?? {}) } });
            throw err;
        }
    };
    const validated = <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, source: "body" | "query", fn: (ctx: CrmContext, input: T, request: any) => Promise<unknown>, status = 200) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(source === "body" ? (request.body ?? {}) : (request.query ?? {}));
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        return run((ctx, req) => fn(ctx, parsed.data, req), status)(request, reply);
    };
    const p = (request: any, k = "id") => String(request.params[k]);

    fastify.get(`${B}/status`, run(async (ctx) => { await ensureFreshGrants(); return { enabled: recruitSuiteEnabled(ctx.workspaceId) }; }));
    fastify.get(`${B}/accounts`, run((ctx, r) => listAccounts(ctx, { withBudget: r.query?.budget === "1" })));

    fastify.get(`${B}/jobs`, validated(z.object({ status: z.enum(JOB_STATUSES).optional(), client_id: id.optional() }).strict(), "query", (ctx, q) => listJobs(ctx, q)));
    fastify.post(`${B}/jobs`, validated(createJobBody, "body", (ctx, b) => createJob(ctx, b), 201));
    fastify.get(`${B}/jobs/:id`, run(async (ctx, r) => {
        const job = await getJob(ctx, p(r));
        return { ...job, starting_criteria: startingCriteria(job) };
    }));
    fastify.patch(`${B}/jobs/:id`, validated(patchJobBody, "body", (ctx, b, r) => updateJob(ctx, p(r), b)));
    fastify.delete(`${B}/jobs/:id`, run((ctx, r) => deleteJob(ctx, p(r))));
    fastify.post(`${B}/jobs/:id/search`, validated(searchBody, "body", (ctx, b, r) => searchCandidates(ctx, p(r), b as any, r.log)));
    fastify.get(`${B}/jobs/:id/candidates`, validated(candidatesQuery, "query", (ctx, q, r) => listCandidates(ctx, p(r), q)));
    fastify.post(`${B}/jobs/:id/candidates`, validated(addBody, "body", async (ctx, b, r) => {
        // the search tab sends what it showed; the source is the search the item came from (classic unless the item says otherwise)
        const api = String((b.people[0] as any)?.source_api ?? "classic");
        const source = api === "recruiter" ? "search_recruiter" : api === "sales_navigator" ? "search_sales_navigator" : api === "manual" ? "manual" : "search_classic";
        return addCandidates(ctx, p(r), b.people, source, r.log);
    }));
    fastify.post(`${B}/jobs/:id/candidates/bulk`, validated(bulkBody, "body", (ctx, b, r) => bulkCandidates(ctx, p(r), b)));
    fastify.post(`${B}/jobs/:id/rescore`, run(async (ctx, r) => ({ rescored: await rescoreJob(ctx, p(r)) })));
    fastify.post(`${B}/jobs/:id/linkedin/prepare`, validated(prepareBody, "body", (ctx, b, r) => prepareLinkedInPosting(ctx, p(r), b, r.log)));
    fastify.post(`${B}/jobs/:id/linkedin/publish`, run((ctx, r) => publishLinkedInPosting(ctx, p(r), r.log)));
    fastify.post(`${B}/jobs/:id/linkedin/close`, run((ctx, r) => closeLinkedInPosting(ctx, p(r), r.log)));
    fastify.post(`${B}/jobs/:id/applicants/import`, run((ctx, r) => importApplicants(ctx, p(r), r.log)));

    fastify.get(`${B}/candidates/:id`, run((ctx, r) => getCandidate(ctx, p(r))));
    fastify.patch(`${B}/candidates/:id`, validated(patchCandidateBody, "body", (ctx, b, r) => patchCandidate(ctx, p(r), b)));
    fastify.post(`${B}/candidates/:id/refresh`, run((ctx, r) => refreshCandidateProfile(ctx, p(r), r.log)));
    fastify.post(`${B}/candidates/:id/explain`, run((ctx, r) => explainFitWithAi(ctx, p(r), { log: r.log })));
    fastify.post(`${B}/candidates/:id/notes`, validated(noteBody, "body", (ctx, b, r) => addNote(ctx, p(r), b.body), 201));
    fastify.delete(`${B}/candidates/:id/notes/:noteId`, run((ctx, r) => deleteNote(ctx, p(r), p(r, "noteId"))));
}
