/**
 * Agency mode: the talent pool (migration 121). One candidate database for the whole workspace: each person once (deduped by their LinkedIn identity,
 * the same key as recruit_candidates.profile_key), linked to every job they are in, with an owner and the last touch. A pool person goes into another
 * job in one press (the job's own add path, so the job's list, the per-job dedupe and the fit check are the same as a search save). No LinkedIn call.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { CrmError, assertMember, isAdmin, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { requireAgency } from "./clients.service.js";
import { addCandidates } from "./jobs.service.js";
import { syncPoolFromCandidates } from "./pool-core.js";
import { viewStage, type AnyStage } from "./agency-stages.js";
import type { CandidateProfile } from "./profile.js";

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const marks = (xs: unknown[]) => xs.map(() => "?").join(",");
const parse = <T>(raw: unknown, fallback: T): T => {
    if (!raw) return fallback;
    try {
        return (typeof raw === "string" ? JSON.parse(raw) : raw) ?? fallback;
    } catch {
        return fallback;
    }
};

export interface PoolPerson {
    id: string;
    name: string;
    headline: string | null;
    location: string | null;
    current_title: string | null;
    current_company: string | null;
    profile_url: string | null;
    picture_url: string | null;
    open_to_work: boolean;
    skills: string[];
    owner_id: string | null;
    last_touched_at: string | null;
    last_touched_by: string | null;
    jobs: Array<{ job_id: string; title: string; stage: AnyStage; candidate_id: string }>;
    created_at: string | null;
}

export interface PoolFilters { q?: string; owner_id?: string; in_jobs?: "any" | "none" | "some"; open_to_work?: boolean; not_in_job?: string; limit?: number; offset?: number }

function personView(r: any, jobs: PoolPerson["jobs"]): PoolPerson {
    const p = parse<Partial<CandidateProfile> | null>(r.profile_json, null);
    return {
        id: String(r.id),
        name: String(r.name),
        headline: r.headline ?? null,
        location: r.location ?? null,
        current_title: r.current_title ?? null,
        current_company: r.current_company ?? null,
        profile_url: r.profile_url ?? null,
        picture_url: r.picture_url ?? null,
        open_to_work: !!Number(r.open_to_work),
        skills: Array.isArray(p?.skills) ? p!.skills!.slice(0, 20) : [],
        owner_id: r.owner_id ?? null,
        last_touched_at: iso(r.last_touched_at),
        last_touched_by: r.last_touched_by ?? null,
        jobs,
        created_at: iso(r.created_at),
    };
}

/** The jobs each person is in (recruit tables share a collation, so one JOIN between them is fine; `leads` is never joined). */
async function jobsOf(ctx: CrmContext, keys: string[]): Promise<Map<string, PoolPerson["jobs"]>> {
    const out = new Map<string, PoolPerson["jobs"]>();
    for (let i = 0; i < keys.length; i += 500) {
        const part = keys.slice(i, i + 500);
        if (!part.length) break;
        const rows = await query<any>(
            `SELECT c.id, c.profile_key, c.job_id, c.stage, j.title FROM recruit_candidates c JOIN recruit_jobs j ON j.id = c.job_id AND j.workspace_id = c.workspace_id
             WHERE c.workspace_id = ? AND c.profile_key IN (${marks(part)}) ORDER BY c.created_at DESC LIMIT 5000`,
            [ctx.workspaceId, ...part],
        );
        for (const r of rows) {
            const list = out.get(String(r.profile_key)) ?? [];
            list.push({ job_id: String(r.job_id), title: String(r.title), stage: viewStage(r.stage, "agency"), candidate_id: String(r.id) });
            out.set(String(r.profile_key), list);
        }
    }
    return out;
}

/** The pool, searched and filtered (name, headline, company, location, skills), newest touch first, paged (at most 100 a page). */
export async function listPool(ctx: CrmContext, f: PoolFilters = {}) {
    await requireAgency(ctx);
    const w = ["workspace_id = ?"];
    const p: any[] = [ctx.workspaceId];
    if (f.owner_id) { w.push("owner_id = ?"); p.push(f.owner_id); }
    if (f.open_to_work) w.push("open_to_work = 1");
    if (f.q) {
        const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        w.push("(name LIKE ? OR headline LIKE ? OR current_company LIKE ? OR current_title LIKE ? OR location LIKE ? OR profile_json LIKE ?)");
        p.push(like, like, like, like, like, like);
    }
    if (f.in_jobs === "none" || f.in_jobs === "some") {
        w.push(`profile_key ${f.in_jobs === "none" ? "NOT IN" : "IN"} (SELECT profile_key FROM recruit_candidates WHERE workspace_id = ?)`);
        p.push(ctx.workspaceId);
    }
    const limit = Math.min(Math.max(f.limit ?? 50, 1), 100);
    const offset = Math.max(f.offset ?? 0, 0);
    const total = Number((await queryOne<any>(`SELECT COUNT(*) AS n FROM recruit_people WHERE ${w.join(" AND ")}`, p))?.n ?? 0);
    const rows = await query<any>(`SELECT * FROM recruit_people WHERE ${w.join(" AND ")} ORDER BY COALESCE(last_touched_at, created_at) DESC, id ASC LIMIT ${limit} OFFSET ${offset}`, p);
    const jobs = await jobsOf(ctx, rows.map((r: any) => String(r.profile_key)));
    let items = rows.map((r: any) => personView(r, jobs.get(String(r.profile_key)) ?? []));
    if (f.not_in_job) items = items.map((x: PoolPerson) => ({ ...x, in_job: x.jobs.some((j) => j.job_id === f.not_in_job) }));
    return { items, total, next_offset: offset + limit < total ? offset + limit : null };
}

async function loadPerson(ctx: CrmContext, id: string) {
    const row = await queryOne<any>("SELECT * FROM recruit_people WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    if (!row) throw notFound("Person");
    return row;
}

export async function getPoolPerson(ctx: CrmContext, id: string): Promise<PoolPerson> {
    await requireAgency(ctx);
    const row = await loadPerson(ctx, id);
    const jobs = await jobsOf(ctx, [String(row.profile_key)]);
    return personView(row, jobs.get(String(row.profile_key)) ?? []);
}

/** The person by LinkedIn identity, for a candidate (the drawer's owner line). Null when they are not in the pool. */
export async function poolPersonOfCandidate(ctx: CrmContext, candidateId: string): Promise<PoolPerson | null> {
    const c = await queryOne<any>("SELECT profile_key FROM recruit_candidates WHERE id = ? AND workspace_id = ? LIMIT 1", [candidateId, ctx.workspaceId]);
    if (!c) throw notFound("Candidate");
    const row = await queryOne<any>("SELECT * FROM recruit_people WHERE workspace_id = ? AND profile_key = ? LIMIT 1", [ctx.workspaceId, c.profile_key]);
    if (!row) return null;
    return personView(row, (await jobsOf(ctx, [String(row.profile_key)])).get(String(row.profile_key)) ?? []);
}

/** The stored profile again in the shape the job's add path reads (positions carry { year, month } dates). */
export function profileForAdd(row: any): Record<string, unknown> {
    const p = parse<CandidateProfile | null>(row.profile_json, null);
    const ym = (i: number | null) => (i === null || i === undefined ? null : { year: Math.floor(i / 12), month: (i % 12) + 1 });
    return {
        ...(p ?? {}),
        provider_id: row.profile_id ?? p?.profile_id ?? null,
        public_identifier: row.public_id ?? p?.public_id ?? null,
        name: row.name,
        headline: row.headline ?? p?.headline ?? null,
        location: row.location ?? p?.location ?? null,
        current_company: row.current_company ?? p?.current_company ?? null,
        current_title: row.current_title ?? p?.current_title ?? null,
        profile_url: row.profile_url ?? p?.profile_url ?? null,
        profile_picture_url: row.picture_url ?? p?.picture_url ?? null,
        open_to_work: !!Number(row.open_to_work),
        years_of_experience: p?.years_reported ?? undefined,
        positions: (p?.positions ?? []).map((x) => ({ title: x.title, company: x.company, start: ym(x.start), end: ym(x.end), current: x.current, description: x.description })),
    };
}

/** One press: pool people into a job (up to 100). People already in the job are skipped; the answer warns about people a colleague owns. */
export async function addPoolPeopleToJob(ctx: CrmContext, jobId: string, personIds: string[], log?: any) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const ids = [...new Set(personIds.map(String))].slice(0, 100);
    if (!ids.length) throw new CrmError(400, "invalid_request", "Choose at least one person");
    const rows = await query<any>(`SELECT * FROM recruit_people WHERE workspace_id = ? AND id IN (${marks(ids)})`, [ctx.workspaceId, ...ids]);
    if (!rows.length) throw notFound("Person");
    const res = await addCandidates(ctx, jobId, rows.map(profileForAdd), "talent_pool", log);
    return { ...res, not_found: ids.length - rows.length };
}

/** Gives a pool person to another member: their owner or a workspace owner/admin only. */
export async function reassignPoolPerson(ctx: CrmContext, id: string, ownerId: string | null) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const row = await loadPerson(ctx, id);
    if (!(isAdmin(ctx) || !row.owner_id || row.owner_id === ctx.userId)) throw new CrmError(403, "forbidden", "Only this person's owner or a workspace admin can give them to someone else");
    if (ownerId) await assertMember(ctx.workspaceId, ownerId);
    await execute("UPDATE recruit_people SET owner_id = ?, last_touched_at = NOW(3), last_touched_by = ? WHERE id = ? AND workspace_id = ?", [ownerId || null, ctx.userId, id, ctx.workspaceId]);
    return getPoolPerson(ctx, id);
}

/** Fills the pool from the jobs again (the same as turning agency mode on). Members and up. */
export async function syncPool(ctx: CrmContext) {
    requireWrite(ctx);
    await requireAgency(ctx);
    return { added: await syncPoolFromCandidates(ctx) };
}
