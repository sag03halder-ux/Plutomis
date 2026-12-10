/**
 * Xupy tools for Plutomis Recruit (flag RECRUITER_SUITE, per workspace, off by default: with it off these are neither offered nor run, see
 * RECRUIT_TOOL_SET and applyRecruitFlag). Reads and drafts only:
 *   list_recruit_jobs            the jobs and how many candidates sit at each stage
 *   draft_recruit_job            creates a job as a DRAFT (its own list too) after the person presses Confirm on a card
 *   explain_candidate_fit        the rules-based fit of one candidate (must-haves met with evidence, missing, red flags)
 *   suggest_candidate_search     the search a job suggests and the page where the person presses Search (no LinkedIn call here)
 *   candidate_outreach_facts     the facts to write a first message from (the model drafts; nothing is sent)
 * None of them calls LinkedIn, sends, starts a campaign or moves a candidate.
 */
import { z } from "zod";
import { recruitSuiteEnabled } from "../../recruit/flag.js";
import { EMPLOYMENT_TYPES, JOB_SENIORITIES, WORKPLACES, createJob, getCandidate, getJob, listJobs, startingCriteria } from "../../recruit/jobs.service.js";
import { buildCandidateSearch } from "../../recruit/search.js";
import { stageLabel } from "../../recruit/agency-stages.js";
import { asNotFound, clip, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";
import { crmCtx } from "./tools-crm.js";

const id = z.string().min(1).max(64);

async function svc<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

export const RECRUIT_TOOL_NAMES = ["list_recruit_jobs", "draft_recruit_job", "explain_candidate_fit", "suggest_candidate_search", "candidate_outreach_facts"] as const;
export const RECRUIT_TOOL_SET: ReadonlySet<string> = new Set(RECRUIT_TOOL_NAMES);
/** Agency mode's tools (tools-recruit-agency.ts): run only with the suite on, offered only in agency mode (applyAgencyFlag). */
export const AGENCY_TOOL_NAMES = ["list_recruit_clients", "draft_recruit_client", "submission_note_facts", "find_hiring_companies", "placements_summary"] as const;
const AGENCY_TOOL_SET: ReadonlySet<string> = new Set(AGENCY_TOOL_NAMES);

const nameOf = (def: any): string => String(def?.function?.name ?? def?.name ?? "");
/** The tool list for one request: without the Recruit suite on for the workspace, the recruit tools are dropped (the list is then exactly as before). */
export function applyRecruitFlag<T>(defs: T[], workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): T[] {
    if (recruitSuiteEnabled(workspaceId, env)) return defs;
    return defs.filter((d) => !RECRUIT_TOOL_SET.has(nameOf(d)));
}

const LIST_JOBS = z.object({ status: z.enum(["draft", "open", "paused", "closed"]).optional() }).strict();
export const listRecruitJobsTool: SuiteTool<z.infer<typeof LIST_JOBS>> = {
    name: "list_recruit_jobs", title: "Jobs", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the workspace's recruiting jobs (Plutomis Recruit) with the number of candidates at each pipeline stage.",
    schema: LIST_JOBS,
    async run(a, ctx) {
        const jobs = await listJobs(crmCtx(ctx), a);
        return {
            result: untrusted({
                ok: true,
                jobs: jobs.slice(0, 30).map((j) => ({
                    id: j.id, title: clip(j.title, 120), status: j.status, location: j.location_text, candidates: j.total,
                    stages: Object.fromEntries(Object.entries(j.counts).filter(([, n]) => n > 0).map(([k, n]) => [stageLabel(k), n])),
                    open_url: `/recruit/jobs/${j.id}`,
                })),
            }),
        };
    },
};

const DRAFT_JOB = z
    .object({
        title: z.string().trim().min(1).max(200),
        description: z.string().max(8000).optional(),
        must_haves: z.array(z.string().max(120)).max(15).optional(),
        nice_to_haves: z.array(z.string().max(120)).max(15).optional(),
        location_text: z.string().max(200).optional(),
        workplace: z.enum(WORKPLACES).optional(),
        employment_type: z.enum(EMPLOYMENT_TYPES).optional(),
        seniority: z.enum(JOB_SENIORITIES).optional(),
        min_years: z.number().int().min(0).max(50).optional(),
        max_years: z.number().int().min(0).max(50).optional(),
        salary_min: z.number().int().min(0).max(100_000_000).optional(),
        salary_max: z.number().int().min(0).max(100_000_000).optional(),
        salary_currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
    })
    .strict();
export const draftRecruitJobTool: SuiteTool<z.infer<typeof DRAFT_JOB>> = {
    name: "draft_recruit_job", title: "Job drafted", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Create draft job", pendingTitle: "Create this draft job?",
    description:
        "Create a recruiting job as a DRAFT from what the person described: title, description, must-haves (short, checkable: a skill, a tool, '5+ years of Go'), nice-to-haves, location, workplace, years, salary. The person confirms on a card first. Nothing is posted on LinkedIn and nobody is contacted.",
    schema: DRAFT_JOB,
    confirm: () => "Creating a job adds it and its own candidate list to the workspace.",
    async preflight(a) {
        return {
            summary: `Create the draft job "${clip(a.title, 100)}"`,
            details: [
                { label: "Must-haves", value: a.must_haves?.length ? a.must_haves.join(", ") : "None yet" },
                { label: "Location", value: [a.location_text, a.workplace?.replace("_", " ")].filter(Boolean).join(", ") || "Not set" },
                ...(a.min_years !== undefined ? [{ label: "Experience", value: `${a.min_years}${a.max_years !== undefined ? ` to ${a.max_years}` : "+"} years` }] : []),
            ],
            openUrl: "/recruit",
        };
    },
    async run(a, ctx) {
        const job = await svc(() => createJob(crmCtx(ctx), { ...a, status: "draft" }));
        return {
            result: { ok: true, job: { id: job.id, title: job.title, status: job.status }, next: "The person can add a LinkedIn account and location in the job's details, then search for candidates." },
            action: { summary: clip(job.title, 120), entity: null, openUrl: `/recruit/jobs/${job.id}`, undo: null, noActivity: true },
        };
    },
};

const CANDIDATE = z.object({ candidate_id: id }).strict();
export const explainCandidateFitTool: SuiteTool<z.infer<typeof CANDIDATE>> = {
    name: "explain_candidate_fit", title: "Candidate fit", tier: "T0", effect: "read", minRole: "viewer",
    description: "Explain how well one candidate fits their job: the must-haves met (with where the evidence is), the ones missing, red flags, a 0 to 100 score and one line. Facts only, from the rules check.",
    schema: CANDIDATE,
    async run(a, ctx) {
        const c = await svc(() => getCandidate(crmCtx(ctx), a.candidate_id));
        const job = await svc(() => getJob(crmCtx(ctx), c.job_id));
        return {
            result: untrusted({
                ok: true,
                candidate: { id: c.id, name: clip(c.name, 120), headline: clip(c.headline, 200), stage: stageLabel(c.stage) },
                job: { id: job.id, title: clip(job.title, 120), must_haves: job.must_haves },
                fit: c.fit ? { score: c.fit.score, tier: c.fit.tier, met: c.fit.met, missing: c.fit.missing, red_flags: c.fit.flags, years: c.fit.years, line: c.fit.line, ai_line: c.fit.ai_line } : null,
                open_url: `/recruit/jobs/${job.id}?candidate=${c.id}`,
            }),
        };
    },
};

const JOB = z.object({ job_id: id }).strict();
export const suggestCandidateSearchTool: SuiteTool<z.infer<typeof JOB>> = {
    name: "suggest_candidate_search", title: "Search suggested", tier: "T0", effect: "read", minRole: "viewer",
    description:
        "Suggest how to search LinkedIn for candidates for a job: the criteria the job implies and what the job's LinkedIn account can search with. It does NOT search: the person opens the job's Sourcing tab and presses Search.",
    schema: JOB,
    async run(a, ctx) {
        const job = await svc(() => getJob(crmCtx(ctx), a.job_id));
        const criteria = startingCriteria(job);
        const preview = buildCandidateSearch("classic", criteria);
        return {
            result: untrusted({
                ok: true,
                job: { id: job.id, title: clip(job.title, 120) },
                criteria,
                note: job.linkedin_account_id ? "The search type (Recruiter, Sales Navigator or classic) follows the job's LinkedIn account." : "This job has no LinkedIn account yet: add one in the job's details before searching.",
                classic_search_cannot_use: preview.unused,
                open_url: `/recruit/jobs/${job.id}?tab=source`,
            }),
        };
    },
};

export const candidateOutreachFactsTool: SuiteTool<z.infer<typeof CANDIDATE>> = {
    name: "candidate_outreach_facts", title: "Outreach facts", tier: "T0", effect: "read", minRole: "viewer",
    description:
        "The facts to draft a first message to a candidate from: the job (title, location, workplace, salary range), what in their profile matches the must-haves, and their current role. Write the draft yourself from these facts only; never claim anything that is not here. Nothing is sent: the person sends it through a campaign or the inbox.",
    schema: CANDIDATE,
    async run(a, ctx) {
        const c = await svc(() => getCandidate(crmCtx(ctx), a.candidate_id));
        const job = await svc(() => getJob(crmCtx(ctx), c.job_id));
        return {
            result: untrusted({
                ok: true,
                candidate: { first_name: clip(c.name.split(" ")[0], 60), current_title: clip(c.current_title, 120), current_company: clip(c.current_company, 120), open_to_work: c.open_to_work },
                matches: (c.fit?.met ?? []).slice(0, 5).map((m) => m.requirement),
                job: { title: clip(job.title, 120), location: job.location_text, workplace: job.workplace, salary: job.salary, employment_type: job.employment_type },
                rules: "Keep it under 300 characters for a connection note, under 600 for a message. Refer to the candidate by first name or as they; never guess pronouns. No dashes as punctuation.",
            }),
        };
    },
};

export const RECRUIT_TOOLS: SuiteTool<any>[] = [listRecruitJobsTool, draftRecruitJobTool, explainCandidateFitTool, suggestCandidateSearchTool, candidateOutreachFactsTool];

/** True when this call may run: a recruit tool only with the suite on for the workspace. */
export const recruitToolAllowed = (name: string, ctx: Pick<SuiteCtx, "workspaceId">) => (!RECRUIT_TOOL_SET.has(name) && !AGENCY_TOOL_SET.has(name)) || recruitSuiteEnabled(ctx.workspaceId);
