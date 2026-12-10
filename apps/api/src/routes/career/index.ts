/**
 * /api/v1/career: Plutomis Career, the job seeker's suite (migration 130, feature flag CAREERS_SUITE, off by default).
 *
 *   GET    /status                                 { enabled }                                           (never gated by the flag)
 *   GET    /home                                   counts per stage, reminders due, new alert jobs, profile steps
 *   GET    /profile                                the career profile + whether the person has their own LinkedIn account connected
 *   PUT    /profile                                merge into the career profile                                       member and up
 *   POST   /profile/linkedin                       read the person's OWN LinkedIn profile (1 LinkedIn call)            member and up
 *   GET    /profile/tips                           the free profile checks + the latest AI tips
 *   POST   /profile/tips                           AI tips for headline and About (AI credits: career.profile_tips)   member and up
 *   GET    /lookup?type=location|company&q=        LinkedIn ids for the location and company filters (1 LinkedIn call)
 *   POST   /jobs/search { filters, cursor? }       a LinkedIn job search (1 LinkedIn call)
 *   GET    /jobs/alerts                            jobs the alerts found that are not dismissed
 *   GET    /jobs/:linkedinJobId                    a job with its description (1 LinkedIn call the first time, then kept)
 *   PATCH  /jobs/:id { seen?, dismissed? }         an alert job looked at or dismissed
 *   GET|POST|PATCH|DELETE /searches[/:id]          saved searches; alert_enabled turns the daily alert on (off by default)
 *   GET    /applications?stage                     the tracker (500 at most)
 *   POST   /applications                           track a LinkedIn job ({ linkedin_job_id }) or one added by hand
 *   GET    /applications/:id                       a card with its job, timeline, contacts and AI documents
 *   PATCH  /applications/:id                       stage, dates, salary, next step, reminder, notes
 *   DELETE /applications/:id
 *   POST   /applications/:id/notes { body }        a note on the timeline
 *   POST   /applications/:id/match                 the free keyword check against the person's resume and LinkedIn profile
 *   POST   /applications/:id/ai/:kind              fit | tailor | cover_letter | interview_prep (AI credits: career.<kind>)
 *   POST   /applications/:id/docs/:kind { text? }  the latest AI document of that kind as a PRIVATE doc on the Docs page          member and up
 *   POST   /applications/:id/people                the hiring team and warm paths (up to 4 LinkedIn calls)
 *   POST   /applications/:id/list { contact_ids, name? }   chosen contacts become a list, for a campaign the person starts
 *   PATCH  /contacts/:id { status?, role? }   DELETE /contacts/:id
 *   POST   /contacts/:id/note                      a note draft for that person (AI credits: career.note)
 *   POST   /contacts/:id/send-note                 send that saved note to that ONE person as a LinkedIn connection request, from the person's own account
 *                                                  (the only write to LinkedIn: one person per request, the account's daily connection budget applies, see send-note.ts)
 *
 * Runs behind authenticate + verifyWorkspaceAccess + the CAREERS_SUITE flag (off: 404 as if the route did not exist). Workspace AND person come from the
 * verified request; every record belongs to one person, and another person's record answers the same 404 as a missing one. LinkedIn calls use only the
 * person's own account and count against the shared per-account daily cap. Nothing here applies to a job, sends a message or edits LinkedIn.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, badRequest, notFound, requireWrite, type CrmContext } from "../../services/crm/common.js";
import { deferCreditsForRoutes, isCreditsExhausted } from "../../services/ai-credits/meter.js";
import { groqChatJson } from "../../services/ai/groq.js";
import { careerSuiteEnabled, CAREER_NOT_FOUND } from "../../services/career/flag.js";
import { ensureFreshGrants, suiteWriteRefusal } from "../../services/suite-plans/grants.js";
import { jobFilters, SENIORITIES, WORK_MODES } from "../../services/career/filters.js";
import { keywordCheck } from "../../services/career/keywords.js";
import { AI_KINDS, CREDIT_ACTION, buildNotePrompt, documentMarkdown, buildProfilePrompt, profileChecks, readNote, readProfileTips, writeForJob, type AiKind, type DraftLlm } from "../../services/career/ai.js";
import { callsLeft, linkedinFailure, ownAccount, realCareerLinkedIn, type CareerLinkedInFactory } from "../../services/career/linkedin.js";
import { CONTACT_ROLES } from "../../services/career/people.js";
import { burstAi, burstLinkedIn, findHiringTeam, linkedinFor, searchJobs } from "../../services/career/actions.js";
import { profileAsText, type JobCard } from "../../services/career/parse.js";
import { saveContactsAsList } from "../../services/career/save-list.js";
import { realSendInvite, sendContactNote, type SendInvite } from "../../services/career/send-note.js";
import { createDoc } from "../../services/docs.service.js";
import {
    CONTACT_STATUSES, STAGES, addNote, alertInbox, appRow, applicationDetail, completeness, contactRow, createApplication, createSearch, deleteApplication, deleteContact, deleteSearch,
    homeSummary, jobByLinkedInId, jobFactsOf, jobView, latestDocuments, listApplications, listSearches, markJob, patchApplication, patchContact, patchSearch, personText,
    profileOf, profileRow, pruneDocuments, saveCompanyFacts, saveDocument, saveJobDetail, saveLinkedInSnapshot, saveNoteDraft, saveProfile, setFitScore,
} from "../../services/career/store.js";

const B = "/api/v1/career";
const id = z.string().min(1).max(64);
const shortText = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().optional());
const httpsUrl = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(1000).url().refine((u) => /^https:\/\//i.test(u), "must start with https://").nullable().optional());

export const profileBody = z
    .object({
        target_titles: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
        target_locations: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
        seniority: z.array(z.enum(SENIORITIES)).max(SENIORITIES.length).optional(),
        work_modes: z.array(z.enum(WORK_MODES)).max(WORK_MODES.length).optional(),
        min_salary: z.number().int().min(0).max(100_000_000).nullable().optional(),
        salary_currency: z.string().regex(/^[A-Z]{3}$/, "a three letter currency code").nullable().optional(),
        resume_text: z.string().max(30000).optional(),
        highlights: z.string().max(3000).optional(),
    })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["target_titles"] });

export const searchBody = z.object({ name: z.string().trim().max(120).nullable().optional(), filters: jobFilters, alert_enabled: z.boolean().optional() }).strict();
export const searchPatch = z
    .object({ name: z.string().trim().min(1).max(120).optional(), filters: jobFilters.optional(), alert_enabled: z.boolean().optional() })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["name"] });
export const jobSearchBody = z.object({ filters: jobFilters, cursor: z.string().min(1).max(2000).nullable().optional() }).strict();
export const lookupQuery = z.object({ type: z.enum(["location", "company"]), q: z.string().trim().min(2).max(80) }).strict();
export const jobMarkBody = z.object({ seen: z.boolean().optional(), dismissed: z.boolean().optional() }).strict().refine((b) => b.seen !== undefined || b.dismissed !== undefined, { message: "Send seen or dismissed", path: ["seen"] });

export const createAppBody = z.union([
    z.object({ linkedin_job_id: z.string().regex(/^\d{1,20}$/), stage: z.enum(STAGES).optional() }).strict(),
    z.object({ title: z.string().trim().min(1).max(300), company_name: z.string().trim().min(1).max(255), location: shortText(255), url: httpsUrl, description: shortText(20000), stage: z.enum(STAGES).optional() }).strict(),
]);
export const patchAppBody = z
    .object({
        title: z.string().trim().min(1).max(300).optional(),
        company_name: z.string().trim().max(255).optional(),
        location: shortText(255),
        url: httpsUrl,
        description: shortText(20000),
        stage: z.enum(STAGES).optional(),
        applied_at: z.preprocess((v) => (v === "" ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date like 2026-11-07").nullable().optional()),
        salary_min: z.number().int().min(0).max(100_000_000).nullable().optional(),
        salary_max: z.number().int().min(0).max(100_000_000).nullable().optional(),
        salary_currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
        next_step: shortText(300),
        reminder_at: z.preprocess((v) => (v === "" ? null : v), z.string().datetime({ offset: true }).nullable().optional()),
        notes: shortText(10000),
    })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["stage"] });
export const noteBody = z.object({ body: z.string().trim().min(1).max(4000) }).strict();
export const contactPatchBody = z.object({ status: z.enum(CONTACT_STATUSES).optional(), role: z.enum(CONTACT_ROLES).optional() }).strict().refine((b) => b.status !== undefined || b.role !== undefined, { message: "Send status or role", path: ["status"] });
export const docBody = z.object({ text: z.string().trim().min(1).max(20000).nullable().optional() }).strict();
export const listBody = z.object({ contact_ids: z.array(id).min(1).max(50), name: z.string().trim().max(255).nullable().optional() }).strict();

export { aiBurst, linkedinBurst } from "../../services/career/actions.js";

const DETAIL_TTL_MS = 7 * 24 * 3600 * 1000;
const COMPANY_TTL_MS = 30 * 24 * 3600 * 1000;

export default async function careerRoutes(fastify: any, opts: { llm?: DraftLlm; linkedin?: CareerLinkedInFactory; sendInvite?: SendInvite } = {}) {
    const sendInvite: SendInvite = opts.sendInvite ?? realSendInvite;
    const llm: DraftLlm = opts.llm ?? ((o) => (groqChatJson as any)(o));
    const linkedinFor_: CareerLinkedInFactory = opts.linkedin ?? realCareerLinkedIn;
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.addHook("preHandler", async (request: any, reply: any) => {
        if (reply.sent) return;
        const path = String(request.url).split("?")[0].replace(/\/+$/, "");
        if (!path.startsWith(B) || path === `${B}/status`) return;
        if (!careerSuiteEnabled(request.workspace?.id)) return reply.code(404).send(CAREER_NOT_FOUND);
        // SUITE_PLANS: an ended trial or plan is read only (the same rule as Funding and Recruit)
        const refusal = suiteWriteRefusal("career", request.workspace?.id, request.method);
        if (refusal) return reply.code(402).send(refusal);
    });
    // AI credits (off unless switched on): charged on the first model call of these routes, given back on a 5xx
    deferCreditsForRoutes(fastify, (request) => {
        const url = String(request.routeOptions?.url ?? "");
        if (!url.startsWith(B)) return null;
        if (url === `${B}/applications/:id/ai/:kind`) {
            const kind = String(request.params?.kind ?? "") as AiKind;
            return (AI_KINDS as readonly string[]).includes(kind) ? { action: CREDIT_ACTION[kind], entity: { type: "career_application", id: String(request.params?.id ?? "").slice(0, 64) } } : null;
        }
        if (url === `${B}/profile/tips` && request.method === "POST") return { action: CREDIT_ACTION.profile_tips };
        if (url === `${B}/contacts/:id/note`) return { action: CREDIT_ACTION.note };
        return null;
    });

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    const fail = (reply: any, err: any, what: "linkedin" | "ai" | "plain" = "plain") => {
        const mapped: any = linkedinFailure(err);
        if (mapped instanceof CrmError) return reply.code(mapped.status).send({ success: false, error: { code: mapped.code, message: mapped.message, ...(mapped.extra ?? {}) } });
        if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: { code: "ai_credits_exhausted", message: err.message } });
        if (what === "plain") throw err;
        fastify.log.warn({ err: String(err?.message ?? err).slice(0, 300), what }, "[CAREER] call failed");
        const message = what === "ai" ? (err?.code === "draft_incomplete" ? err.message : "Could not write this right now, please try again") : "LinkedIn did not answer right now, please try again";
        return reply.code(503).send({ success: false, error: { code: "unavailable", message } });
    };
    type Status = number | ((data: any) => number);
    const handle = (what: "linkedin" | "ai" | "plain", fn: (ctx: CrmContext, request: any) => Promise<unknown>, status: Status = 200) => async (request: any, reply: any) => {
        try {
            const data = await fn(ctxOf(request), request);
            return reply.code(typeof status === "function" ? status(data) : status).send({ success: true, data });
        } catch (err) {
            return fail(reply, err, what);
        }
    };
    const validated = <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, source: "body" | "query", what: "linkedin" | "ai" | "plain", fn: (ctx: CrmContext, input: T, request: any) => Promise<unknown>, status: Status = 200) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(source === "body" ? (request.body ?? {}) : (request.query ?? {}));
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        return handle(what, (ctx, req) => fn(ctx, parsed.data, req), status)(request, reply);
    };
    const param = (request: any, key = "id") => String(request.params?.[key] ?? "").slice(0, 64);
    const linkedinOf = (ctx: CrmContext) => linkedinFor(ctx, linkedinFor_);

    /** The description of the job behind a card: kept, or read once from LinkedIn (1 call) when the card came from LinkedIn and has none yet. */
    async function ensureDescription(ctx: CrmContext, app: any): Promise<{ description: string | null; company_about: string | null; job: any | null }> {
        const facts = await jobFactsOf(ctx, app);
        if (facts.description || !facts.job) return facts;
        const fresh = facts.job.detail_fetched_at && Date.now() - new Date(facts.job.detail_fetched_at).getTime() < DETAIL_TTL_MS;
        if (fresh) return facts;
        const account = await ownAccount(ctx);
        if (!account) return facts;
        burstLinkedIn(ctx);
        const detail = await linkedinFor_(account).getJob(String(facts.job.linkedin_job_id));
        await saveJobDetail(ctx, String(facts.job.id), detail);
        return { ...facts, description: detail.description };
    }

    async function companyAbout(ctx: CrmContext, job: any | null): Promise<string | null> {
        if (!job?.company_linkedin_id) return job?.company_about ?? null;
        if (job.company_fetched_at && Date.now() - new Date(job.company_fetched_at).getTime() < COMPANY_TTL_MS) return job.company_about ?? null;
        const account = await ownAccount(ctx);
        if (!account) return null;
        try {
            burstLinkedIn(ctx);
            const f = await linkedinFor_(account).getCompany(String(job.company_linkedin_id));
            await saveCompanyFacts(ctx, String(job.id), f);
            return f.about;
        } catch {
            return null; // the prep works without the company page
        }
    }

    // ---- status, home, profile --------------------------------------------------------------------------------------------------------
    fastify.get(`${B}/status`, async (request: any, reply: any) => { await ensureFreshGrants(); return reply.send({ success: true, data: { enabled: careerSuiteEnabled(request.workspace?.id) } }); });
    fastify.get(`${B}/home`, handle("plain", (ctx) => homeSummary(ctx)));

    const profileView = async (ctx: CrmContext) => {
        const profile = profileOf(await profileRow(ctx));
        const account = await ownAccount(ctx);
        return { profile, completeness: completeness(profile), account: account ? { connected: true, name: account.name, calls_left_today: await callsLeft(account.account_id) } : { connected: false, name: null, calls_left_today: 0 } };
    };
    fastify.get(`${B}/profile`, handle("plain", (ctx) => profileView(ctx)));
    fastify.put(`${B}/profile`, validated(profileBody, "body", "plain", async (ctx, body) => {
        await saveProfile(ctx, body);
        return profileView(ctx);
    }));
    fastify.post(`${B}/profile/linkedin`, handle("linkedin", async (ctx) => {
        requireWrite(ctx);
        const { li } = await linkedinOf(ctx);
        await saveLinkedInSnapshot(ctx, await li.ownProfile());
        return profileView(ctx);
    }));
    const tipsFacts = (p: ReturnType<typeof profileOf>) => ({ headline: p.linkedin?.headline ?? null, about: p.linkedin?.about ?? null, text: personText(p), targets: p.target_titles, skills: p.linkedin?.skills ?? [] });
    fastify.get(`${B}/profile/tips`, handle("plain", async (ctx) => {
        const p = profileOf(await profileRow(ctx));
        return { checks: p.linkedin ? profileChecks(tipsFacts(p)) : [], has_linkedin: !!p.linkedin, latest: (await latestDocuments(ctx, null)).profile_tips ?? null };
    }));
    fastify.post(`${B}/profile/tips`, handle("ai", async (ctx) => {
        requireWrite(ctx);
        const p = profileOf(await profileRow(ctx));
        if (!p.linkedin) throw badRequest("Read your LinkedIn profile first, so the tips are about your real profile");
        burstAi(ctx);
        const tips = readProfileTips(await llm({ prompt: buildProfilePrompt(tipsFacts(p)), temperature: 0.5, maxTokens: 1600 }));
        const doc = await saveDocument(ctx, null, "profile_tips", tips);
        return { checks: profileChecks(tipsFacts(p)), has_linkedin: true, latest: doc };
    }));

    // ---- jobs -------------------------------------------------------------------------------------------------------------------------
    fastify.get(`${B}/lookup`, validated(lookupQuery, "query", "linkedin", async (ctx, q) => {
        const { li } = await linkedinOf(ctx);
        return { items: await li.lookup(q.type === "location" ? "LOCATION" : "COMPANY", q.q) };
    }));
    fastify.post(`${B}/jobs/search`, validated(jobSearchBody, "body", "linkedin", (ctx, b) => searchJobs(ctx, b.filters, b.cursor ?? null, linkedinFor_)));
    fastify.get(`${B}/jobs/alerts`, handle("plain", (ctx) => alertInbox(ctx, 100)));
    fastify.get(`${B}/jobs/:linkedinJobId`, handle("linkedin", async (ctx, request) => {
        const liId = String(request.params.linkedinJobId ?? "");
        if (!/^\d{1,20}$/.test(liId)) throw notFound("Job");
        let row = await jobByLinkedInId(ctx, liId);
        if (!row) throw notFound("Job");
        const fresh = row.detail_fetched_at && Date.now() - new Date(row.detail_fetched_at).getTime() < DETAIL_TTL_MS;
        if (!fresh) {
            const { li } = await linkedinOf(ctx);
            await saveJobDetail(ctx, String(row.id), await li.getJob(liId));
            row = await jobByLinkedInId(ctx, liId);
        }
        return jobView(ctx, row);
    }));
    fastify.patch(`${B}/jobs/:id`, validated(jobMarkBody, "body", "plain", async (ctx, b, request) => markJob(ctx, param(request), b)));

    // ---- saved searches ---------------------------------------------------------------------------------------------------------------
    fastify.get(`${B}/searches`, handle("plain", async (ctx) => ({ items: await listSearches(ctx) })));
    fastify.post(`${B}/searches`, validated(searchBody, "body", "plain", (ctx, b) => createSearch(ctx, b), 201));
    fastify.patch(`${B}/searches/:id`, validated(searchPatch, "body", "plain", (ctx, b, request) => patchSearch(ctx, param(request), b)));
    fastify.delete(`${B}/searches/:id`, handle("plain", (ctx, request) => deleteSearch(ctx, param(request))));

    // ---- applications -----------------------------------------------------------------------------------------------------------------
    fastify.get(`${B}/applications`, handle("plain", async (ctx, request) => {
        const stage = String(request.query?.stage ?? "");
        if (stage && !(STAGES as readonly string[]).includes(stage)) throw badRequest("Unknown stage");
        return listApplications(ctx, stage ? { stage: stage as any } : {});
    }));
    // 201 for a new card, 200 for a job that was already tracked
    fastify.post(`${B}/applications`, validated(createAppBody, "body", "plain", async (ctx, b) => {
        return "linkedin_job_id" in b
            ? await (async () => {
                  const row = await jobByLinkedInId(ctx, b.linkedin_job_id);
                  if (!row) throw notFound("Job");
                  const card: JobCard = { linkedin_job_id: String(row.linkedin_job_id), title: row.title, company_name: row.company_name, company_linkedin_id: row.company_linkedin_id, location: row.location, url: row.url, posted_at: null };
                  return createApplication(ctx, { linkedin_job: card, stage: b.stage });
              })()
            : await createApplication(ctx, { title: b.title, company_name: b.company_name, location: b.location ?? null, url: b.url ?? null, description: b.description ?? null, stage: b.stage });
    }, (d) => (d?.created ? 201 : 200)));
    fastify.get(`${B}/applications/:id`, handle("plain", (ctx, request) => applicationDetail(ctx, param(request))));
    fastify.patch(`${B}/applications/:id`, validated(patchAppBody, "body", "plain", (ctx, b, request) => patchApplication(ctx, param(request), b)));
    fastify.delete(`${B}/applications/:id`, handle("plain", (ctx, request) => deleteApplication(ctx, param(request))));
    fastify.post(`${B}/applications/:id/notes`, validated(noteBody, "body", "plain", (ctx, b, request) => addNote(ctx, param(request), b.body), 201));

    fastify.post(`${B}/applications/:id/match`, handle("linkedin", async (ctx, request) => {
        const app = await appRow(ctx, param(request));
        const { description } = await ensureDescription(ctx, app);
        const check = keywordCheck({ description, title: app.title, resume: personText(profileOf(await profileRow(ctx))) });
        if (check.usable && ctx.role !== "viewer") {
            await setFitScore(ctx, String(app.id), check.score);
            // kept so the Fit tab shows the last check; the older ones are pruned below
            await saveDocument(ctx, String(app.id), "keywords", check as unknown as Record<string, unknown>, new Date(), { quiet: true });
            await pruneDocuments(ctx, String(app.id), "keywords", 3);
        }
        return check;
    }));

    fastify.post(`${B}/applications/:id/ai/:kind`, handle("ai", async (ctx, request) => {
        const kind = String(request.params.kind ?? "") as AiKind;
        if (!(AI_KINDS as readonly string[]).includes(kind)) throw notFound("Action");
        requireWrite(ctx);
        const app = await appRow(ctx, param(request));
        const profile = profileOf(await profileRow(ctx));
        const resume = personText(profile);
        if (resume.trim().length < 200) throw badRequest("Add your resume text or read your LinkedIn profile in Career profile first. The AI only uses facts from there.");
        const { description, job } = await ensureDescription(ctx, app);
        if (!description || description.trim().length < 80) throw badRequest("This job has no description yet. Paste it on the card first.");
        burstAi(ctx);
        const about = kind === "interview_prep" || kind === "cover_letter" ? await companyAbout(ctx, job) : job?.company_about ?? null;
        const check = keywordCheck({ description, title: app.title, resume });
        const body = await writeForJob(kind, { title: app.title, company: app.company_name || "the company", location: app.location ?? null, description, company_about: about }, { name: profile.linkedin?.name ?? null, resume, highlights: profile.highlights || null, targets: profile.target_titles }, check, llm);
        if (check.usable) await setFitScore(ctx, String(app.id), check.score);
        return saveDocument(ctx, String(app.id), kind, body);
    }));

    fastify.post(`${B}/applications/:id/docs/:kind`, validated(docBody, "body", "plain", async (ctx, b, request) => {
        const kind = String(request.params.kind ?? "") as AiKind;
        if (!(AI_KINDS as readonly string[]).includes(kind)) throw notFound("Document");
        requireWrite(ctx);
        const app = await appRow(ctx, param(request));
        const doc = (await latestDocuments(ctx, String(app.id)))[kind];
        if (!doc) throw notFound("Document");
        const { title, markdown } = documentMarkdown(kind, doc.body, { title: app.title, company: app.company_name || "the company" }, kind === "cover_letter" ? b.text ?? null : null);
        // private: a job search is the person's own business, teammates do not see the doc
        const out = await createDoc(ctx.workspaceId, { userId: ctx.userId, role: ctx.role }, { title, markdown, visibility: "private" }, request.log);
        return { doc_id: out.id, title };
    }, 201));
    fastify.post(`${B}/applications/:id/people`, handle("linkedin", (ctx, request) => findHiringTeam(ctx, param(request), linkedinFor_)));
    fastify.post(`${B}/applications/:id/list`, validated(listBody, "body", "plain", async (ctx, b, request) => saveContactsAsList(ctx, param(request), b, await ownAccount(ctx), request.log), 201));

    // ---- contacts ---------------------------------------------------------------------------------------------------------------------
    fastify.patch(`${B}/contacts/:id`, validated(contactPatchBody, "body", "plain", (ctx, b, request) => patchContact(ctx, param(request), b)));
    fastify.delete(`${B}/contacts/:id`, handle("plain", (ctx, request) => deleteContact(ctx, param(request))));
    fastify.post(`${B}/contacts/:id/note`, handle("ai", async (ctx, request) => {
        requireWrite(ctx);
        const c = await contactRow(ctx, param(request));
        const app = await appRow(ctx, String(c.application_id));
        const profile = profileOf(await profileRow(ctx));
        burstAi(ctx);
        const draft = readNote(await llm({
            prompt: buildNotePrompt({ contact: c.name, contactHeadline: c.headline ?? null, role: c.role, why: c.why ?? null, job: app.title, company: app.company_name || "the company", person: profile.linkedin?.name ?? null, resume: personText(profile) || profileAsText(profile.linkedin) }),
            temperature: 0.5,
            maxTokens: 700,
        }));
        return saveNoteDraft(ctx, String(c.id), draft);
    }));
    // The one write to LinkedIn: a button, a confirm, one person. member and up; refused with 402 once a Career plan or trial has ended (the hook above).
    fastify.post(`${B}/contacts/:id/send-note`, handle("plain", async (ctx, request) => sendContactNote(ctx, param(request), sendInvite, request.log)));
}
