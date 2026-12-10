/**
 * Recruit v1: jobs and their candidate pipelines (migration 120). Workspace-scoped through the verified request (CrmContext); an id of another workspace
 * answers the same 404 as a missing one. Viewers read; members and up write.
 *
 * A job owns one lead sheet (source_type "recruit_job"). Saving candidates imports them into that sheet with the existing lead importer (same per-sheet
 * duplicate rule), so campaigns, the inbox, the reply bot and booking links work on candidates unchanged. recruit_candidates links each person to the job
 * and to their lead by id; nothing is added to `leads`. No query joins these tables with `leads` (collations may differ): two plain lookups instead.
 * Nothing here sends a message. LinkedIn is only called from the search, profile refresh, posting and applicant functions, each one a person's press,
 * and each call counted by the gateway.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { CrmError, assertMember, badRequest, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { insertLeadSheet } from "../lead-sheets.service.js";
import { importLeadsToCampaign } from "../import-leads-to-campaign.service.js";
import { usableLogger } from "../fundraising/save-list.service.js";
import { reachedSql } from "../funnel/stages.js";
import { LinkedInBudgetExhausted, LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { isNotSubscribed, recruitCallsLeft, recruitGateway } from "./gateway.js";
import { scoreFit, type FitJob, type FitResult } from "./fit.js";
import { mergeProfiles, profileKey, toCandidateProfile, type CandidateProfile } from "./profile.js";
import { buildCandidateSearch, criteriaFromJob, hasCriteria, normalizeCriteria, type SearchApi, type SearchCriteria } from "./search.js";
import { cleanTags, type RejectionReason, type Stage } from "./stages.js";
import { beforeSubmitted, checkMoveIn, effectiveStageIn, stagesFor, viewReason, viewStage, type AnyStage, type Mode } from "./agency-stages.js";
import { modeOf } from "./agency-mode.js";
import { ownedByOthers, ownersFor, touchClient, touchPeople, upsertPoolPeople } from "./pool-core.js";
import { fillFromLinkedIn, personOfCandidate } from "./contacts.service.js";

export const JOB_SHEET_SOURCE = "recruit_job";
export const JOB_STATUSES = ["draft", "open", "paused", "closed"] as const;
export const WORKPLACES = ["on_site", "hybrid", "remote"] as const;
export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "temporary", "internship"] as const;
export const JOB_SENIORITIES = ["entry", "associate", "mid_senior", "director", "executive"] as const;
export const SALARY_PERIODS = ["year", "month", "hour"] as const;
export const CANDIDATE_SOURCES = ["search_classic", "search_sales_navigator", "search_recruiter", "applicant", "manual", "talent_pool"] as const;
export type CandidateSource = (typeof CANDIDATE_SOURCES)[number];

const MAX_CANDIDATES_PER_JOB = 5000;
const MAX_ADD = 100;
const MAX_JOBS = 500;
const APPLICANT_PAGES = 4;

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const parse = <T>(raw: unknown, fallback: T): T => {
    if (raw === null || raw === undefined || raw === "") return fallback;
    try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        return (v ?? fallback) as T;
    } catch {
        return fallback;
    }
};
const marks = (xs: unknown[]) => xs.map(() => "?").join(",");

// ---- accounts ------------------------------------------------------------------------------------------------------------------------------------

export interface AccountOption {
    id: string;
    name: string;
    type: "classic" | "sales_navigator" | "recruiter";
    status: string | null;
    picture_url: string | null;
    searches: SearchApi[];
    default_search: SearchApi;
    inmail_balance: number | null;
    calls_left: number | null;
}

/** What a LinkedIn account can do here, from the seat type stored when it was connected (linkedin_accounts.linkedin_account_type). */
export function searchesFor(type: string | null | undefined): { type: AccountOption["type"]; searches: SearchApi[]; default_search: SearchApi } {
    const t = String(type ?? "").toLowerCase();
    if (t === "recruiter") return { type: "recruiter", searches: ["recruiter", "classic"], default_search: "recruiter" };
    if (t === "sales_navigator") return { type: "sales_navigator", searches: ["sales_navigator", "classic"], default_search: "sales_navigator" };
    return { type: "classic", searches: ["classic"], default_search: "classic" };
}

export async function listAccounts(ctx: CrmContext, opts: { withBudget?: boolean } = {}): Promise<AccountOption[]> {
    const rows = await query<any>(
        "SELECT id, account_id, account_name, first_name, last_name, linkedin_account_type, status, profile_picture_url, inmail_balance FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?) ORDER BY created_at ASC LIMIT 50",
        [ctx.workspaceId],
    );
    const out: AccountOption[] = [];
    for (const r of rows) {
        const s = searchesFor(r.linkedin_account_type);
        out.push({
            id: String(r.id),
            name: String(r.account_name || [r.first_name, r.last_name].filter(Boolean).join(" ") || "LinkedIn account"),
            ...s,
            status: r.status ?? null,
            picture_url: r.profile_picture_url ?? null,
            inmail_balance: r.inmail_balance === null || r.inmail_balance === undefined ? null : Number(r.inmail_balance),
            calls_left: opts.withBudget && r.account_id ? await recruitCallsLeft(String(r.account_id)) : null,
        });
    }
    return out;
}

async function accountOf(ctx: CrmContext, id: string | null | undefined): Promise<any> {
    if (!id) throw new CrmError(409, "no_account", "Choose the LinkedIn account this job uses first (job details)");
    const acc = await queryOne<any>("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1", [id, ctx.workspaceId]);
    if (!acc || !acc.account_id) throw notFound("LinkedIn account");
    return acc;
}

/** Turns a LinkedIn failure into a message a person can act on. Anything unexpected is logged and reported plainly. */
function linkedinError(err: unknown, log?: any): CrmError {
    if (err instanceof CrmError) return err;
    if (err instanceof LinkedInBudgetExhausted) return new CrmError(429, "linkedin_budget", "This LinkedIn account has used today's Recruit budget. It resets at 00:00 UTC, or use another account.");
    if (err instanceof LinkedInRateLimited) return new CrmError(429, "linkedin_rate_limited", "LinkedIn asked us to slow down for this account. Try again later.");
    if (isNotSubscribed(err)) return new CrmError(403, "needs_subscription", "This LinkedIn account does not have the seat this needs (Recruiter or Sales Navigator). Pick another search type or account.");
    usableLogger(log).warn({ err: String((err as any)?.message ?? err).slice(0, 300) }, "[RECRUIT] LinkedIn call failed");
    return new CrmError(503, "linkedin_error", "LinkedIn did not accept the request. Try again, or change what you asked for.");
}

// ---- jobs ----------------------------------------------------------------------------------------------------------------------------------------

export interface JobInput {
    title?: string;
    status?: (typeof JOB_STATUSES)[number];
    location_text?: string | null;
    locations?: Array<{ id: string; title?: string | null }>;
    workplace?: (typeof WORKPLACES)[number] | null;
    employment_type?: (typeof EMPLOYMENT_TYPES)[number] | null;
    seniority?: (typeof JOB_SENIORITIES)[number] | null;
    min_years?: number | null;
    max_years?: number | null;
    description?: string | null;
    must_haves?: string[];
    nice_to_haves?: string[];
    salary_min?: number | null;
    salary_max?: number | null;
    salary_currency?: string | null;
    salary_period?: (typeof SALARY_PERIODS)[number] | null;
    hiring_manager_id?: string | null;
    hiring_manager_name?: string | null;
    linkedin_account_id?: string | null;
    meeting_type_id?: string | null;
    /** agency mode only: the client the job is for */
    client_id?: string | null;
}

/** Requirements: trimmed, at most 120 characters each and 15 in all, case-insensitive duplicates removed. */
export const reqList = (xs: unknown, max = 15): string[] =>
    (Array.isArray(xs) ? xs : [])
        .map((s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 120))
        .filter(Boolean)
        .filter((s, i, a) => a.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i)
        .slice(0, max);

export interface JobView {
    id: string;
    title: string;
    status: string;
    location_text: string | null;
    locations: Array<{ id: string; title: string | null }>;
    workplace: string | null;
    employment_type: string | null;
    seniority: string | null;
    min_years: number | null;
    max_years: number | null;
    description: string | null;
    must_haves: string[];
    nice_to_haves: string[];
    salary: { min: number | null; max: number | null; currency: string | null; period: string | null } | null;
    hiring_manager: { id: string | null; name: string | null } | null;
    linkedin_account_id: string | null;
    lead_sheet_id: string | null;
    meeting_type_id: string | null;
    search: SearchCriteria | null;
    linkedin: { job_id: string | null; project_id: string | null; status: string | null; publish_options: unknown; applicants_synced_at: string | null };
    counts: Record<Stage, number>;
    total: number;
    created_at: string | null;
    updated_at: string | null;
    /** agency mode only (absent in-house): the client the job is for */
    client?: { id: string; name: string } | null;
}

/** Counts per stage of the workspace's mode (in-house: the eight stages of #233, exactly). */
const emptyCounts = (mode: Mode = "in_house"): Record<Stage, number> => Object.fromEntries(stagesFor(mode).map((s) => [s, 0])) as Record<Stage, number>;

function jobView(r: any, counts: Record<Stage, number> = emptyCounts()): JobView {
    const salary = r.salary_min !== null || r.salary_max !== null ? { min: r.salary_min === null ? null : Number(r.salary_min), max: r.salary_max === null ? null : Number(r.salary_max), currency: r.salary_currency ?? null, period: r.salary_period ?? null } : null;
    return {
        id: String(r.id),
        title: String(r.title),
        status: String(r.status),
        location_text: r.location_text ?? null,
        locations: parse(r.locations_json, []),
        workplace: r.workplace ?? null,
        employment_type: r.employment_type ?? null,
        seniority: r.seniority ?? null,
        min_years: r.min_years === null || r.min_years === undefined ? null : Number(r.min_years),
        max_years: r.max_years === null || r.max_years === undefined ? null : Number(r.max_years),
        description: r.description ?? null,
        must_haves: parse(r.must_haves_json, []),
        nice_to_haves: parse(r.nice_to_haves_json, []),
        salary,
        hiring_manager: r.hiring_manager_id || r.hiring_manager_name ? { id: r.hiring_manager_id ?? null, name: r.hiring_manager_name ?? null } : null,
        linkedin_account_id: r.linkedin_account_id ?? null,
        lead_sheet_id: r.lead_sheet_id ?? null,
        meeting_type_id: r.meeting_type_id ?? null,
        search: parse(r.search_json, null),
        linkedin: { job_id: r.li_job_id ?? null, project_id: r.li_project_id ?? null, status: r.li_status ?? null, publish_options: parse(r.li_publish_json, null), applicants_synced_at: iso(r.li_applicants_synced_at) },
        counts,
        total: Object.values(counts).reduce((n, v) => n + v, 0),
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
    };
}

export const fitJobOf = (j: JobView): FitJob => ({ title: j.title, must_haves: j.must_haves, nice_to_haves: j.nice_to_haves, min_years: j.min_years, max_years: j.max_years, location_text: j.location_text, workplace: j.workplace });

async function loadJobRow(ctx: CrmContext, id: string): Promise<any> {
    const row = await queryOne<any>("SELECT * FROM recruit_jobs WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    if (!row) throw notFound("Job");
    return row;
}

/** Checks every id a job refers to belongs to the workspace (account, meeting type, hiring manager). Foreign and missing ids give the same 404. */
async function checkRefs(ctx: CrmContext, input: JobInput) {
    if (input.linkedin_account_id) {
        const acc = await queryOne<any>("SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1", [input.linkedin_account_id, ctx.workspaceId]);
        if (!acc) throw notFound("LinkedIn account");
    }
    if (input.meeting_type_id) {
        const mt = await queryOne<any>("SELECT id FROM meeting_types WHERE id = ? AND workspace_id = ? LIMIT 1", [input.meeting_type_id, ctx.workspaceId]);
        if (!mt) throw notFound("Meeting type");
    }
    if (input.hiring_manager_id) await assertMember(ctx.workspaceId, input.hiring_manager_id);
    if (input.client_id !== undefined) {
        // a client exists only in agency mode; in-house the field is refused, so an in-house job is exactly as before
        if ((await modeOf(ctx)) !== "agency") throw badRequest("Clients are part of agency mode. Turn it on in Recruit settings first.");
        if (input.client_id) {
            const c = await queryOne<any>("SELECT id FROM recruit_clients WHERE id = ? AND workspace_id = ? LIMIT 1", [input.client_id, ctx.workspaceId]);
            if (!c) throw notFound("Client");
        }
    }
}

function columnsOf(input: JobInput): Record<string, any> {
    const out: Record<string, any> = {};
    const set = (k: string, v: unknown) => { if (v !== undefined) out[k] = v; };
    set("title", input.title === undefined ? undefined : String(input.title).replace(/\s+/g, " ").trim().slice(0, 200));
    set("status", input.status);
    set("location_text", input.location_text === undefined ? undefined : input.location_text ? String(input.location_text).trim().slice(0, 200) || null : null);
    set("locations_json", input.locations === undefined ? undefined : JSON.stringify(normalizeCriteria({ locations: input.locations }).locations));
    set("workplace", input.workplace);
    set("employment_type", input.employment_type);
    set("seniority", input.seniority);
    set("min_years", input.min_years);
    set("max_years", input.max_years);
    set("description", input.description === undefined ? undefined : input.description ? String(input.description).slice(0, 20000) : null);
    set("must_haves_json", input.must_haves === undefined ? undefined : JSON.stringify(reqList(input.must_haves)));
    set("nice_to_haves_json", input.nice_to_haves === undefined ? undefined : JSON.stringify(reqList(input.nice_to_haves)));
    set("salary_min", input.salary_min);
    set("salary_max", input.salary_max);
    set("salary_currency", input.salary_currency === undefined ? undefined : input.salary_currency ? String(input.salary_currency).toUpperCase().slice(0, 3) : null);
    set("salary_period", input.salary_period);
    set("hiring_manager_id", input.hiring_manager_id);
    set("hiring_manager_name", input.hiring_manager_name === undefined ? undefined : input.hiring_manager_name ? String(input.hiring_manager_name).trim().slice(0, 120) || null : null);
    set("linkedin_account_id", input.linkedin_account_id);
    set("meeting_type_id", input.meeting_type_id);
    set("client_id", input.client_id);
    if (out.min_years !== undefined && out.max_years !== undefined && out.min_years !== null && out.max_years !== null && Number(out.min_years) > Number(out.max_years)) throw badRequest("Minimum years is more than maximum years");
    if (out.salary_min !== undefined && out.salary_max !== undefined && out.salary_min !== null && out.salary_max !== null && Number(out.salary_min) > Number(out.salary_max)) throw badRequest("The lowest salary is more than the highest");
    return out;
}

export async function createJob(ctx: CrmContext, input: JobInput): Promise<JobView> {
    requireWrite(ctx);
    const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
    if (!title) throw badRequest("Give the job a title");
    const count = await queryOne<any>("SELECT COUNT(*) AS n FROM recruit_jobs WHERE workspace_id = ?", [ctx.workspaceId]);
    if (Number(count?.n ?? 0) >= MAX_JOBS) throw badRequest(`A workspace can have ${MAX_JOBS} jobs. Delete closed jobs to add more.`);
    await checkRefs(ctx, input);
    const cols = columnsOf({ status: "draft", ...input, title });
    const id = randomUUID();
    // the job's own list: candidates become its leads, so campaigns can run on it
    const sheet = await insertLeadSheet(ctx.workspaceId, { name: `Recruit: ${title}`.slice(0, 255), source_type: JOB_SHEET_SOURCE, linkedin_account_id: input.linkedin_account_id || undefined });
    const keys = ["id", "workspace_id", "lead_sheet_id", "created_by", ...Object.keys(cols)];
    await execute(`INSERT INTO recruit_jobs (${keys.join(", ")}) VALUES (${marks(keys)})`, [id, ctx.workspaceId, sheet.id, ctx.userId, ...Object.values(cols)]);
    if (cols.client_id) await touchClient(ctx, cols.client_id);
    return getJob(ctx, id);
}

export async function updateJob(ctx: CrmContext, id: string, input: JobInput): Promise<JobView> {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, id);
    await checkRefs(ctx, input);
    const cols = columnsOf(input);
    if (cols.title === "") throw badRequest("Give the job a title");
    const minY = cols.min_years !== undefined ? cols.min_years : row.min_years;
    const maxY = cols.max_years !== undefined ? cols.max_years : row.max_years;
    if (minY !== null && maxY !== null && Number(minY) > Number(maxY)) throw badRequest("Minimum years is more than maximum years");
    if (cols.client_id) await touchClient(ctx, cols.client_id);
    if (Object.keys(cols).length) {
        await execute(`UPDATE recruit_jobs SET ${Object.keys(cols).map((k) => `${k} = ?`).join(", ")} WHERE id = ? AND workspace_id = ?`, [...Object.values(cols), id, ctx.workspaceId]);
    }
    // the job's list follows the job's account and title, so a campaign started from it picks the right sender
    if (row.lead_sheet_id && (cols.linkedin_account_id !== undefined || cols.title !== undefined)) {
        const sets: string[] = [];
        const vals: any[] = [];
        if (cols.linkedin_account_id !== undefined) { sets.push("linkedin_account_id = ?"); vals.push(cols.linkedin_account_id); }
        if (cols.title !== undefined) { sets.push("name = ?"); vals.push(`Recruit: ${cols.title}`.slice(0, 255)); }
        await execute(`UPDATE lead_sheets SET ${sets.join(", ")}, updated_at = NOW() WHERE id = ? AND workspace_id = ?`, [...vals, row.lead_sheet_id, ctx.workspaceId]);
    }
    if (cols.must_haves_json !== undefined || cols.nice_to_haves_json !== undefined || cols.title !== undefined || cols.min_years !== undefined || cols.max_years !== undefined || cols.location_text !== undefined || cols.workplace !== undefined) {
        await rescoreJob(ctx, id);
    }
    return getJob(ctx, id);
}

/** Deletes the job, its pipeline, history and notes. The job's list and its leads stay (campaigns may still run on them); the answer says so. */
export async function deleteJob(ctx: CrmContext, id: string): Promise<{ deleted: true; lead_sheet_id: string | null }> {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, id);
    const ids = (await query<any>("SELECT id FROM recruit_candidates WHERE job_id = ? AND workspace_id = ?", [id, ctx.workspaceId])).map((r: any) => String(r.id));
    for (const part of chunk(ids, 500)) await execute(`DELETE FROM recruit_notes WHERE workspace_id = ? AND candidate_id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
    await dropAgencyDataOfJob(ctx, id);
    await execute("DELETE FROM recruit_stage_log WHERE workspace_id = ? AND job_id = ?", [ctx.workspaceId, id]);
    await execute("DELETE FROM recruit_candidates WHERE workspace_id = ? AND job_id = ?", [ctx.workspaceId, id]);
    await execute("DELETE FROM recruit_jobs WHERE id = ? AND workspace_id = ?", [id, ctx.workspaceId]);
    return { deleted: true, lead_sheet_id: row.lead_sheet_id ?? null };
}

/** Counts per stage for many jobs at once (effective stages: outreach moves Sourced to Contacted and Replied). */
async function stageCounts(ctx: CrmContext, jobIds: string[], mode: Mode = "in_house"): Promise<Map<string, Record<Stage, number>>> {
    const out = new Map<string, Record<Stage, number>>(jobIds.map((j) => [j, emptyCounts(mode)]));
    if (!jobIds.length) return out;
    const rows = await query<any>(`SELECT job_id, lead_id, stage FROM recruit_candidates WHERE workspace_id = ? AND job_id IN (${marks(jobIds)}) LIMIT 50000`, [ctx.workspaceId, ...jobIds]);
    const flags = await leadFlags(ctx, rows.map((r: any) => r.lead_id).filter(Boolean));
    for (const r of rows) {
        const { stage } = effectiveStageIn(r.stage, r.lead_id ? flags.get(String(r.lead_id)) : null, mode);
        const c = out.get(String(r.job_id)) as Record<string, number> | undefined;
        if (c) c[stage]++;
    }
    return out;
}

export async function listJobs(ctx: CrmContext, f: { status?: string; client_id?: string } = {}): Promise<JobView[]> {
    const mode = await modeOf(ctx);
    const w = ["workspace_id = ?"];
    const p: any[] = [ctx.workspaceId];
    if (f.status) { w.push("status = ?"); p.push(f.status); }
    // the client filter is part of agency mode; in-house it is ignored
    if (f.client_id && mode === "agency") { w.push("client_id = ?"); p.push(f.client_id); }
    const rows = await query<any>(`SELECT * FROM recruit_jobs WHERE ${w.join(" AND ")} ORDER BY FIELD(status, 'open', 'draft', 'paused', 'closed'), updated_at DESC LIMIT ${MAX_JOBS}`, p);
    const counts = await stageCounts(ctx, rows.map((r: any) => String(r.id)), mode);
    const views = rows.map((r: any) => jobView(r, counts.get(String(r.id))));
    return mode === "agency" ? withClients(ctx, rows, views) : views;
}

export async function getJob(ctx: CrmContext, id: string): Promise<JobView> {
    const mode = await modeOf(ctx);
    const row = await loadJobRow(ctx, id);
    const counts = await stageCounts(ctx, [id], mode);
    const view = jobView(row, counts.get(id));
    return mode === "agency" ? (await withClients(ctx, [row], [view]))[0] : view;
}

/** Agency mode: each job carries its client ({ id, name } or null). One plain lookup for all of them. */
async function withClients(ctx: CrmContext, rows: any[], views: JobView[]): Promise<JobView[]> {
    const ids = [...new Set(rows.map((r) => r.client_id).filter(Boolean).map(String))];
    const names = new Map<string, string>();
    if (ids.length) for (const c of await query<any>(`SELECT id, name FROM recruit_clients WHERE workspace_id = ? AND id IN (${marks(ids)})`, [ctx.workspaceId, ...ids])) names.set(String(c.id), String(c.name));
    return views.map((v, i) => {
        const cid = rows[i]?.client_id ? String(rows[i].client_id) : null;
        return { ...v, client: cid && names.has(cid) ? { id: cid, name: names.get(cid)! } : null };
    });
}

/** Shortlists, their items and share links of a job (or of some of its candidates) go with them. Placements stay: they are the agency's revenue history. */
async function dropAgencyDataOfJob(ctx: CrmContext, jobId: string, candidateIds?: string[]): Promise<void> {
    try {
        if (candidateIds) {
            for (const part of chunk(candidateIds, 200)) await execute(`DELETE FROM recruit_shortlist_items WHERE workspace_id = ? AND candidate_id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
            return;
        }
        const lists = (await query<any>("SELECT id FROM recruit_shortlists WHERE workspace_id = ? AND job_id = ?", [ctx.workspaceId, jobId])).map((r: any) => String(r.id));
        for (const part of chunk(lists, 200)) {
            await execute(`DELETE FROM recruit_share_links WHERE workspace_id = ? AND shortlist_id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
            await execute(`DELETE FROM recruit_shortlist_items WHERE workspace_id = ? AND shortlist_id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
            await execute(`DELETE FROM recruit_shortlists WHERE workspace_id = ? AND id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
        }
    } catch (err: any) {
        // code deployed before migration 121: there is nothing to delete
        if (err?.code !== "ER_NO_SUCH_TABLE" && err?.errno !== 1146) throw err;
    }
}

// ---- candidates ----------------------------------------------------------------------------------------------------------------------------------

/** Contacted / replied of each lead, read with the outreach funnel's own definitions. */
async function leadFlags(ctx: CrmContext, leadIds: string[]): Promise<Map<string, { contacted: boolean; replied: boolean; status: string | null }>> {
    const out = new Map<string, { contacted: boolean; replied: boolean; status: string | null }>();
    const ids = [...new Set(leadIds.map(String))];
    for (const part of chunk(ids, 500)) {
        const rows = await query<any>(
            `SELECT l.id, l.status, (${reachedSql("first_message", "l")}) AS f_contacted, (${reachedSql("replied", "l")}) AS f_replied FROM leads l WHERE l.workspace_id = ? AND l.id IN (${marks(part)})`,
            [ctx.workspaceId, ...part],
        );
        for (const r of rows) out.set(String(r.id), { contacted: !!Number(r.f_contacted), replied: !!Number(r.f_replied), status: r.status ?? null });
    }
    return out;
}

export interface CandidateView {
    id: string;
    job_id: string;
    lead_id: string | null;
    profile_id: string | null;
    name: string;
    headline: string | null;
    location: string | null;
    current_title: string | null;
    current_company: string | null;
    profile_url: string | null;
    picture_url: string | null;
    source: string;
    open_to_work: boolean;
    stage: Stage;
    stage_auto: boolean;
    stored_stage: Stage;
    rejection_reason: RejectionReason | null;
    tags: string[];
    fit: (FitResult & { ai_line: string | null; ai_at: string | null }) | null;
    lead_status: string | null;
    stage_at: string | null;
    created_at: string | null;
}

function candidateView(r: any, flags?: { contacted: boolean; replied: boolean; status: string | null } | null, mode: Mode = "in_house"): CandidateView {
    const eff = effectiveStageIn(r.stage, flags ?? null, mode) as { stage: Stage; auto: boolean };
    const fit = parse<FitResult | null>(r.fit_json, null);
    return {
        id: String(r.id),
        job_id: String(r.job_id),
        lead_id: r.lead_id ?? null,
        profile_id: r.profile_id ?? null,
        name: String(r.name),
        headline: r.headline ?? null,
        location: r.location ?? null,
        current_title: r.current_title ?? null,
        current_company: r.current_company ?? null,
        profile_url: r.profile_url ?? null,
        picture_url: r.picture_url ?? null,
        source: String(r.source),
        open_to_work: !!Number(r.open_to_work),
        stage: eff.stage,
        stage_auto: eff.auto,
        stored_stage: viewStage(r.stage, mode) as Stage,
        rejection_reason: viewReason(r.rejection_reason, eff.stage) as RejectionReason | null,
        tags: parse(r.tags_json, []),
        fit: fit ? { ...fit, ai_line: r.fit_ai_line ?? null, ai_at: iso(r.fit_ai_at) } : null,
        lead_status: flags?.status ?? null,
        stage_at: iso(r.stage_at),
        created_at: iso(r.created_at),
    };
}

export interface CandidateFilters { stage?: AnyStage; q?: string; tier?: string; tag?: string; limit?: number; offset?: number; sort?: "fit" | "newest" | "name" }

/** One job's pipeline: filtered on the effective stage, sorted, paged (at most 200 a page), with the counts of every stage. */
export async function listCandidates(ctx: CrmContext, jobId: string, f: CandidateFilters = {}) {
    const mode = await modeOf(ctx);
    await loadJobRow(ctx, jobId);
    const rows = await query<any>(`SELECT * FROM recruit_candidates WHERE workspace_id = ? AND job_id = ? LIMIT ${MAX_CANDIDATES_PER_JOB}`, [ctx.workspaceId, jobId]);
    const flags = await leadFlags(ctx, rows.map((r: any) => r.lead_id).filter(Boolean));
    let all = rows.map((r: any) => candidateView(r, r.lead_id ? flags.get(String(r.lead_id)) : null, mode));
    const counts = emptyCounts(mode);
    for (const c of all) counts[c.stage]++;
    if (f.stage) all = all.filter((c) => c.stage === f.stage);
    if (f.tier) all = all.filter((c) => c.fit?.tier === f.tier);
    if (f.tag) all = all.filter((c) => c.tags.some((t) => t.toLowerCase() === f.tag!.toLowerCase()));
    if (f.q) {
        const q = f.q.toLowerCase();
        all = all.filter((c) => [c.name, c.headline, c.current_company, c.location, ...c.tags].some((v) => v && v.toLowerCase().includes(q)));
    }
    const sort = f.sort ?? "fit";
    all.sort((a, b) =>
        sort === "name" ? a.name.localeCompare(b.name) : sort === "newest" ? String(b.created_at).localeCompare(String(a.created_at)) || a.id.localeCompare(b.id) : (b.fit?.score ?? -1) - (a.fit?.score ?? -1) || a.name.localeCompare(b.name),
    );
    const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
    const offset = Math.max(f.offset ?? 0, 0);
    return { items: all.slice(offset, offset + limit), total: all.length, counts, next_offset: offset + limit < all.length ? offset + limit : null };
}

async function loadCandidateRow(ctx: CrmContext, id: string): Promise<any> {
    const row = await queryOne<any>("SELECT * FROM recruit_candidates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    if (!row) throw notFound("Candidate");
    return row;
}

export async function getCandidate(ctx: CrmContext, id: string) {
    const mode = await modeOf(ctx);
    const row = await loadCandidateRow(ctx, id);
    const flags = row.lead_id ? (await leadFlags(ctx, [row.lead_id])).get(String(row.lead_id)) : null;
    const history = await query<any>("SELECT from_stage, to_stage, rejection_reason, actor_id, created_at FROM recruit_stage_log WHERE workspace_id = ? AND candidate_id = ? ORDER BY created_at DESC, id DESC LIMIT 100", [ctx.workspaceId, id]);
    const notes = await listNotes(ctx, id);
    const profile = parse<CandidateProfile | null>(row.profile_json, null);
    const others = await query<any>("SELECT c.job_id, j.title FROM recruit_candidates c JOIN recruit_jobs j ON j.id = c.job_id AND j.workspace_id = c.workspace_id WHERE c.workspace_id = ? AND c.profile_key = ? AND c.job_id <> ? LIMIT 20", [ctx.workspaceId, row.profile_key, row.job_id]);
    return {
        ...candidateView(row, flags, mode),
        profile: profile ? { summary: profile.summary, skills: profile.skills, positions: profile.positions, education: profile.education } : null,
        history: history.map((h: any) => ({ from: h.from_stage ? viewStage(h.from_stage, mode) : null, to: viewStage(h.to_stage, mode), rejection_reason: h.rejection_reason ?? null, actor_id: h.actor_id ?? null, at: iso(h.created_at) })),
        notes,
        other_jobs: others.map((o: any) => ({ job_id: String(o.job_id), title: String(o.title) })),
    };
}

async function logStage(ctx: CrmContext, row: any, to: AnyStage, reason: string | null, from: string | null) {
    await execute("INSERT INTO recruit_stage_log (id, workspace_id, job_id, candidate_id, from_stage, to_stage, rejection_reason, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [randomUUID(), ctx.workspaceId, row.job_id, row.id, from, to, reason, ctx.userId]);
}

export interface CandidatePatch { stage?: AnyStage; rejection_reason?: string | null; tags?: string[] }

const isRejection = (s: unknown) => s === "rejected" || s === "client_rejected";

/**
 * Moves a candidate (logged), sets the rejection reason (only on Rejected, or Client rejected in agency mode; any other move clears it) and replaces the
 * tags. The stage must be one of the workspace's mode (in-house: exactly the stages of #233).
 */
export async function patchCandidate(ctx: CrmContext, id: string, patch: CandidatePatch, opts: { mode?: Mode } = {}) {
    requireWrite(ctx);
    const mode = opts.mode ?? (await modeOf(ctx));
    const row = await loadCandidateRow(ctx, id);
    const sets: string[] = [];
    const vals: any[] = [];
    if (patch.stage !== undefined) {
        const bad = checkMoveIn(mode, patch.stage, null);
        if (bad) throw badRequest(bad);
        const stored = viewStage(row.stage, mode);
        const kept = stored === patch.stage ? viewReason(row.rejection_reason, stored) : null;
        const reason = isRejection(patch.stage) ? (patch.rejection_reason ?? kept ?? null) : null;
        const badReason = checkMoveIn(mode, patch.stage, reason);
        if (badReason) throw badRequest(badReason);
        const flags = row.lead_id ? (await leadFlags(ctx, [row.lead_id])).get(String(row.lead_id)) : null;
        const shown = effectiveStageIn(row.stage, flags, mode).stage;
        if (patch.stage !== stored || reason !== kept) {
            sets.push("stage = ?", "rejection_reason = ?", "stage_at = NOW(3)");
            vals.push(patch.stage, reason);
            await logStage(ctx, row, patch.stage, reason, shown);
        }
    } else if (patch.rejection_reason !== undefined) {
        const stored = viewStage(row.stage, mode);
        if (!isRejection(stored)) throw badRequest("A rejection reason only applies to a rejected candidate");
        const badReason = checkMoveIn(mode, stored, patch.rejection_reason);
        if (badReason) throw badRequest(badReason);
        sets.push("rejection_reason = ?");
        vals.push(patch.rejection_reason);
    }
    if (patch.tags !== undefined) {
        sets.push("tags_json = ?");
        vals.push(JSON.stringify(cleanTags(patch.tags)));
    }
    if (sets.length) await execute(`UPDATE recruit_candidates SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...vals, id, ctx.workspaceId]);
    if (sets.length && mode === "agency") await touchPeople(ctx, [String(row.profile_key)]);
    return getCandidate(ctx, id);
}

/**
 * Agency mode: candidates of a shortlist that was just shared move to Submitted to client (logged), unless they are already further along or out.
 * Returns how many moved.
 */
export async function markSubmitted(ctx: CrmContext, candidateIds: string[]): Promise<number> {
    const ids = [...new Set(candidateIds)];
    if (!ids.length) return 0;
    const rows = await query<any>(`SELECT * FROM recruit_candidates WHERE workspace_id = ? AND id IN (${marks(ids)})`, [ctx.workspaceId, ...ids]);
    const flags = await leadFlags(ctx, rows.map((r: any) => r.lead_id).filter(Boolean));
    let moved = 0;
    for (const r of rows) {
        const shown = effectiveStageIn(r.stage, r.lead_id ? flags.get(String(r.lead_id)) : null, "agency").stage;
        if (!beforeSubmitted(shown)) continue;
        await execute("UPDATE recruit_candidates SET stage = 'submitted', rejection_reason = NULL, stage_at = NOW(3) WHERE id = ? AND workspace_id = ?", [r.id, ctx.workspaceId]);
        await logStage(ctx, r, "submitted", null, shown);
        moved++;
    }
    return moved;
}

export interface BulkInput { ids: string[]; stage?: AnyStage; rejection_reason?: string | null; add_tags?: string[]; remove_tags?: string[]; remove?: boolean }

/** The same change to up to 200 candidates of one job. Ids of other jobs or workspaces are ignored and counted as not found. */
export async function bulkCandidates(ctx: CrmContext, jobId: string, input: BulkInput) {
    requireWrite(ctx);
    await loadJobRow(ctx, jobId);
    const ids = [...new Set((input.ids ?? []).map(String))].slice(0, 200);
    if (!ids.length) throw badRequest("Choose at least one candidate");
    const rows = await query<any>(`SELECT * FROM recruit_candidates WHERE workspace_id = ? AND job_id = ? AND id IN (${marks(ids)})`, [ctx.workspaceId, jobId, ...ids]);
    if (input.remove) {
        await dropAgencyDataOfJob(ctx, jobId, rows.map((r: any) => String(r.id)));
        for (const part of chunk(rows.map((r: any) => String(r.id)), 200)) {
            await execute(`DELETE FROM recruit_notes WHERE workspace_id = ? AND candidate_id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
            await execute(`DELETE FROM recruit_stage_log WHERE workspace_id = ? AND candidate_id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
            await execute(`DELETE FROM recruit_candidates WHERE workspace_id = ? AND id IN (${marks(part)})`, [ctx.workspaceId, ...part]);
        }
        return { changed: rows.length, not_found: ids.length - rows.length };
    }
    const mode = await modeOf(ctx);
    if (input.stage !== undefined) {
        const bad = checkMoveIn(mode, input.stage, input.rejection_reason ?? null);
        if (bad) throw badRequest(bad);
    }
    let changed = 0;
    for (const r of rows) {
        const patch: CandidatePatch = {};
        if (input.stage !== undefined) { patch.stage = input.stage; patch.rejection_reason = input.rejection_reason ?? null; }
        if (input.add_tags?.length || input.remove_tags?.length) {
            const current: string[] = parse(r.tags_json, []);
            const drop = new Set((input.remove_tags ?? []).map((t) => t.toLowerCase()));
            patch.tags = cleanTags([...current.filter((t) => !drop.has(t.toLowerCase())), ...(input.add_tags ?? [])]);
        }
        await patchCandidate(ctx, String(r.id), patch, { mode });
        changed++;
    }
    return { changed, not_found: ids.length - rows.length };
}

export async function listNotes(ctx: CrmContext, candidateId: string) {
    const rows = await query<any>("SELECT id, author_id, body, created_at FROM recruit_notes WHERE workspace_id = ? AND candidate_id = ? ORDER BY created_at DESC, id DESC LIMIT 200", [ctx.workspaceId, candidateId]);
    return rows.map((n: any) => ({ id: String(n.id), author_id: n.author_id ?? null, body: String(n.body), at: iso(n.created_at) }));
}

export async function addNote(ctx: CrmContext, candidateId: string, body: string) {
    requireWrite(ctx);
    const cand = await loadCandidateRow(ctx, candidateId);
    const text = String(body ?? "").trim().slice(0, 5000);
    if (!text) throw badRequest("Write the note first");
    const id = randomUUID();
    await execute("INSERT INTO recruit_notes (id, workspace_id, candidate_id, author_id, body) VALUES (?, ?, ?, ?, ?)", [id, ctx.workspaceId, candidateId, ctx.userId, text]);
    if ((await modeOf(ctx)) === "agency") await touchPeople(ctx, [String(cand.profile_key)]);
    return { id, author_id: ctx.userId, body: text, at: new Date().toISOString() };
}

export async function deleteNote(ctx: CrmContext, candidateId: string, noteId: string) {
    requireWrite(ctx);
    const res: any = await execute("DELETE FROM recruit_notes WHERE id = ? AND candidate_id = ? AND workspace_id = ?", [noteId, candidateId, ctx.workspaceId]);
    if (!res?.affectedRows) throw notFound("Note");
    return { deleted: true };
}

// ---- adding people -------------------------------------------------------------------------------------------------------------------------------

async function ensureJobSheet(ctx: CrmContext, row: any): Promise<string> {
    if (row.lead_sheet_id) {
        const sheet = await queryOne<any>("SELECT id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1", [row.lead_sheet_id, ctx.workspaceId]);
        if (sheet) return String(sheet.id);
    }
    // the list was deleted from Lists: the job gets a new one
    const sheet = await insertLeadSheet(ctx.workspaceId, { name: `Recruit: ${row.title}`.slice(0, 255), source_type: JOB_SHEET_SOURCE, linkedin_account_id: row.linkedin_account_id || undefined });
    await execute("UPDATE recruit_jobs SET lead_sheet_id = ? WHERE id = ? AND workspace_id = ?", [sheet.id, row.id, ctx.workspaceId]);
    return String(sheet.id);
}

const toLeadProfile = (p: CandidateProfile) => ({
    id: p.profile_id,
    name: p.name,
    profile_url: p.profile_url,
    profile_picture_url: p.picture_url,
    headline: p.headline || null,
    location: p.location || null,
    current_company: p.current_company || null,
    skills: p.skills.length ? p.skills : undefined,
});

/**
 * Saves people to a job's pipeline. A person already in the job is skipped (the unique key makes two presses at once safe); everyone else becomes a lead of
 * the job's list (the existing importer, so the list's duplicate rule holds) and a candidate at Sourced, with the rules-based fit worked out at once.
 */
export async function addCandidates(ctx: CrmContext, jobId: string, items: unknown[], source: CandidateSource, log?: any, extra: { applicantIds?: Map<string, string> } = {}) {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, jobId);
    const job = jobView(row);
    const profiles: CandidateProfile[] = [];
    const seen = new Set<string>();
    let invalid = 0;
    for (const it of (Array.isArray(items) ? items : []).slice(0, MAX_ADD)) {
        const p = toCandidateProfile(it);
        const key = p ? profileKey(p) : "";
        if (!p || !key) { invalid++; continue; }
        if (seen.has(key)) continue;
        seen.add(key);
        profiles.push(p);
    }
    if (!profiles.length) return { added: 0, already_in_job: 0, invalid, total: 0 };
    const keys = profiles.map(profileKey);
    // agency mode: the talent pool. Who already owns these people is read BEFORE they are added, for the warning.
    const agency = (await modeOf(ctx)) === "agency";
    const owners = agency ? await ownersFor(ctx, keys) : null;
    const warnings = () => (owners ? { owned_by_others: ownedByOthers(owners, ctx.userId, new Map(profiles.map((p) => [profileKey(p), p.name]))) } : {});
    const existing = new Set((await query<any>(`SELECT profile_key FROM recruit_candidates WHERE workspace_id = ? AND job_id = ? AND profile_key IN (${marks(keys)})`, [ctx.workspaceId, jobId, ...keys])).map((r: any) => String(r.profile_key)));
    const fresh = profiles.filter((p) => !existing.has(profileKey(p)));
    const have = await queryOne<any>("SELECT COUNT(*) AS n FROM recruit_candidates WHERE workspace_id = ? AND job_id = ?", [ctx.workspaceId, jobId]);
    if (Number(have?.n ?? 0) + fresh.length > MAX_CANDIDATES_PER_JOB) throw badRequest(`A job holds at most ${MAX_CANDIDATES_PER_JOB} candidates. Reject or remove some first.`);
    if (!fresh.length) {
        if (agency) await upsertPoolPeople(ctx, profiles, profileKey);
        return { added: 0, already_in_job: profiles.length, invalid, total: profiles.length, ...warnings() };
    }

    const sheetId = await ensureJobSheet(ctx, row);
    const result: any = await importLeadsToCampaign(null, { lead_sheet_id: sheetId, profiles: fresh.map(toLeadProfile) }, usableLogger(log));
    if (result && result.success === false) throw new CrmError(500, "import_failed", result.error || "Could not add these people to the job's list");
    const ids = fresh.map((p) => p.profile_id);
    const leads = await query<any>(`SELECT id, profile_id FROM leads WHERE workspace_id = ? AND lead_sheet_id = ? AND profile_id IN (${marks(ids)})`, [ctx.workspaceId, sheetId, ...ids]);
    const leadOf = new Map(leads.map((l: any) => [String(l.profile_id).toLowerCase(), String(l.id)]));
    const now = new Date();
    let added = 0;
    for (const p of fresh) {
        const fit = scoreFit(fitJobOf(job), p, now);
        const id = randomUUID();
        const res: any = await execute(
            `INSERT IGNORE INTO recruit_candidates (id, workspace_id, job_id, lead_id, profile_key, profile_id, public_id, name, headline, location, current_company, current_title, profile_url, picture_url, source, applicant_id, open_to_work, profile_json, stage, fit_score, fit_tier, fit_json, stage_at, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sourced', ?, ?, ?, NOW(3), ?)`,
            [
                id, ctx.workspaceId, jobId, leadOf.get(p.profile_id.toLowerCase()) ?? null, profileKey(p), p.profile_id, p.public_id, p.name, p.headline || null, p.location || null, p.current_company || null,
                p.current_title || null, p.profile_url, p.picture_url, source, extra.applicantIds?.get(profileKey(p)) ?? null, p.open_to_work ? 1 : 0, JSON.stringify(p).slice(0, 60000),
                fit.score, fit.tier, JSON.stringify(fit), ctx.userId,
            ],
        );
        if (res && res.affectedRows === 0) continue; // added by a press a moment earlier
        added++;
        await logStage(ctx, { id, job_id: jobId }, "sourced", null, null);
    }
    if (agency) await upsertPoolPeople(ctx, profiles, profileKey);
    return { added, already_in_job: profiles.length - added, invalid, total: profiles.length, ...warnings() };
}

/** Works the rules-based fit out again for every candidate of a job (after its requirements changed). No LinkedIn call, no AI. */
export async function rescoreJob(ctx: CrmContext, jobId: string): Promise<number> {
    const job = jobView(await loadJobRow(ctx, jobId));
    const rows = await query<any>(`SELECT id, profile_json, name FROM recruit_candidates WHERE workspace_id = ? AND job_id = ? LIMIT ${MAX_CANDIDATES_PER_JOB}`, [ctx.workspaceId, jobId]);
    const now = new Date();
    for (const r of rows) {
        const p = parse<CandidateProfile | null>(r.profile_json, null);
        if (!p) continue;
        const fit = scoreFit(fitJobOf(job), p, now);
        // the AI line explained the old requirements: it is cleared, the person can ask again
        await execute("UPDATE recruit_candidates SET fit_score = ?, fit_tier = ?, fit_json = ?, fit_ai_line = NULL, fit_ai_at = NULL WHERE id = ? AND workspace_id = ?", [fit.score, fit.tier, JSON.stringify(fit), r.id, ctx.workspaceId]);
    }
    return rows.length;
}

// ---- LinkedIn: search, profile, postings, applicants ------------------------------------------------------------------------------------------------

export interface SearchInput { criteria: SearchCriteria; api?: SearchApi; cursor?: string | null; account_id?: string | null }

/** One page (25) of a LinkedIn people search for a job: one counted call. The criteria are kept on the job (first page only). */
export async function searchCandidates(ctx: CrmContext, jobId: string, input: SearchInput, log?: any) {
    // a search spends the account's LinkedIn budget: members and up only
    requireWrite(ctx);
    const row = await loadJobRow(ctx, jobId);
    const job = jobView(row);
    const acc = await accountOf(ctx, input.account_id || row.linkedin_account_id);
    const caps = searchesFor(acc.linkedin_account_type);
    const api = input.api ?? caps.default_search;
    if (!caps.searches.includes(api)) {
        throw new CrmError(403, "needs_subscription", api === "recruiter" ? "This LinkedIn account has no Recruiter seat, so it cannot use the Recruiter search. Use the classic search, or connect an account with Recruiter." : "This LinkedIn account has no Sales Navigator seat. Use the classic search, or connect an account with Sales Navigator.");
    }
    const criteria = normalizeCriteria(input.criteria);
    if (!hasCriteria(criteria)) throw badRequest("Add a title, a skill, keywords or a location to search on");
    const built = buildCandidateSearch(api, criteria);
    if (!input.cursor) await execute("UPDATE recruit_jobs SET search_json = ? WHERE id = ? AND workspace_id = ?", [JSON.stringify(criteria), jobId, ctx.workspaceId]);
    let res: any;
    try {
        res = await recruitGateway().search(String(acc.account_id), built.body, input.cursor ?? null, 25);
    } catch (err) {
        throw linkedinError(err, log);
    }
    const now = new Date();
    const profiles = (Array.isArray(res?.items) ? res.items : []).map(toCandidateProfile).filter((p: CandidateProfile | null): p is CandidateProfile => !!p);
    const keys = profiles.map(profileKey);
    const inJobs = keys.length ? await query<any>(`SELECT job_id, profile_key FROM recruit_candidates WHERE workspace_id = ? AND profile_key IN (${marks(keys)})`, [ctx.workspaceId, ...keys]) : [];
    // agency mode: whether each person is already in the talent pool, and whose they are (the page warns before a colleague's person is added)
    const owners = keys.length && (await modeOf(ctx)) === "agency" ? await ownersFor(ctx, keys) : null;
    const items = profiles.map((p: CandidateProfile) => {
        const k = profileKey(p);
        const jobs = inJobs.filter((r: any) => r.profile_key === k).map((r: any) => String(r.job_id));
        const o = owners?.get(k);
        return {
            ...p, fit: scoreFit(fitJobOf(job), p, now), in_this_job: jobs.includes(jobId), in_other_jobs: jobs.filter((j: string) => j !== jobId).length,
            ...(owners ? { pool: o ? { person_id: o.person_id, owner_id: o.owner_id, last_touched_at: o.last_touched_at } : null } : {}),
        };
    });
    return {
        api,
        items,
        cursor: typeof res?.cursor === "string" && res.cursor ? res.cursor : res?.paging?.cursor ?? null,
        total: Number(res?.paging?.total_count ?? res?.paging?.total ?? NaN) || null,
        unused: built.unused,
        calls_left: await recruitCallsLeft(String(acc.account_id)),
    };
}

/** Reads the candidate's full LinkedIn profile (one counted call) to make the fit better informed. */
export async function refreshCandidateProfile(ctx: CrmContext, id: string, log?: any) {
    requireWrite(ctx);
    const row = await loadCandidateRow(ctx, id);
    const jobRow = await loadJobRow(ctx, row.job_id);
    const acc = await accountOf(ctx, jobRow.linkedin_account_id);
    const caps = searchesFor(acc.linkedin_account_type);
    let raw: any;
    try {
        raw = await recruitGateway().profile(String(acc.account_id), String(row.profile_id || row.public_id), caps.default_search);
    } catch (err) {
        throw linkedinError(err, log);
    }
    const base = parse<CandidateProfile | null>(row.profile_json, null) ?? toCandidateProfile({ id: row.profile_id, name: row.name })!;
    const richer = toCandidateProfile({ ...raw, provider_id: row.profile_id ?? raw?.provider_id });
    const p = mergeProfiles(base, richer);
    const fit = scoreFit(fitJobOf(jobView(jobRow)), p, new Date());
    await execute(
        "UPDATE recruit_candidates SET profile_json = ?, headline = ?, location = ?, current_company = ?, current_title = ?, open_to_work = ?, fit_score = ?, fit_tier = ?, fit_json = ?, fit_ai_line = NULL, fit_ai_at = NULL WHERE id = ? AND workspace_id = ?",
        [JSON.stringify(p).slice(0, 60000), p.headline || null, p.location || null, p.current_company || null, p.current_title || null, p.open_to_work ? 1 : 0, fit.score, fit.tier, JSON.stringify(fit), id, ctx.workspaceId],
    );
    // agency mode: contact info on the profile (the same response, no extra call) fills EMPTY email and phone fields, source LinkedIn
    if ((await modeOf(ctx)) === "agency") await fillFromLinkedIn(ctx, await personOfCandidate(ctx, id), raw);
    return getCandidate(ctx, id);
}

const WORKPLACE_LI: Record<string, string> = { on_site: "ON_SITE", hybrid: "HYBRID", remote: "REMOTE" };
const EMPLOYMENT_LI: Record<string, string> = { full_time: "FULL_TIME", part_time: "PART_TIME", contract: "CONTRACT", temporary: "TEMPORARY", internship: "INTERNSHIP" };
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The job description as LinkedIn's posting wants it (HTML): the paragraphs, then the must-haves and nice-to-haves as lists. */
export function postingHtml(job: Pick<JobView, "description" | "must_haves" | "nice_to_haves">): string {
    const paras = String(job.description ?? "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`);
    const list = (title: string, xs: string[]) => (xs.length ? `<p><strong>${title}</strong></p><ul>${xs.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : "");
    return [...paras, list("What you need", job.must_haves), list("Nice to have", job.nice_to_haves)].join("").slice(0, 20000);
}

/** What a job still lacks before it can be posted on LinkedIn (empty when ready). */
export function postingGaps(job: JobView, companyName: string | null): string[] {
    const gaps: string[] = [];
    if (!job.linkedin_account_id) gaps.push("a LinkedIn account");
    if (!job.locations.length) gaps.push("a LinkedIn location (pick one from the list)");
    if (!job.workplace) gaps.push("on-site, hybrid or remote");
    if (!job.description || job.description.trim().length < 100) gaps.push("a description of at least 100 characters");
    if (!companyName) gaps.push("the company name");
    return gaps;
}

/** Step 1 of posting: creates a DRAFT job posting on LinkedIn (nothing is public yet) and keeps LinkedIn's publish options. A person pressed the button. */
export async function prepareLinkedInPosting(ctx: CrmContext, jobId: string, input: { company_name: string }, log?: any) {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, jobId);
    const job = jobView(row);
    if (job.linkedin.status === "published") throw new CrmError(409, "already_published", "This job is already live on LinkedIn");
    const company = String(input.company_name ?? "").trim().slice(0, 200);
    const gaps = postingGaps(job, company || null);
    if (gaps.length) throw badRequest(`Before posting, add ${gaps.join(", ")}`, { gaps });
    const acc = await accountOf(ctx, job.linkedin_account_id);
    const body: Record<string, unknown> = {
        job_title: { text: job.title },
        company: { text: company },
        workplace: WORKPLACE_LI[job.workplace!],
        location: job.locations[0].id,
        description: postingHtml(job),
        ...(job.employment_type ? { employment_status: EMPLOYMENT_LI[job.employment_type] } : {}),
    };
    let res: any;
    try {
        res = await recruitGateway().createJobDraft(String(acc.account_id), body);
    } catch (err) {
        throw linkedinError(err, log);
    }
    const draftId = String(res?.job_id ?? res?.id ?? "").slice(0, 64);
    if (!draftId) throw new CrmError(503, "linkedin_error", "LinkedIn did not return a job id. Nothing was posted.");
    await execute("UPDATE recruit_jobs SET li_job_id = ?, li_project_id = ?, li_status = 'draft', li_publish_json = ? WHERE id = ? AND workspace_id = ?", [
        draftId, res?.project_id ? String(res.project_id).slice(0, 64) : null, JSON.stringify(res?.publish_options ?? null).slice(0, 5000), jobId, ctx.workspaceId,
    ]);
    return getJob(ctx, jobId);
}

/** Step 2: publishes the draft for free (promoted posts cost money on LinkedIn and are not offered here). A person pressed Publish. */
export async function publishLinkedInPosting(ctx: CrmContext, jobId: string, log?: any) {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, jobId);
    if (row.li_status !== "draft" && row.li_status !== "checkpoint") throw new CrmError(409, "no_draft", "Prepare the LinkedIn posting first");
    const options = parse<any>(row.li_publish_json, null);
    if (options?.free && options.free.eligible === false) {
        throw new CrmError(409, "not_eligible", `LinkedIn does not allow a free posting for this job${options.free.ineligible_reason ? ` (${String(options.free.ineligible_reason).slice(0, 120)})` : ""}. Promoted posts are not offered here.`);
    }
    const acc = await accountOf(ctx, row.linkedin_account_id);
    let res: any;
    try {
        res = await recruitGateway().publishJob(String(acc.account_id), String(row.li_job_id), { mode: "FREE" });
    } catch (err) {
        throw linkedinError(err, log);
    }
    const checkpoint = !!(res && typeof res === "object" && (res.checkpoint || String(res.object ?? "").toLowerCase().includes("checkpoint")));
    const liveId = res?.job_id ? String(res.job_id).slice(0, 64) : String(row.li_job_id);
    await execute("UPDATE recruit_jobs SET li_job_id = ?, li_status = ?, status = IF(status = 'draft', 'open', status) WHERE id = ? AND workspace_id = ?", [liveId, checkpoint ? "checkpoint" : "published", jobId, ctx.workspaceId]);
    return { ...(await getJob(ctx, jobId)), checkpoint };
}

/** Closes the LinkedIn posting (the job itself stays as it is). A person pressed Close. */
export async function closeLinkedInPosting(ctx: CrmContext, jobId: string, log?: any) {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, jobId);
    if (row.li_status !== "published") throw new CrmError(409, "not_published", "This job is not live on LinkedIn");
    const acc = await accountOf(ctx, row.linkedin_account_id);
    try {
        await recruitGateway().closeJob(String(acc.account_id), String(row.li_job_id), searchesFor(acc.linkedin_account_type).type === "recruiter" ? "RECRUITER" : "CLASSIC");
    } catch (err) {
        throw linkedinError(err, log);
    }
    await execute("UPDATE recruit_jobs SET li_status = 'closed' WHERE id = ? AND workspace_id = ?", [jobId, ctx.workspaceId]);
    return getJob(ctx, jobId);
}

/** Imports the people who applied to the job's LinkedIn posting (up to 4 pages of 50 per press). People already in the job are skipped. */
export async function importApplicants(ctx: CrmContext, jobId: string, log?: any) {
    requireWrite(ctx);
    const row = await loadJobRow(ctx, jobId);
    if (!row.li_job_id || (row.li_status !== "published" && row.li_status !== "closed")) throw new CrmError(409, "not_published", "Post this job on LinkedIn first. Applicants come from the posting.");
    const acc = await accountOf(ctx, row.linkedin_account_id);
    const service = searchesFor(acc.linkedin_account_type).type === "recruiter" ? "RECRUITER" : "CLASSIC";
    const items: any[] = [];
    let cursor: string | null = null;
    let pages = 0;
    try {
        do {
            const res: any = await recruitGateway().applicants(String(acc.account_id), String(row.li_job_id), cursor, service);
            const list = Array.isArray(res?.items) ? res.items : [];
            items.push(...list);
            cursor = typeof res?.cursor === "string" && res.cursor ? res.cursor : null;
            pages++;
            if (!list.length) break;
        } while (cursor && pages < APPLICANT_PAGES);
    } catch (err) {
        if (!items.length) throw linkedinError(err, log);
        usableLogger(log).warn({ err: String((err as any)?.message ?? err).slice(0, 200) }, "[RECRUIT] applicant import stopped early");
    }
    const applicantIds = new Map<string, string>();
    for (const it of items) {
        const p = toCandidateProfile(it);
        const aid = it?.applicant_id ?? it?.id;
        if (p && aid) applicantIds.set(profileKey(p), String(aid).slice(0, 64));
    }
    let added = 0;
    let already = 0;
    let invalid = 0;
    for (const part of chunk(items, MAX_ADD)) {
        const r = await addCandidates(ctx, jobId, part, "applicant", log, { applicantIds });
        added += r.added;
        already += r.already_in_job;
        invalid += r.invalid;
    }
    await execute("UPDATE recruit_jobs SET li_applicants_synced_at = NOW(3) WHERE id = ? AND workspace_id = ?", [jobId, ctx.workspaceId]);
    return { found: items.length, added, already_in_job: already, invalid, more: !!cursor };
}

/** The criteria the sourcing tab opens with: the last search of the job, else what the job itself suggests. */
export function startingCriteria(job: JobView): SearchCriteria {
    return job.search ?? criteriaFromJob({ ...job, locations: job.locations });
}
