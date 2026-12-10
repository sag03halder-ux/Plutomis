/**
 * Xupy tools for Plutomis Career (migration 130). They exist only while the Career suite is on for the workspace (CAREERS_SUITE): with it off they are
 * not offered to the model (applyCareerFlag) and refuse to run. Every call goes through the same services as the Career pages, as the person in the
 * chat: their own LinkedIn account, the shared daily LinkedIn cap and the burst guard. Nothing here applies to a job, sends a message or edits LinkedIn.
 * Tracking a job and looking up a hiring team wait for the person's Confirm on a card; drafting a note returns facts and the rules, Xupy writes the draft
 * in the chat and the person sends it themselves.
 */
import { z } from "zod";
import { careerSuiteEnabled } from "../../career/flag.js";
import { findHiringTeam, lookupFirst, searchJobs } from "../../career/actions.js";
import { keywordCheck } from "../../career/keywords.js";
import { NOTE_MAX } from "../../career/ai.js";
import { realCareerLinkedIn, type CareerLinkedInFactory } from "../../career/linkedin.js";
import { appRow, contactRow, createApplication, jobByLinkedInId, jobFactsOf, listApplications, personText, profileOf, profileRow, STAGES } from "../../career/store.js";
import { ToolRefused, asNotFound, clip, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

export const CAREER_TOOL_NAMES = ["career_find_jobs", "career_list_applications", "career_track_job", "career_tailor_for_job", "career_find_hiring_team", "career_draft_note"] as const;
export const CAREER_TOOL_SET: ReadonlySet<string> = new Set(CAREER_TOOL_NAMES);

/** Tests replace LinkedIn here; production uses the real door (lib/unipile.ts through services/career/linkedin.ts). */
export const careerLinkedIn: { factory: CareerLinkedInFactory } = { factory: realCareerLinkedIn };

const ctxOf = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer") });
const OFF = "Plutomis Career is not switched on for this workspace.";
const id = z.string().min(1).max(64);

async function guarded<T>(c: SuiteCtx, fn: () => Promise<T>): Promise<T> {
    if (!careerSuiteEnabled(c.workspaceId)) throw new ToolRefused(OFF, "not_enabled");
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

const FIND = z.object({
    keywords: z.string().trim().min(1).max(200).describe("Job title or words, for example product designer"),
    location: z.string().trim().min(2).max(80).optional().describe("A city, region or country in plain words (one extra LinkedIn lookup)"),
    work_modes: z.array(z.enum(["on_site", "hybrid", "remote"])).max(3).optional(),
    posted_within_days: z.union([z.literal(1), z.literal(7), z.literal(30)]).optional(),
    seniority: z.array(z.enum(["intern", "entry", "associate", "mid_senior", "director", "executive"])).max(6).optional(),
}).strict();

export const careerFindJobsTool: SuiteTool<z.infer<typeof FIND>> = {
    name: "career_find_jobs", title: "Jobs found", tier: "T0", effect: "read", minRole: "viewer",
    description: "Search LinkedIn jobs for the person (Plutomis Career) through their OWN connected LinkedIn account. Each search uses one of the account's safe daily LinkedIn lookups, so search once with good words rather than many times. Returns up to 10 jobs; say which are already in their tracker. It cannot apply to jobs: the person applies on LinkedIn.",
    schema: FIND,
    async run(a, c) {
        return guarded(c, async () => {
            const ctx = ctxOf(c);
            const loc = a.location ? await lookupFirst(ctx, "LOCATION", a.location, careerLinkedIn.factory) : null;
            const out = await searchJobs(ctx, { keywords: a.keywords, work_modes: a.work_modes, posted_within_days: a.posted_within_days, seniority: a.seniority, ...(loc ? { locations: [loc] } : {}) }, null, careerLinkedIn.factory, 10);
            return {
                result: {
                    ok: true, count: out.items.length, location_used: loc?.label ?? null, open: "/career/jobs",
                    ...untrusted({ jobs: out.items.map((j) => ({ linkedin_job_id: j.linkedin_job_id, title: clip(j.title, 160), company: j.company_name, location: j.location, posted_at: j.posted_at, url: j.url, in_tracker: j.application_stage })) }),
                },
            };
        });
    },
};

const LIST = z.object({ stage: z.enum(STAGES).optional() }).strict();

export const careerListApplicationsTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "career_list_applications", title: "Job tracker", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the person's own job tracker in Plutomis Career (saved, applied, screening, interview, offer, rejected, withdrawn) with next steps and reminders. Private to them.",
    schema: LIST,
    async run(a, c) {
        return guarded(c, async () => {
            const out = await listApplications(ctxOf(c), a.stage ? { stage: a.stage } : {});
            return {
                result: {
                    ok: true, counts: out.counts, total: out.total, open: "/career/tracker",
                    ...untrusted({ applications: out.items.slice(0, 25).map((x) => ({ id: x.id, title: clip(x.title, 160), company: x.company_name, stage: x.stage, applied_at: x.applied_at, next_step: x.next_step, reminder_at: x.reminder_at, reminder_due: x.reminder_due, fit_score: x.fit_score, contacts: x.contacts })) }),
                },
            };
        });
    },
};

const TRACK = z.object({
    linkedin_job_id: z.string().regex(/^\d{1,20}$/).optional().describe("From career_find_jobs"),
    title: z.string().trim().min(1).max(300).optional().describe("For a job that is not on LinkedIn"),
    company: z.string().trim().min(1).max(255).optional(),
    stage: z.enum(["saved", "applied"]).default("saved"),
}).strict().refine((a) => !!a.linkedin_job_id || (!!a.title && !!a.company), { message: "Give linkedin_job_id, or title and company", path: ["linkedin_job_id"] });

export const careerTrackJobTool: SuiteTool<z.infer<typeof TRACK>> = {
    name: "career_track_job", title: "Job added to the tracker", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Add to tracker", pendingTitle: "Add this job to your tracker?",
    description: "Add a job to the person's Career tracker (a LinkedIn job from career_find_jobs, or one they name). Waits for the person to press Add on a card. It does not apply to the job.",
    schema: TRACK,
    confirm: () => "Adds a card to your job tracker.",
    async preflight(a, c) {
        return guarded(c, async () => {
            if (a.linkedin_job_id) {
                const row = await jobByLinkedInId(ctxOf(c), a.linkedin_job_id);
                if (!row) throw new ToolRefused("Find the job with career_find_jobs first.", "unknown_job");
                return { summary: `${clip(row.title, 120)} at ${clip(row.company_name ?? "the company", 80)} (${a.stage})`, openUrl: "/career/tracker" };
            }
            return { summary: `${clip(a.title, 120)} at ${clip(a.company, 80)} (${a.stage})`, openUrl: "/career/tracker" };
        });
    },
    async run(a, c) {
        return guarded(c, async () => {
            const ctx = ctxOf(c);
            let out;
            if (a.linkedin_job_id) {
                const row = await jobByLinkedInId(ctx, a.linkedin_job_id);
                if (!row) throw new ToolRefused("Find the job with career_find_jobs first.", "unknown_job");
                out = await createApplication(ctx, { linkedin_job: { linkedin_job_id: String(row.linkedin_job_id), title: row.title, company_name: row.company_name, company_linkedin_id: row.company_linkedin_id, location: row.location, url: row.url, posted_at: null }, stage: a.stage });
            } else out = await createApplication(ctx, { title: a.title!, company_name: a.company!, stage: a.stage });
            const app = out.application;
            return {
                result: { ok: true, created: out.created, application: { id: app.id, title: app.title, company: app.company_name, stage: app.stage } },
                action: { summary: `${clip(app.title, 120)} at ${clip(app.company_name, 80)}`, entity: null, openUrl: `/career/applications/${app.id}`, noActivity: true },
            };
        });
    },
};

const APP = z.object({ application_id: id.describe("From career_list_applications") }).strict();

export const careerTailorTool: SuiteTool<z.infer<typeof APP>> = {
    name: "career_tailor_for_job", title: "Job fit", tier: "T0", effect: "read", minRole: "viewer",
    description: "Compare one tracked job with the person's resume and LinkedIn profile: a keyword check (what matched, what is missing, what the job requires), plus the job description and resume text so you can suggest a tailored summary and bullets. Use ONLY facts from their resume; never invent experience. For a full fit read, tailored resume, cover letter or interview prep, point them to the card's Fit, Letter and Interview tabs.",
    schema: APP,
    async run(a, c) {
        return guarded(c, async () => {
            const ctx = ctxOf(c);
            const app = await appRow(ctx, a.application_id);
            const { description } = await jobFactsOf(ctx, app);
            const resume = personText(profileOf(await profileRow(ctx)));
            const check = keywordCheck({ description, title: app.title, resume });
            return {
                result: {
                    ok: true, open: `/career/applications/${app.id}?tab=fit`, job: { title: app.title, company: app.company_name },
                    keyword_check: { usable: check.usable, score: check.score, matched: check.matched, missing: check.missing, required_missing: check.required_missing, years_asked: check.years_asked, notes: check.notes },
                    rules: "Suggest only what the resume supports. If something required is missing, say so and suggest how to show related experience honestly.",
                    ...untrusted({ job_description: clip(description ?? "", 4000), resume: clip(resume, 4000) }),
                },
            };
        });
    },
};

export const careerFindHiringTeamTool: SuiteTool<z.infer<typeof APP>> = {
    name: "career_find_hiring_team", title: "Hiring team found", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Look them up", pendingTitle: "Look up the hiring team?",
    description: "Find who to reach for one tracked job: the likely hiring manager, recruiters, the person's 1st-degree connections and alumni at the company. Uses up to 4 of their account's safe daily LinkedIn lookups and saves the people on the card. Waits for the person to confirm. It does not contact anyone.",
    schema: APP,
    confirm: () => "Uses up to 4 LinkedIn lookups from your own account.",
    async preflight(a, c) {
        return guarded(c, async () => {
            const app = await appRow(ctxOf(c), a.application_id);
            return { summary: `People to reach at ${clip(app.company_name || "the company", 80)} for ${clip(app.title, 100)}`, openUrl: `/career/applications/${app.id}?tab=people` };
        });
    },
    async run(a, c) {
        return guarded(c, async () => {
            const out = await findHiringTeam(ctxOf(c), a.application_id, careerLinkedIn.factory);
            return {
                result: { ok: true, found: out.found, stopped: out.stopped, ...untrusted({ people: out.contacts.map((p) => ({ contact_id: p.id, name: p.name, headline: clip(p.headline ?? "", 160), role: p.role, why: p.why, degree: p.network_distance })) }) },
                action: { summary: `${out.found} people for this job`, entity: null, openUrl: `/career/applications/${a.application_id}?tab=people`, noActivity: true },
            };
        });
    },
};

const NOTE = z.object({ contact_id: id.describe("From career_find_hiring_team") }).strict();

export const careerDraftNoteTool: SuiteTool<z.infer<typeof NOTE>> = {
    name: "career_draft_note", title: "Note facts", tier: "T0", effect: "read", minRole: "viewer",
    description: `Get what you need to draft a short LinkedIn note from the person to one contact found for a job: the contact, why they matter, the job and the person's background. Write the draft in your answer (a connection note at most ${NOTE_MAX} characters, plus a longer message). The person copies and sends it themselves, or saves the contacts as a list for a campaign.`,
    schema: NOTE,
    async run(a, c) {
        return guarded(c, async () => {
            const ctx = ctxOf(c);
            const contact = await contactRow(ctx, a.contact_id);
            const app = await appRow(ctx, String(contact.application_id));
            const profile = profileOf(await profileRow(ctx));
            return {
                result: {
                    ok: true, open: `/career/applications/${app.id}?tab=people`, note_max_characters: NOTE_MAX,
                    rules: "Plain and honest. Use only facts from the background. No em dashes. Never guess pronouns. Do not sign with a name you were not given. Nothing is sent: the person sends it.",
                    job: { title: app.title, company: app.company_name },
                    ...untrusted({ contact: { name: contact.name, headline: contact.headline, role: contact.role, why: contact.why }, background: clip(personText(profile), 2500), sender_name: profile.linkedin?.name ?? null }),
                },
            };
        });
    },
};

export const CAREER_TOOLS: SuiteTool<any>[] = [careerFindJobsTool, careerListApplicationsTool, careerTrackJobTool, careerTailorTool, careerFindHiringTeamTool, careerDraftNoteTool];

const nameOf = (def: any): string => String(def?.function?.name ?? def?.name ?? "");

/**
 * The tool list for one request. Career off for the workspace: the career tools are taken out, so the model sees exactly what it saw before the suite
 * existed. Career on: they are offered whatever the focus of the message (a job seeker's words rarely match the outreach focus words).
 */
export function applyCareerFlag<T>(offered: T[], all: T[], enabled: boolean): T[] {
    if (!enabled) return offered.filter((d) => !CAREER_TOOL_SET.has(nameOf(d)));
    const have = new Set(offered.map(nameOf));
    return [...offered, ...all.filter((d) => CAREER_TOOL_SET.has(nameOf(d)) && !have.has(nameOf(d)))];
}
