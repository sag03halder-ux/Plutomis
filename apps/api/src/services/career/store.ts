/**
 * Career data (migration 130): the person's career profile, saved searches, jobs, applications with their timeline, contacts and AI documents.
 *
 * Every read and write is scoped to ONE person in ONE workspace (ctx.workspaceId + ctx.userId, both from the verified request). A record of another
 * person or workspace answers the same 404 as a missing one. Viewers can read their own Career data but not change it (the workspace role rule every
 * other page follows). Nothing here talks to LinkedIn or a model: see linkedin.ts and ai.ts.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { badRequest, conflict, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { describeFilters, parseStoredFilters, type JobFilters } from "./filters.js";
import { profileAsText, type JobCard, type JobDetail, type OwnProfile, type PersonCard } from "./parse.js";
import type { ContactRole, FoundPerson } from "./people.js";

export const STAGES = ["saved", "applied", "screening", "interview", "offer", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];
export const CONTACT_STATUSES = ["to_contact", "contacted", "replied", "not_now"] as const;
export const MAX_SEARCHES = 25;
export const MAX_APPLICATIONS = 500;
const ACTIVE: Stage[] = ["saved", "applied", "screening", "interview", "offer"];

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
const json = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    try {
        const p = typeof v === "string" ? JSON.parse(v) : v;
        return (p ?? fallback) as T;
    } catch {
        return fallback;
    }
};
const strList = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
const own = (ctx: CrmContext) => [ctx.workspaceId, ctx.userId];

// ---- profile -----------------------------------------------------------------------------------------------------------------------------

export interface CareerProfile {
    target_titles: string[];
    target_locations: string[];
    seniority: string[];
    work_modes: string[];
    min_salary: number | null;
    salary_currency: string | null;
    resume_text: string;
    highlights: string;
    linkedin: OwnProfile | null;
    linkedin_read_at: string | null;
    updated_at: string | null;
}

export async function profileRow(ctx: CrmContext): Promise<any | null> {
    return queryOne<any>("SELECT * FROM career_profiles WHERE workspace_id = ? AND user_id = ? LIMIT 1", own(ctx));
}

export function profileOf(r: any | null): CareerProfile {
    return {
        target_titles: strList(json(r?.target_titles, [])),
        target_locations: strList(json(r?.target_locations, [])),
        seniority: strList(json(r?.seniority, [])),
        work_modes: strList(json(r?.work_modes, [])),
        min_salary: r?.min_salary === null || r?.min_salary === undefined ? null : Number(r.min_salary),
        salary_currency: r?.salary_currency ?? null,
        resume_text: r?.resume_text ?? "",
        highlights: r?.highlights ?? "",
        linkedin: json<OwnProfile | null>(r?.linkedin_snapshot, null),
        linkedin_read_at: iso(r?.linkedin_read_at),
        updated_at: iso(r?.updated_at),
    };
}

/** Everything the keyword check and the AI may use about the person: the pasted resume first, then their own LinkedIn profile. */
export function personText(p: CareerProfile): string {
    return [p.resume_text.trim(), profileAsText(p.linkedin)].filter(Boolean).join("\n\n").slice(0, 60000);
}

export function completeness(p: CareerProfile) {
    const steps = [
        { key: "targets", done: p.target_titles.length > 0, label: "Say which roles you want" },
        { key: "resume", done: p.resume_text.trim().length >= 200, label: "Add your resume text" },
        { key: "linkedin", done: !!p.linkedin, label: "Read your LinkedIn profile" },
    ];
    return { done: steps.filter((s) => s.done).length, total: steps.length, steps };
}

export type ProfilePatch = Partial<Pick<CareerProfile, "target_titles" | "target_locations" | "seniority" | "work_modes" | "min_salary" | "salary_currency" | "resume_text" | "highlights">>;

export async function saveProfile(ctx: CrmContext, patch: ProfilePatch): Promise<CareerProfile> {
    requireWrite(ctx);
    const cur = profileOf(await profileRow(ctx));
    const next = { ...cur, ...patch };
    await execute(
        `INSERT INTO career_profiles (workspace_id, user_id, target_titles, target_locations, seniority, work_modes, min_salary, salary_currency, resume_text, highlights, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE target_titles = VALUES(target_titles), target_locations = VALUES(target_locations), seniority = VALUES(seniority), work_modes = VALUES(work_modes),
           min_salary = VALUES(min_salary), salary_currency = VALUES(salary_currency), resume_text = VALUES(resume_text), highlights = VALUES(highlights), updated_at = VALUES(updated_at)`,
        [
            ctx.workspaceId, ctx.userId, JSON.stringify(next.target_titles), JSON.stringify(next.target_locations), JSON.stringify(next.seniority), JSON.stringify(next.work_modes),
            next.min_salary, next.salary_currency, next.resume_text || null, next.highlights || null, new Date(),
        ],
    );
    return profileOf(await profileRow(ctx));
}

export async function saveLinkedInSnapshot(ctx: CrmContext, snapshot: OwnProfile, now = new Date()): Promise<CareerProfile> {
    await execute(
        `INSERT INTO career_profiles (workspace_id, user_id, linkedin_snapshot, linkedin_read_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE linkedin_snapshot = VALUES(linkedin_snapshot), linkedin_read_at = VALUES(linkedin_read_at), updated_at = VALUES(updated_at)`,
        [ctx.workspaceId, ctx.userId, JSON.stringify(snapshot), now, now],
    );
    return profileOf(await profileRow(ctx));
}

// ---- saved searches ----------------------------------------------------------------------------------------------------------------------

export interface SavedSearch { id: string; name: string; filters: JobFilters; summary: string; alert_enabled: boolean; alert_last_run_at: string | null; alert_last_status: string | null; alert_last_new: number; created_at: string | null }

function searchOf(r: any): SavedSearch | null {
    const filters = parseStoredFilters(r.filters_json);
    if (!filters) return null;
    return {
        id: String(r.id), name: String(r.name), filters, summary: describeFilters(filters), alert_enabled: !!Number(r.alert_enabled),
        alert_last_run_at: iso(r.alert_last_run_at), alert_last_status: r.alert_last_status ?? null, alert_last_new: Number(r.alert_last_new ?? 0), created_at: iso(r.created_at),
    };
}

export async function listSearches(ctx: CrmContext): Promise<SavedSearch[]> {
    const rows = await query<any>("SELECT * FROM career_saved_searches WHERE workspace_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?", [...own(ctx), MAX_SEARCHES]);
    return rows.map(searchOf).filter(Boolean) as SavedSearch[];
}

async function searchRow(ctx: CrmContext, id: string) {
    const r = await queryOne<any>("SELECT * FROM career_saved_searches WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1", [id, ...own(ctx)]);
    if (!r) throw notFound("Saved search");
    return r;
}

export async function createSearch(ctx: CrmContext, input: { name?: string | null; filters: JobFilters; alert_enabled?: boolean }): Promise<SavedSearch> {
    requireWrite(ctx);
    const n = await queryOne<any>("SELECT COUNT(*) AS n FROM career_saved_searches WHERE workspace_id = ? AND user_id = ?", own(ctx));
    if (Number(n?.n ?? 0) >= MAX_SEARCHES) throw conflict(`You can keep up to ${MAX_SEARCHES} saved searches. Delete one first.`);
    const id = randomUUID();
    const name = (input.name?.trim() || describeFilters(input.filters)).slice(0, 120);
    await execute(
        "INSERT INTO career_saved_searches (id, workspace_id, user_id, name, filters_json, alert_enabled) VALUES (?, ?, ?, ?, ?, ?)",
        [id, ...own(ctx), name, JSON.stringify(input.filters), input.alert_enabled ? 1 : 0],
    );
    return searchOf(await searchRow(ctx, id))!;
}

export async function patchSearch(ctx: CrmContext, id: string, p: { name?: string; filters?: JobFilters; alert_enabled?: boolean }): Promise<SavedSearch> {
    requireWrite(ctx);
    const r = await searchRow(ctx, id);
    await execute(
        "UPDATE career_saved_searches SET name = ?, filters_json = ?, alert_enabled = ? WHERE id = ? AND workspace_id = ? AND user_id = ?",
        [p.name?.trim().slice(0, 120) || r.name, p.filters ? JSON.stringify(p.filters) : r.filters_json, p.alert_enabled === undefined ? Number(r.alert_enabled) : p.alert_enabled ? 1 : 0, id, ...own(ctx)],
    );
    return searchOf(await searchRow(ctx, id))!;
}

export async function deleteSearch(ctx: CrmContext, id: string) {
    requireWrite(ctx);
    await searchRow(ctx, id);
    await execute("DELETE FROM career_saved_searches WHERE id = ? AND workspace_id = ? AND user_id = ?", [id, ...own(ctx)]);
    return { deleted: true };
}

// ---- jobs ----------------------------------------------------------------------------------------------------------------------------------

export interface JobView extends JobCard {
    id: string;
    applicants: number | null;
    description: string | null;
    company_about: string | null;
    company_size: number | null;
    company_industry: string | null;
    source: string;
    alert_new: boolean;
    application_id: string | null;
    application_stage: Stage | null;
}

function jobOf(r: any, app?: { id: string; stage: Stage } | null): JobView {
    return {
        id: String(r.id), linkedin_job_id: String(r.linkedin_job_id), title: r.title, company_name: r.company_name ?? null, company_linkedin_id: r.company_linkedin_id ?? null,
        location: r.location ?? null, url: r.url ?? "", posted_at: iso(r.posted_at), applicants: r.applicants === null || r.applicants === undefined ? null : Number(r.applicants),
        description: r.description ?? null, company_about: r.company_about ?? null, company_size: r.company_size ?? null, company_industry: r.company_industry ?? null,
        source: r.source, alert_new: !!Number(r.alert_new), application_id: app?.id ?? null, application_stage: app?.stage ?? null,
    };
}

export async function jobByLinkedInId(ctx: CrmContext, linkedinJobId: string): Promise<any | null> {
    return queryOne<any>("SELECT * FROM career_jobs WHERE workspace_id = ? AND user_id = ? AND linkedin_job_id = ? LIMIT 1", [...own(ctx), linkedinJobId]);
}
export async function jobById(ctx: CrmContext, id: string): Promise<any | null> {
    return queryOne<any>("SELECT * FROM career_jobs WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1", [id, ...own(ctx)]);
}

/**
 * Keeps the job cards a search or an alert returned (title, company, place, link). An alert marks the ones it saw first as new. Returns the
 * LinkedIn ids that were not known before. Not gated by the role: it is a cache of what LinkedIn showed this person.
 */
export async function upsertJobs(ctx: CrmContext, cards: JobCard[], source: "search" | "alert" | "manual", searchId: string | null = null): Promise<Set<string>> {
    const fresh = new Set<string>();
    if (!cards.length) return fresh;
    const ids = cards.map((c) => c.linkedin_job_id);
    const known = new Set((await query<any>(`SELECT linkedin_job_id FROM career_jobs WHERE workspace_id = ? AND user_id = ? AND linkedin_job_id IN (${ids.map(() => "?").join(",")})`, [...own(ctx), ...ids])).map((r) => String(r.linkedin_job_id)));
    for (const c of cards) {
        if (known.has(c.linkedin_job_id)) continue;
        fresh.add(c.linkedin_job_id);
        await execute(
            `INSERT IGNORE INTO career_jobs (id, workspace_id, user_id, linkedin_job_id, title, company_name, company_linkedin_id, location, url, posted_at, source, saved_search_id, alert_new)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), ...own(ctx), c.linkedin_job_id, c.title, c.company_name, c.company_linkedin_id, c.location, c.url, c.posted_at ? new Date(c.posted_at) : null, source, searchId, source === "alert" ? 1 : 0],
        );
    }
    return fresh;
}

export async function saveJobDetail(ctx: CrmContext, jobRowId: string, d: JobDetail, now = new Date()) {
    await execute(
        "UPDATE career_jobs SET description = ?, applicants = ?, posted_at = COALESCE(?, posted_at), detail_fetched_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ?",
        [d.description, d.applicants, d.posted_at ? new Date(d.posted_at) : null, now, jobRowId, ...own(ctx)],
    );
}

export async function saveCompanyFacts(ctx: CrmContext, jobRowId: string, f: { about: string | null; size: number | null; industry: string | null }, now = new Date()) {
    await execute(
        "UPDATE career_jobs SET company_about = ?, company_size = ?, company_industry = ?, company_fetched_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ?",
        [f.about, f.size, f.industry, now, jobRowId, ...own(ctx)],
    );
}

/** The person's applications for these LinkedIn job ids (search results show "In your tracker"). */
export async function trackedByLinkedInId(ctx: CrmContext, linkedinIds: string[]): Promise<Map<string, { id: string; stage: Stage }>> {
    const out = new Map<string, { id: string; stage: Stage }>();
    if (!linkedinIds.length) return out;
    const jobs = await query<any>(`SELECT id, linkedin_job_id FROM career_jobs WHERE workspace_id = ? AND user_id = ? AND linkedin_job_id IN (${linkedinIds.map(() => "?").join(",")})`, [...own(ctx), ...linkedinIds]);
    if (!jobs.length) return out;
    const apps = await query<any>(`SELECT id, job_id, stage FROM career_applications WHERE workspace_id = ? AND user_id = ? AND job_id IN (${jobs.map(() => "?").join(",")})`, [...own(ctx), ...jobs.map((j) => j.id)]);
    const byJob = new Map(apps.map((a) => [String(a.job_id), { id: String(a.id), stage: a.stage as Stage }]));
    for (const j of jobs) {
        const a = byJob.get(String(j.id));
        if (a) out.set(String(j.linkedin_job_id), a);
    }
    return out;
}

export async function jobView(ctx: CrmContext, row: any): Promise<JobView> {
    const app = await queryOne<any>("SELECT id, stage FROM career_applications WHERE workspace_id = ? AND user_id = ? AND job_id = ? LIMIT 1", [...own(ctx), row.id]);
    return jobOf(row, app ? { id: String(app.id), stage: app.stage } : null);
}

/** Jobs the alerts found that the person has not looked at or dismissed, newest first. */
export async function alertInbox(ctx: CrmContext, limit = 50): Promise<{ items: JobView[]; total: number }> {
    const rows = await query<any>("SELECT * FROM career_jobs WHERE workspace_id = ? AND user_id = ? AND source = 'alert' AND dismissed = 0 ORDER BY alert_new DESC, created_at DESC LIMIT ?", [...own(ctx), limit]);
    const total = await queryOne<any>("SELECT COUNT(*) AS n FROM career_jobs WHERE workspace_id = ? AND user_id = ? AND source = 'alert' AND alert_new = 1 AND dismissed = 0", own(ctx));
    const tracked = await trackedByLinkedInId(ctx, rows.map((r) => String(r.linkedin_job_id)));
    return { items: rows.map((r) => jobOf(r, tracked.get(String(r.linkedin_job_id)) ?? null)), total: Number(total?.n ?? 0) };
}

export async function markJob(ctx: CrmContext, id: string, p: { seen?: boolean; dismissed?: boolean }) {
    const r = await jobById(ctx, id);
    if (!r) throw notFound("Job");
    await execute("UPDATE career_jobs SET alert_new = ?, dismissed = ? WHERE id = ? AND workspace_id = ? AND user_id = ?", [p.seen || p.dismissed ? 0 : Number(r.alert_new), p.dismissed === undefined ? Number(r.dismissed) : p.dismissed ? 1 : 0, id, ...own(ctx)]);
    return { id, seen: p.seen ?? !Number(r.alert_new), dismissed: p.dismissed ?? !!Number(r.dismissed) };
}

// ---- applications --------------------------------------------------------------------------------------------------------------------------

export interface Application {
    id: string; job_id: string | null; linkedin_job_id: string | null; title: string; company_name: string; company_linkedin_id: string | null; location: string | null; url: string | null;
    stage: Stage; stage_at: string | null; applied_at: string | null; salary_min: number | null; salary_max: number | null; salary_currency: string | null;
    next_step: string | null; reminder_at: string | null; reminder_due: boolean; notes: string | null; fit_score: number | null; contacts: number; created_at: string; updated_at: string;
}

function appOf(r: any, linkedinJobId: string | null, contacts: number, now = new Date()): Application {
    const reminder = iso(r.reminder_at);
    return {
        id: String(r.id), job_id: r.job_id ?? null, linkedin_job_id: linkedinJobId, title: r.title, company_name: r.company_name ?? "", company_linkedin_id: r.company_linkedin_id ?? null,
        location: r.location ?? null, url: r.url ?? null, stage: (STAGES as readonly string[]).includes(r.stage) ? r.stage : "saved", stage_at: iso(r.stage_at), applied_at: day(r.applied_at),
        salary_min: r.salary_min ?? null, salary_max: r.salary_max ?? null, salary_currency: r.salary_currency ?? null, next_step: r.next_step ?? null,
        reminder_at: reminder, reminder_due: !!reminder && new Date(reminder).getTime() <= now.getTime() && ACTIVE.includes(r.stage), notes: r.notes ?? null,
        fit_score: r.fit_score === null || r.fit_score === undefined ? null : Number(r.fit_score), contacts, created_at: iso(r.created_at) ?? "", updated_at: iso(r.updated_at ?? r.created_at) ?? "",
    };
}

async function decorate(ctx: CrmContext, rows: any[]): Promise<Application[]> {
    if (!rows.length) return [];
    const jobIds = rows.map((r) => r.job_id).filter(Boolean);
    const jobs = jobIds.length ? await query<any>(`SELECT id, linkedin_job_id FROM career_jobs WHERE workspace_id = ? AND user_id = ? AND id IN (${jobIds.map(() => "?").join(",")})`, [...own(ctx), ...jobIds]) : [];
    const li = new Map(jobs.map((j) => [String(j.id), String(j.linkedin_job_id)]));
    const counts = await query<any>(`SELECT application_id, COUNT(*) AS n FROM career_contacts WHERE workspace_id = ? AND user_id = ? AND application_id IN (${rows.map(() => "?").join(",")}) GROUP BY application_id`, [...own(ctx), ...rows.map((r) => r.id)]);
    const c = new Map(counts.map((x) => [String(x.application_id), Number(x.n)]));
    return rows.map((r) => appOf(r, r.job_id ? li.get(String(r.job_id)) ?? null : null, c.get(String(r.id)) ?? 0));
}

export async function appRow(ctx: CrmContext, id: string): Promise<any> {
    const r = await queryOne<any>("SELECT * FROM career_applications WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1", [id, ...own(ctx)]);
    if (!r) throw notFound("Application");
    return r;
}

export async function listApplications(ctx: CrmContext, q: { stage?: Stage } = {}): Promise<{ items: Application[]; counts: Record<Stage, number>; total: number }> {
    const rows = await query<any>(
        `SELECT * FROM career_applications WHERE workspace_id = ? AND user_id = ? ${q.stage ? "AND stage = ?" : ""} ORDER BY updated_at DESC, id DESC LIMIT ?`,
        [...own(ctx), ...(q.stage ? [q.stage] : []), MAX_APPLICATIONS],
    );
    const countRows = await query<any>("SELECT stage, COUNT(*) AS n FROM career_applications WHERE workspace_id = ? AND user_id = ? GROUP BY stage", own(ctx));
    const counts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<Stage, number>;
    for (const r of countRows) if ((STAGES as readonly string[]).includes(r.stage)) counts[r.stage as Stage] = Number(r.n);
    return { items: await decorate(ctx, rows), counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

async function addEvent(ctx: CrmContext, appId: string, kind: string, p: { from?: string | null; to?: string | null; body?: string | null } = {}, now = new Date()) {
    await execute(
        "INSERT INTO career_application_events (id, workspace_id, user_id, application_id, kind, from_stage, to_stage, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [randomUUID(), ...own(ctx), appId, kind, p.from ?? null, p.to ?? null, p.body ? p.body.slice(0, 4000) : null, now],
    );
}

export interface CreateApplication {
    linkedin_job?: JobCard | null;
    title?: string;
    company_name?: string;
    location?: string | null;
    url?: string | null;
    description?: string | null;
    stage?: Stage;
}

export async function createApplication(ctx: CrmContext, input: CreateApplication, now = new Date()): Promise<{ created: boolean; application: Application }> {
    requireWrite(ctx);
    const n = await queryOne<any>("SELECT COUNT(*) AS n FROM career_applications WHERE workspace_id = ? AND user_id = ?", own(ctx));
    if (Number(n?.n ?? 0) >= MAX_APPLICATIONS) throw conflict(`Your tracker holds up to ${MAX_APPLICATIONS} jobs. Delete old ones first.`);
    const stage: Stage = input.stage ?? "saved";
    let jobRowId: string | null = null;
    let title = input.title?.trim() ?? "";
    let company = input.company_name?.trim() ?? "";
    let location = input.location ?? null;
    let url = input.url ?? null;
    let companyId: string | null = null;
    if (input.linkedin_job) {
        const card = input.linkedin_job;
        await upsertJobs(ctx, [card], "search");
        const row = await jobByLinkedInId(ctx, card.linkedin_job_id);
        if (!row) throw badRequest("Could not keep that job, please try again");
        jobRowId = String(row.id);
        const existing = await queryOne<any>("SELECT id FROM career_applications WHERE workspace_id = ? AND user_id = ? AND job_id = ? LIMIT 1", [...own(ctx), jobRowId]);
        if (existing) return { created: false, application: (await decorate(ctx, [await appRow(ctx, String(existing.id))]))[0] };
        title = row.title;
        company = row.company_name ?? "";
        location = row.location ?? null;
        url = row.url ?? null;
        companyId = row.company_linkedin_id ?? null;
        // it is in the tracker now, so it is no longer a new alert
        await execute("UPDATE career_jobs SET alert_new = 0 WHERE id = ? AND workspace_id = ? AND user_id = ?", [jobRowId, ...own(ctx)]);
    }
    if (!title) throw badRequest("Give the job a title");
    const id = randomUUID();
    try {
        await execute(
            `INSERT INTO career_applications (id, workspace_id, user_id, job_id, title, company_name, company_linkedin_id, location, url, description, stage, stage_at, applied_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ...own(ctx), jobRowId, title.slice(0, 300), company.slice(0, 255), companyId, location, url, jobRowId ? null : input.description ?? null, stage, now, stage === "saved" ? null : now.toISOString().slice(0, 10), now, now],
        );
    } catch (err: any) {
        if ((err?.code === "ER_DUP_ENTRY" || err?.errno === 1062) && jobRowId) {
            const again = await queryOne<any>("SELECT id FROM career_applications WHERE workspace_id = ? AND user_id = ? AND job_id = ? LIMIT 1", [...own(ctx), jobRowId]);
            if (again) return { created: false, application: (await decorate(ctx, [await appRow(ctx, String(again.id))]))[0] };
        }
        throw err;
    }
    await addEvent(ctx, id, "created", { to: stage }, now);
    return { created: true, application: (await decorate(ctx, [await appRow(ctx, id)]))[0] };
}

export interface ApplicationPatch {
    title?: string; company_name?: string; location?: string | null; url?: string | null; description?: string | null; stage?: Stage; applied_at?: string | null;
    salary_min?: number | null; salary_max?: number | null; salary_currency?: string | null; next_step?: string | null; reminder_at?: string | null; notes?: string | null;
}

export async function patchApplication(ctx: CrmContext, id: string, p: ApplicationPatch, now = new Date()): Promise<Application> {
    requireWrite(ctx);
    const r = await appRow(ctx, id);
    const sets: string[] = [];
    const vals: any[] = [];
    const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };
    for (const k of ["title", "company_name", "location", "url", "next_step", "notes", "salary_currency"] as const) if (p[k] !== undefined) set(k, p[k]);
    if (p.description !== undefined) {
        if (r.job_id) throw badRequest("This job came from LinkedIn: its description is the posting's");
        set("description", p.description);
    }
    if (p.salary_min !== undefined) set("salary_min", p.salary_min);
    if (p.salary_max !== undefined) set("salary_max", p.salary_max);
    const min = p.salary_min !== undefined ? p.salary_min : r.salary_min;
    const max = p.salary_max !== undefined ? p.salary_max : r.salary_max;
    if (min !== null && max !== null && min !== undefined && max !== undefined && Number(min) > Number(max)) throw badRequest("The lowest salary is above the highest");
    if (p.reminder_at !== undefined) set("reminder_at", p.reminder_at ? new Date(p.reminder_at) : null);
    if (p.applied_at !== undefined) set("applied_at", p.applied_at);
    const stageChanged = p.stage !== undefined && p.stage !== r.stage;
    if (stageChanged) {
        set("stage", p.stage);
        set("stage_at", now);
        // the first move past "saved" sets the applied date, unless the person gave one
        if (p.applied_at === undefined && !r.applied_at && p.stage !== "saved" && p.stage !== "withdrawn") set("applied_at", now.toISOString().slice(0, 10));
    }
    if (sets.length) {
        set("updated_at", now);
        await execute(`UPDATE career_applications SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ? AND user_id = ?`, [...vals, id, ...own(ctx)]);
    }
    if (stageChanged) await addEvent(ctx, id, "stage", { from: r.stage, to: p.stage }, now);
    return (await decorate(ctx, [await appRow(ctx, id)]))[0];
}

export async function deleteApplication(ctx: CrmContext, id: string) {
    requireWrite(ctx);
    await appRow(ctx, id);
    for (const t of ["career_application_events", "career_contacts", "career_documents"]) await execute(`DELETE FROM ${t} WHERE application_id = ? AND workspace_id = ? AND user_id = ?`, [id, ...own(ctx)]);
    await execute("DELETE FROM career_applications WHERE id = ? AND workspace_id = ? AND user_id = ?", [id, ...own(ctx)]);
    return { deleted: true };
}

export async function addNote(ctx: CrmContext, id: string, body: string, now = new Date()) {
    requireWrite(ctx);
    await appRow(ctx, id);
    await addEvent(ctx, id, "note", { body }, now);
    await execute("UPDATE career_applications SET updated_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ?", [now, id, ...own(ctx)]);
    return { ok: true };
}

export async function setFitScore(ctx: CrmContext, id: string, score: number) {
    await execute("UPDATE career_applications SET fit_score = ? WHERE id = ? AND workspace_id = ? AND user_id = ?", [Math.max(0, Math.min(100, Math.round(score))), id, ...own(ctx)]);
}

/** A card added by hand learns its company's LinkedIn id the first time the people finder looks it up. */
export async function setCompanyLinkedInId(ctx: CrmContext, id: string, companyId: string) {
    await execute("UPDATE career_applications SET company_linkedin_id = ? WHERE id = ? AND workspace_id = ? AND user_id = ?", [companyId, id, ...own(ctx)]);
}

/** The job text of an application: the LinkedIn posting's (from career_jobs) or the one pasted for a job added by hand. */
export async function jobFactsOf(ctx: CrmContext, app: any): Promise<{ job: any | null; description: string | null; company_about: string | null }> {
    if (!app.job_id) return { job: null, description: app.description ?? null, company_about: null };
    const job = await jobById(ctx, String(app.job_id));
    return { job, description: job?.description ?? null, company_about: job?.company_about ?? null };
}

// ---- contacts ------------------------------------------------------------------------------------------------------------------------------

export interface Contact { id: string; application_id: string; role: ContactRole; name: string; headline: string | null; profile_url: string | null; provider_id: string; network_distance: number | null; why: string | null; status: string; note_draft: { note: string; message: string } | null; lead_sheet_id: string | null; created_at: string }

const contactOf = (r: any): Contact => ({
    id: String(r.id), application_id: String(r.application_id), role: r.role, name: r.name, headline: r.headline ?? null, profile_url: r.profile_url ?? null, provider_id: String(r.provider_id),
    network_distance: r.network_distance === null || r.network_distance === undefined ? null : Number(r.network_distance), why: r.why ?? null, status: r.status,
    note_draft: json<{ note: string; message: string } | null>(r.note_draft, null), lead_sheet_id: r.lead_sheet_id ?? null, created_at: iso(r.created_at) ?? "",
});

export async function listContacts(ctx: CrmContext, appId: string): Promise<Contact[]> {
    const rows = await query<any>("SELECT * FROM career_contacts WHERE application_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at ASC, id ASC LIMIT 100", [appId, ...own(ctx)]);
    return rows.map(contactOf);
}

/** Keeps the people the finder returned (a person already on the card keeps their status and note). Returns the card's contacts. */
export async function saveFoundPeople(ctx: CrmContext, appId: string, people: FoundPerson[], now = new Date()): Promise<Contact[]> {
    for (const p of people) {
        await execute(
            `INSERT INTO career_contacts (id, workspace_id, user_id, application_id, role, name, headline, profile_url, provider_id, network_distance, why, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE role = VALUES(role), headline = VALUES(headline), profile_url = COALESCE(VALUES(profile_url), profile_url), network_distance = VALUES(network_distance), why = VALUES(why), updated_at = VALUES(updated_at)`,
            [randomUUID(), ...own(ctx), appId, p.role, p.name, p.headline, p.profile_url, p.provider_id, p.network_distance, p.why, now, now],
        );
    }
    return listContacts(ctx, appId);
}

export async function contactRow(ctx: CrmContext, id: string) {
    const r = await queryOne<any>("SELECT * FROM career_contacts WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1", [id, ...own(ctx)]);
    if (!r) throw notFound("Contact");
    return r;
}

export async function patchContact(ctx: CrmContext, id: string, p: { status?: string; role?: ContactRole }) {
    requireWrite(ctx);
    const r = await contactRow(ctx, id);
    await execute("UPDATE career_contacts SET status = ?, role = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ?", [p.status ?? r.status, p.role ?? r.role, new Date(), id, ...own(ctx)]);
    if (p.status && p.status !== r.status) await addEvent(ctx, String(r.application_id), "contact", { body: `${r.name}: ${p.status.replace("_", " ")}` });
    return contactOf(await contactRow(ctx, id));
}

/** The status of a person to contact, changed by a send (not by the person's own dropdown): claim it once, or say it was already taken. Returns false when it was not `from`. */
export async function claimContactStatus(ctx: CrmContext, id: string, from: string, to: string): Promise<boolean> {
    const r: any = await execute("UPDATE career_contacts SET status = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ? AND status = ?", [to, new Date(), id, ...own(ctx), from]);
    return Number(r?.affectedRows ?? 0) > 0;
}

export async function recordContactEvent(ctx: CrmContext, appId: string, body: string) {
    await addEvent(ctx, appId, "contact", { body });
}

export async function contactView(ctx: CrmContext, id: string) {
    return contactOf(await contactRow(ctx, id));
}

export async function saveNoteDraft(ctx: CrmContext, id: string, draft: { note: string; message: string }) {
    await execute("UPDATE career_contacts SET note_draft = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ?", [JSON.stringify(draft), new Date(), id, ...own(ctx)]);
    return contactOf(await contactRow(ctx, id));
}

export async function deleteContact(ctx: CrmContext, id: string) {
    requireWrite(ctx);
    await contactRow(ctx, id);
    await execute("DELETE FROM career_contacts WHERE id = ? AND workspace_id = ? AND user_id = ?", [id, ...own(ctx)]);
    return { deleted: true };
}

export async function markContactsListed(ctx: CrmContext, ids: string[], sheetId: string) {
    if (!ids.length) return;
    await execute(`UPDATE career_contacts SET lead_sheet_id = ? WHERE workspace_id = ? AND user_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [sheetId, ...own(ctx), ...ids]);
}

/** Turns a found person into the card shape (used by tests and the Xupy tool). */
export const personToFound = (p: PersonCard, role: ContactRole, why: string): FoundPerson => ({ ...p, role, why, rank: 0 });

// ---- documents -----------------------------------------------------------------------------------------------------------------------------

export interface CareerDocument { id: string; kind: string; application_id: string | null; body: Record<string, unknown>; created_at: string }

export async function saveDocument(ctx: CrmContext, appId: string | null, kind: string, body: Record<string, unknown>, now = new Date(), opts: { quiet?: boolean } = {}): Promise<CareerDocument> {
    const id = randomUUID();
    await execute("INSERT INTO career_documents (id, workspace_id, user_id, application_id, kind, body_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, ...own(ctx), appId, kind, JSON.stringify(body), now]);
    // the keyword check is kept (the Fit tab shows the last one) but is not a timeline event: it is re-run freely
    if (appId && !opts.quiet) await addEvent(ctx, appId, "document", { body: kind }, now);
    return { id, kind, application_id: appId, body, created_at: now.toISOString() };
}

/** Keeps only the newest `keep` documents of a kind on a card. */
export async function pruneDocuments(ctx: CrmContext, appId: string, kind: string, keep: number) {
    const rows = await query<any>("SELECT id FROM career_documents WHERE workspace_id = ? AND user_id = ? AND application_id = ? AND kind = ? ORDER BY created_at DESC, id DESC LIMIT 50", [...own(ctx), appId, kind]);
    const drop = rows.slice(keep).map((r) => String(r.id));
    if (drop.length) await execute(`DELETE FROM career_documents WHERE workspace_id = ? AND user_id = ? AND id IN (${drop.map(() => "?").join(",")})`, [...own(ctx), ...drop]);
}

/** The newest document of each kind for an application (or for the profile when appId is null). */
export async function latestDocuments(ctx: CrmContext, appId: string | null): Promise<Record<string, CareerDocument>> {
    const rows = await query<any>(
        `SELECT * FROM career_documents WHERE workspace_id = ? AND user_id = ? AND ${appId ? "application_id = ?" : "application_id IS NULL"} ORDER BY created_at DESC LIMIT 40`,
        [...own(ctx), ...(appId ? [appId] : [])],
    );
    const out: Record<string, CareerDocument> = {};
    for (const r of rows) if (!out[r.kind]) out[r.kind] = { id: String(r.id), kind: r.kind, application_id: r.application_id ?? null, body: json(r.body_json, {}), created_at: iso(r.created_at) ?? "" };
    return out;
}

export async function applicationDetail(ctx: CrmContext, id: string) {
    const r = await appRow(ctx, id);
    const [app] = await decorate(ctx, [r]);
    const { job, description, company_about } = await jobFactsOf(ctx, r);
    const events = await query<any>("SELECT * FROM career_application_events WHERE application_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100", [id, ...own(ctx)]);
    return {
        application: app,
        job: job ? { ...(await jobView(ctx, job)), description } : null,
        description,
        company_about,
        events: events.map((e) => ({ id: String(e.id), kind: e.kind, from_stage: e.from_stage ?? null, to_stage: e.to_stage ?? null, body: e.body ?? null, created_at: iso(e.created_at) })),
        contacts: await listContacts(ctx, id),
        documents: await latestDocuments(ctx, id),
    };
}

// ---- home ----------------------------------------------------------------------------------------------------------------------------------

export async function homeSummary(ctx: CrmContext, now = new Date()) {
    const { items, counts, total } = await listApplications(ctx);
    const due = items.filter((a) => a.reminder_due).sort((a, b) => String(a.reminder_at).localeCompare(String(b.reminder_at))).slice(0, 8);
    const upcoming = items
        .filter((a) => a.reminder_at && !a.reminder_due && ACTIVE.includes(a.stage))
        .sort((a, b) => String(a.reminder_at).localeCompare(String(b.reminder_at)))
        .slice(0, 5);
    const interviews = items.filter((a) => a.stage === "interview").slice(0, 5);
    const profile = profileOf(await profileRow(ctx));
    const searches = await listSearches(ctx);
    const inbox = await alertInbox(ctx, 5);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    const appliedThisWeek = items.filter((a) => a.applied_at && new Date(a.applied_at).getTime() >= weekAgo.getTime() - 24 * 3600 * 1000).length;
    const responded = items.filter((a) => ["screening", "interview", "offer"].includes(a.stage)).length;
    const sent = items.filter((a) => a.stage !== "saved").length;
    return {
        counts, total, applied_this_week: appliedThisWeek, response_rate: sent ? Math.round((responded / sent) * 100) : null,
        due, upcoming, interviews, profile: completeness(profile), targets: profile.target_titles,
        searches: { total: searches.length, alerts_on: searches.filter((s) => s.alert_enabled).length },
        new_jobs: inbox,
    };
}

/** Rows the alerts need: searches with the alert on, oldest run first. Not scoped: the cron runs for everyone (the routes never call it). */
export async function dueAlertSearches(limit: number, now = new Date(), workspaceIds: string[] | null = null): Promise<any[]> {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    if (workspaceIds && !workspaceIds.length) return [];
    const only = workspaceIds ? `AND workspace_id IN (${workspaceIds.map(() => "?").join(",")})` : "";
    return query<any>(
        `SELECT * FROM career_saved_searches WHERE alert_enabled = 1 AND (alert_last_run_at IS NULL OR alert_last_run_at < ?) ${only} ORDER BY alert_last_run_at IS NULL DESC, alert_last_run_at ASC LIMIT ?`,
        [dayStart, ...(workspaceIds ?? []), limit],
    );
}

export async function recordAlertRun(id: string, status: string, fresh: number, now = new Date()) {
    await execute("UPDATE career_saved_searches SET alert_last_run_at = ?, alert_last_status = ?, alert_last_new = ? WHERE id = ?", [now, status, fresh, id]);
}
