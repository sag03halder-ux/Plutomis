/**
 * /api/v1/recruit agency mode (migration 121). Behind authenticate + verifyWorkspaceAccess + the RECRUITER_SUITE flag (off: 404 as if the routes did not
 * exist), and every route but /settings also behind agency mode (off: 409 agency_mode_off). The workspace comes from the verified request, never from
 * the body, query or path; a record of another workspace answers the same 404 as a missing one.
 *
 *   GET    /settings                                   { agency_mode, can_change }
 *   PATCH  /settings { agency_mode }                   owners and admins only; turning it on fills the talent pool from the jobs
 *   GET    /clients?q&status&owner_id                  with job and placement counts
 *   GET    /clients/check?name&website&linkedin_company_id   clients that look the same (the warning before saving)
 *   POST   /clients        PATCH /clients/:id        DELETE /clients/:id   (create/edit: members and up; owner change and delete: the owner or an admin)
 *   GET    /clients/:id
 *   GET    /pool?q&owner_id&in_jobs&open_to_work&not_in_job&limit&offset     PATCH /pool/:id { owner_id }     POST /pool/sync
 *   GET    /pool/:id
 *   POST   /jobs/:id/pool { person_ids }               pool people into a job (one press; the job's own add path)
 *   GET    /jobs/:id/shortlists    POST /jobs/:id/shortlists { title?, intro?, hide_names?, fields?, candidate_ids? }
 *   GET    /shortlists/:id    PATCH /shortlists/:id    DELETE /shortlists/:id    GET /shortlists/:id/preview (what the client sees; not a view)
 *   POST   /shortlists/:id/items { candidate_ids }     PATCH|DELETE /shortlists/:id/items/:itemId
 *   POST   /shortlists/:id/items/:itemId/draft-note    the AI draft of a submission note (AI credits; returned, not saved)
 *   POST   /shortlists/:id/links { expires_in_days? }  the client's link (shown once); revokes the old one; candidates move to Submitted
 *   PATCH  /share-links/:id { expires_in_days }        POST /share-links/:id/revoke
 *   GET    /candidates/:id/agency                      pool owner, shortlist answers and placement of one candidate
 *   PUT    /candidates/:id/placement                   record or update the placement (moves the candidate to Placed)
 *   GET|PUT /candidates/:id/contacts  POST /candidates/:id/contacts/remove   email and phone of the person (migration 122; the primary email
 *   GET|PUT /pool/:id/contacts        POST /pool/:id/contacts/remove         goes to the lead of every job they are in; remove: owner or admin)
 *   GET    /placements?from&to&client_id&recruiter_id&invoice_status    GET /placements/summary?...    PATCH|DELETE /placements/:id
 *   GET    /bd/daily-leads?q&days                      hiring companies from the workspace's Daily ICP leads (no LinkedIn call)
 *   POST   /bd/jobs-search { keywords, account_id, location_ids?, posted_within_days?, cursor? }   one counted LinkedIn call
 *   POST   /bd/hiring-managers { company_id, account_id, keywords? }                            one counted LinkedIn call
 *   POST   /bd/lists { name, people[], linkedin_account_id? }                                   a list for outreach (nobody is contacted)
 *
 * Public (no login, rate limited, never takes a workspace id; unknown, expired and revoked tokens are the same 404 "This link is no longer active"):
 *   GET  /api/v1/public/recruit-shortlist/:token                     the shortlist as shared (counts one view)
 *   POST /api/v1/public/recruit-shortlist/:token/feedback { item_id, verdict?, comment?, ask_name? }   the client's answer on one candidate
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, type CrmContext } from "../../services/crm/common.js";
import { recruitSuiteEnabled } from "../../services/recruit/flag.js";
import { suiteWriteRefusal } from "../../services/suite-plans/grants.js";
import { agencyModeOn, getSettings, setAgencyMode } from "../../services/recruit/agency-mode.js";
import { syncPoolFromCandidates } from "../../services/recruit/pool-core.js";
import { CLIENT_STATUSES, createClient, deleteClient, findSimilarClients, getClient, listClients, updateClient } from "../../services/recruit/clients.service.js";
import { addPoolPeopleToJob, getPoolPerson, listPool, reassignPoolPerson, syncPool } from "../../services/recruit/pool.service.js";
import {
    FEEDBACK, MAX_LINK_DAYS, SHAREABLE_FIELDS, addItems, createShareLink, createShortlist, deleteShortlist, draftSubmissionNote, getShortlist, listShortlists, openPublicShortlist,
    previewShortlist, removeItem, revokeShareLink, submitPublicFeedback, updateItem, updateShareLink, updateShortlist,
} from "../../services/recruit/shortlists.service.js";
import { candidateAgencyInfo, deletePlacement, listPlacements, patchPlacement, placementSummary, savePlacement } from "../../services/recruit/placements.service.js";
import { findHiringManagers, hiringFromDailyLeads, saveOutreachList, searchHiringCompanies } from "../../services/recruit/bd.service.js";
import { FEE_TYPES, INVOICE_STATUSES } from "../../services/recruit/fees.js";
import { MAX_EMAILS, MAX_PHONES, getContacts, personOfCandidate, personOfPoolEntry, removeContacts, setContacts } from "../../services/recruit/contacts.service.js";

const id = z.string().min(1).max(64);
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optText = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullable().optional());
const money = z.preprocess(blankToNull, z.coerce.number().min(0).max(1_000_000_000).nullable().optional());
const currency = z.preprocess(blankToNull, z.string().regex(/^[A-Za-z]{3}$/, "Use a three letter currency code").nullable().optional());
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-03-01");

export const settingsBody = z.object({ agency_mode: z.boolean() }).strict();
const contact = z.object({ name: z.string().max(120), title: optText(120), email: z.preprocess(blankToNull, z.string().trim().email("Check the email address").max(200).nullable().optional()), phone: optText(40) }).strict();
const clientFields = {
    name: z.string().trim().min(1, "Give the client a name").max(200),
    website: optText(500),
    linkedin_company_id: z.preprocess(blankToNull, z.string().regex(/^\d{1,20}$/, "A LinkedIn company id is a number").nullable().optional()),
    status: z.enum(CLIENT_STATUSES).optional(),
    contacts: z.array(contact).max(10).optional(),
    fee_type: z.enum(FEE_TYPES).nullable().optional(),
    fee_percent: z.preprocess(blankToNull, z.coerce.number().gt(0, "The fee percentage must be more than 0").max(100, "The fee percentage must be 100 or less").nullable().optional()),
    fee_fixed: money,
    fee_currency: currency,
    guarantee_days: z.preprocess(blankToNull, z.coerce.number().int().min(0).max(730).nullable().optional()),
    notes: optText(10000),
    owner_id: z.preprocess(blankToNull, id.nullable().optional()),
};
export const createClientBody = z.object(clientFields).strict();
export const patchClientBody = z.object({ ...clientFields, name: clientFields.name.optional() }).strict().refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["name"] });
const clientsQuery = z.object({ q: z.string().trim().max(120).optional(), status: z.enum(CLIENT_STATUSES).optional(), owner_id: id.optional() }).strict();
const checkQuery = z.object({ name: z.string().max(200).optional(), website: z.string().max(500).optional(), linkedin_company_id: z.string().max(64).optional(), exclude: id.optional() }).strict();

const poolQuery = z
    .object({
        q: z.string().trim().max(120).optional(),
        owner_id: id.optional(),
        in_jobs: z.enum(["any", "none", "some"]).optional(),
        open_to_work: z.enum(["1", "0"]).optional(),
        not_in_job: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        offset: z.coerce.number().int().min(0).max(100000).optional(),
    })
    .strict();
const ownerBody = z.object({ owner_id: z.preprocess(blankToNull, id.nullable()) }).strict();
const poolAddBody = z.object({ person_ids: z.array(id).min(1, "Choose at least one person").max(100) }).strict();

const fields = z.array(z.enum(SHAREABLE_FIELDS)).max(SHAREABLE_FIELDS.length);
export const shortlistBody = z.object({ title: optText(200), intro: optText(2000), hide_names: z.boolean().optional(), fields: fields.optional(), candidate_ids: z.array(id).max(50).optional() }).strict();
const shortlistPatch = z.object({ title: z.string().trim().min(1, "Give the shortlist a title").max(200).optional(), intro: optText(2000), hide_names: z.boolean().optional(), fields: fields.optional() }).strict();
const itemsBody = z.object({ candidate_ids: z.array(id).min(1, "Choose at least one candidate").max(50) }).strict();
const itemPatch = z.object({ note: optText(3000), fields: fields.nullable().optional(), name_revealed: z.boolean().optional(), position: z.number().int().min(0).max(1000).optional() }).strict();
export const linkBody = z.object({ expires_in_days: z.number().int().min(1).max(MAX_LINK_DAYS).nullable().optional() }).strict();
const linkPatch = z.object({ expires_in_days: z.number().int().min(1).max(MAX_LINK_DAYS) }).strict();

export const placementBody = z
    .object({
        start_date: date.optional(),
        salary: money,
        currency,
        fee_amount: money,
        guarantee_end: z.preprocess(blankToNull, date.nullable().optional()),
        invoice_status: z.enum(INVOICE_STATUSES).optional(),
        recruiter_id: z.preprocess(blankToNull, id.nullable().optional()),
        notes: optText(5000),
    })
    .strict();
const placementPatch = z.object({ invoice_status: z.enum(INVOICE_STATUSES).optional(), notes: optText(5000), recruiter_id: z.preprocess(blankToNull, id.nullable().optional()) }).strict();
const placementsQuery = z.object({ from: date.optional(), to: date.optional(), client_id: id.optional(), recruiter_id: id.optional(), invoice_status: z.enum(INVOICE_STATUSES).optional() }).strict();

const dailyQuery = z.object({ q: z.string().trim().max(120).optional(), days: z.coerce.number().int().min(1).max(90).optional() }).strict();
export const jobsSearchBody = z.object({ keywords: z.string().trim().min(1, "Type the roles to look for").max(200), account_id: id, location_ids: z.array(z.string().regex(/^\d{1,20}$/)).max(5).optional(), posted_within_days: z.number().int().min(1).max(30).nullable().optional(), cursor: z.string().min(1).max(2000).nullable().optional() }).strict();
const managersBody = z.object({ company_id: z.string().regex(/^\d{1,20}$/, "This company has no LinkedIn id"), account_id: id, keywords: optText(200) }).strict();
const bdPerson = z.object({ profile_id: z.string().min(1).max(128), lead_id: z.string().max(64).nullable().optional(), name: z.string().min(1).max(200), headline: z.string().max(500).nullable().optional(), location: z.string().max(200).nullable().optional(), profile_url: z.string().max(500).nullable().optional(), picture_url: z.string().max(1000).nullable().optional() }).strict();
const listBody = z.object({ name: z.string().trim().min(1, "Give the list a name").max(255), people: z.array(bdPerson).min(1, "Choose at least one person").max(200), linkedin_account_id: z.preprocess(blankToNull, id.nullable().optional()) }).strict();

export const feedbackBody = z
    .object({ item_id: id, verdict: z.enum(FEEDBACK).nullable().optional(), comment: z.preprocess(blankToNull, z.string().trim().max(2000).nullable().optional()), ask_name: z.literal(true).optional() })
    .strict()
    .refine((b) => b.verdict !== undefined || b.comment !== undefined || b.ask_name, { message: "Choose an answer or write a comment", path: ["verdict"] });

const contactItem = z.object({ value: z.string().trim().min(1, "Type a value").max(254), primary: z.boolean().optional() }).strict();
export const contactsBody = z
    .object({ emails: z.array(contactItem).max(MAX_EMAILS).optional(), phones: z.array(contactItem).max(MAX_PHONES).optional() })
    .strict()
    .refine((b) => b.emails !== undefined || b.phones !== undefined, { message: "Send emails or phones", path: ["emails"] });

const inactiveBody = { success: false, error: { code: "link_inactive", message: "This link is no longer active" } };

export default async function recruitAgencyRoutes(fastify: any) {
    const B = "/api/v1/recruit";

    // ---------------------------------------------------------------- the agency's side
    await fastify.register(async (api: any) => {
        hideForeignReferencesOnRoutes(api);
        api.addHook("preHandler", fastify.authenticate);
        api.addHook("preHandler", verifyWorkspaceAccess);
        api.addHook("preHandler", async (request: any, reply: any) => {
            if (reply.sent) return;
            if (!recruitSuiteEnabled(request.workspace?.id)) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
            // SUITE_PLANS: an ended trial or plan is read only (the same rule as the rest of Recruit)
            const refusal = suiteWriteRefusal("recruit", request.workspace?.id, request.method);
            if (refusal) return reply.code(402).send(refusal);
            const path = String(request.url).split("?")[0].replace(/\/+$/, "");
            if (path === `${B}/settings`) return;
            if (!(await agencyModeOn(request.workspace.id))) return reply.code(409).send({ success: false, error: { code: "agency_mode_off", message: "This is part of agency mode. An owner or admin can turn it on in Recruit settings." } });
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
        const p = (request: any, k = "id") => String(request.params[k]).slice(0, 64);
        const linkedin = { config: { rateLimit: { max: 30, timeWindow: 60 * 1000 } } };

        api.get(`${B}/settings`, run((ctx) => getSettings(ctx)));
        api.patch(`${B}/settings`, validated(settingsBody, "body", (ctx, b) => setAgencyMode(ctx, b.agency_mode, { syncPool: syncPoolFromCandidates })));

        api.get(`${B}/clients`, validated(clientsQuery, "query", (ctx, q) => listClients(ctx, q)));
        api.get(`${B}/clients/check`, validated(checkQuery, "query", async (ctx, q) => ({ similar: await findSimilarClients(ctx, q, q.exclude) })));
        api.post(`${B}/clients`, validated(createClientBody, "body", (ctx, b) => createClient(ctx, b as any), 201));
        api.get(`${B}/clients/:id`, run((ctx, r) => getClient(ctx, p(r))));
        api.patch(`${B}/clients/:id`, validated(patchClientBody, "body", (ctx, b, r) => updateClient(ctx, p(r), b as any)));
        api.delete(`${B}/clients/:id`, run((ctx, r) => deleteClient(ctx, p(r))));

        api.get(`${B}/pool`, validated(poolQuery, "query", (ctx, q) => listPool(ctx, { ...q, open_to_work: q.open_to_work === "1" })));
        api.post(`${B}/pool/sync`, run((ctx) => syncPool(ctx)));
        api.get(`${B}/pool/:id`, run((ctx, r) => getPoolPerson(ctx, p(r))));
        api.patch(`${B}/pool/:id`, validated(ownerBody, "body", (ctx, b, r) => reassignPoolPerson(ctx, p(r), b.owner_id)));
        api.post(`${B}/jobs/:id/pool`, validated(poolAddBody, "body", (ctx, b, r) => addPoolPeopleToJob(ctx, p(r), b.person_ids, r.log)));

        api.get(`${B}/jobs/:id/shortlists`, run((ctx, r) => listShortlists(ctx, p(r))));
        api.post(`${B}/jobs/:id/shortlists`, validated(shortlistBody, "body", (ctx, b, r) => createShortlist(ctx, p(r), b as any), 201));
        api.get(`${B}/shortlists/:id`, run((ctx, r) => getShortlist(ctx, p(r))));
        api.get(`${B}/shortlists/:id/preview`, run((ctx, r) => previewShortlist(ctx, p(r))));
        api.patch(`${B}/shortlists/:id`, validated(shortlistPatch, "body", (ctx, b, r) => updateShortlist(ctx, p(r), b as any)));
        api.delete(`${B}/shortlists/:id`, run((ctx, r) => deleteShortlist(ctx, p(r))));
        api.post(`${B}/shortlists/:id/items`, validated(itemsBody, "body", (ctx, b, r) => addItems(ctx, p(r), b.candidate_ids)));
        api.patch(`${B}/shortlists/:id/items/:itemId`, validated(itemPatch, "body", (ctx, b, r) => updateItem(ctx, p(r), p(r, "itemId"), b as any)));
        api.delete(`${B}/shortlists/:id/items/:itemId`, run((ctx, r) => removeItem(ctx, p(r), p(r, "itemId"))));
        api.post(`${B}/shortlists/:id/items/:itemId/draft-note`, { config: { rateLimit: { max: 20, timeWindow: 60 * 1000 } } }, run((ctx, r) => draftSubmissionNote(ctx, p(r), p(r, "itemId"), { log: r.log })));
        api.post(`${B}/shortlists/:id/links`, validated(linkBody, "body", (ctx, b, r) => createShareLink(ctx, p(r), b), 201));
        api.patch(`${B}/share-links/:id`, validated(linkPatch, "body", (ctx, b, r) => updateShareLink(ctx, p(r), b)));
        api.post(`${B}/share-links/:id/revoke`, run((ctx, r) => revokeShareLink(ctx, p(r))));

        api.get(`${B}/candidates/:id/agency`, run((ctx, r) => candidateAgencyInfo(ctx, p(r))));
        api.get(`${B}/candidates/:id/contacts`, run(async (ctx, r) => getContacts(ctx, await personOfCandidate(ctx, p(r)))));
        api.put(`${B}/candidates/:id/contacts`, validated(contactsBody, "body", async (ctx, b, r) => setContacts(ctx, await personOfCandidate(ctx, p(r)), b as any)));
        api.post(`${B}/candidates/:id/contacts/remove`, run(async (ctx, r) => removeContacts(ctx, await personOfCandidate(ctx, p(r)))));
        api.get(`${B}/pool/:id/contacts`, run(async (ctx, r) => getContacts(ctx, await personOfPoolEntry(ctx, p(r)))));
        api.put(`${B}/pool/:id/contacts`, validated(contactsBody, "body", async (ctx, b, r) => setContacts(ctx, await personOfPoolEntry(ctx, p(r)), b as any)));
        api.post(`${B}/pool/:id/contacts/remove`, run(async (ctx, r) => removeContacts(ctx, await personOfPoolEntry(ctx, p(r)))));
        api.put(`${B}/candidates/:id/placement`, validated(placementBody, "body", (ctx, b, r) => savePlacement(ctx, p(r), b as any)));

        api.get(`${B}/placements`, validated(placementsQuery, "query", (ctx, q) => listPlacements(ctx, q)));
        api.get(`${B}/placements/summary`, validated(placementsQuery, "query", (ctx, q) => placementSummary(ctx, q)));
        api.patch(`${B}/placements/:id`, validated(placementPatch, "body", (ctx, b, r) => patchPlacement(ctx, p(r), b as any)));
        api.delete(`${B}/placements/:id`, run((ctx, r) => deletePlacement(ctx, p(r))));

        api.get(`${B}/bd/daily-leads`, validated(dailyQuery, "query", (ctx, q) => hiringFromDailyLeads(ctx, q)));
        api.post(`${B}/bd/jobs-search`, linkedin, validated(jobsSearchBody, "body", (ctx, b, r) => searchHiringCompanies(ctx, b as any, r.log)));
        api.post(`${B}/bd/hiring-managers`, linkedin, validated(managersBody, "body", (ctx, b, r) => findHiringManagers(ctx, b as any, r.log)));
        api.post(`${B}/bd/lists`, validated(listBody, "body", (ctx, b, r) => saveOutreachList(ctx, b as any, r.log), 201));
    });

    // ---------------------------------------------------------------- the client's side (no login)
    await fastify.register(async (pub: any) => {
        const view = { config: { rateLimit: { max: 60, timeWindow: 60 * 1000 } } };
        const write = { config: { rateLimit: { max: 20, timeWindow: 60 * 1000 } } };
        const headers = (reply: any) => reply.header("cache-control", "no-store").header("x-robots-tag", "noindex, nofollow").header("referrer-policy", "no-referrer");
        pub.get("/api/v1/public/recruit-shortlist/:token", view, async (request: any, reply: any) => {
            const data = await openPublicShortlist(request.params.token);
            if (!data) return headers(reply).code(404).send(inactiveBody);
            return headers(reply).send({ success: true, data });
        });
        pub.post("/api/v1/public/recruit-shortlist/:token/feedback", write, async (request: any, reply: any) => {
            const parsed = feedbackBody.safeParse(request.body ?? {});
            if (!parsed.success) return headers(reply).code(400).send(violationBody(zodViolations(parsed.error)));
            const out = await submitPublicFeedback(request.params.token, parsed.data as any);
            if (out === null) return headers(reply).code(404).send(inactiveBody);
            if (out === "no_item") return headers(reply).code(404).send({ success: false, error: { code: "not_found", message: "That candidate is not on this shortlist" } });
            return headers(reply).send({ success: true, data: out });
        });
    });
}
