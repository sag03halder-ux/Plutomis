import crypto from "node:crypto";
import { spendToday, usedToday } from "../../lib/linkedin-usage.js";
import { execute, query, queryOne } from "@plutomis/db";
import { unipileFetch } from "../../lib/unipile.js";
import { classifyUnipileError, LinkedInBudgetExhausted } from "../../lib/linkedin-limits.js";
import { parsePostedAt } from "../../lib/buying-signals.js";
import { suggestBroadening } from "../../lib/icp-suggestions.js";
import { evidenceEnabled, getCompanyEvidence } from "./company-evidence.service.js";
import { icpSources, parseIcp, type RelaxLevel } from "../../lib/icp.js";
import { findActiveSuppression } from "../bot/suppression.service.js";
import { findChampionLeads, findPostLeads, normalizeCompany, type MemberSourceDeps, type MemberSourceStats, type WatchedPerson } from "./member-sources.engine.js";
import { getCompanyProfile } from "./company-profile.service.js";
import { getSiteTechnologies } from "./site-technologies.service.js";
import { getRevenueBracket } from "./company-revenue.service.js";
import { recordSightings } from "../job-title-sightings.service.js";
import { findDailyLeads, newRunStats, type DailyLeadsDeps, type DailyLeadsLimits, type JobDetail, type ProposedLead, type RunStats } from "./daily-leads.engine.js";

export const ICP_DAILY_SHEET_TYPE = "icp_daily";
/** A company a sheet already looked at is not looked at again for this long. */
const KNOWN_COMPANY_DAYS = 30;
/** A run that never reported back is treated as dead after this long. */
const STALE_LOCK_MINUTES = 30;
/** Stop delivering while this many times the daily target is still waiting unreviewed in the sheet. */
const BACKLOG_FACTOR = 3;
const SEARCH_TIMEOUT_MS = 20000;
const IN_CHUNK = 200;
/** The same person is not given to another workspace for this many days. */
const COOLDOWN_DAYS = 14;
/** What the daily leads feature may spend through one LinkedIn account in a UTC day, across every sheet. One full run uses about 70, and a sheet may run several times a day until it has its leads. */
export const accountCallCap = () => {
    const n = Number(process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 450;
};
const today = () => new Date().toISOString().slice(0, 10);

/** The stored result of a sheet's last run (a JSON string or an object), or null. */
export function parseRunStats(raw: unknown): Record<string, any> | null {
    if (!raw) return null;
    try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        return v && typeof v === "object" ? (v as Record<string, any>) : null;
    } catch {
        return null;
    }
}

/**
 * How far the company filters are loosened for the next run of the day: one step further after a run that fell short mainly because companies were
 * dropped for their industry or size, never further than level 2, and back to the ICP as written on a new UTC day.
 */
export function nextRelaxLevel(stats: { companies_looked_up?: number; companies_from_cache?: number; skipped_industry?: number; skipped_headcount?: number; stopped?: string }, level: RelaxLevel, reached: boolean): RelaxLevel {
    if (reached || (stats.stopped !== "budget" && stats.stopped !== "no_more_jobs")) return level;
    const evaluated = Number(stats.companies_looked_up ?? 0) + Number(stats.companies_from_cache ?? 0);
    const dropped = Number(stats.skipped_industry ?? 0) + Number(stats.skipped_headcount ?? 0);
    if (evaluated === 0 || dropped < Math.max(3, evaluated * 0.5)) return level;
    return Math.min(2, level + 1) as RelaxLevel;
}

export type RunStatus = "ok" | "target_met" | "not_found" | "wrong_type" | "invalid_icp" | "no_account" | "already_running" | "backlog" | "account_budget";

export interface RunOutcome {
    status: RunStatus;
    stats?: RunStats;
    /** Dry run: the leads that would be added. A real run: the ones that were. */
    leads?: Array<Pick<ProposedLead, "name" | "headline" | "location" | "signal_summary" | "revenue_label" | "intent_level"> & { company: string | null; headcount: number | null; technologies: string[]; site_technologies: string[]; signals: string[]; evidence: string[] }>;
    /** Plain-language hints when fewer leads than the target were found. */
    suggestions?: string[];
    inserted?: number;
    dry_run: boolean;
}

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Counts one LinkedIn call against the account's daily cap, and refuses it once the cap is used up. Shared with the Career suite (services/career/linkedin.ts): one budget per account. */
export async function spendCall(unipileAccountId: string): Promise<void> {
    // counted under the account's internal id, so removing and re-adding the account (a new Unipile id) cannot reset it (lib/linkedin-usage.ts)
    if ((await spendToday(unipileAccountId, "shared")) > accountCallCap()) throw new LinkedInBudgetExhausted();
}

/** One LinkedIn search through Unipile, counted on the account's daily call budget. */
async function searchLinkedIn(unipileAccountId: string, body: Record<string, unknown>, cursor: string | null, limit = 10): Promise<any> {
    await spendCall(unipileAccountId);
    const params = new URLSearchParams({ account_id: unipileAccountId, limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    try {
        return await unipileFetch(`/api/v1/linkedin/search?${params.toString()}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
        });
    } catch (err) {
        throw classifyUnipileError(err);
    }
}

function realDeps(sheet: any, unipileAccountId: string, hasSalesNavigator: boolean, dryRun: boolean, log?: any): DailyLeadsDeps {
    const search = (body: Record<string, unknown>, cursor: string | null, limit = 10) => searchLinkedIn(unipileAccountId, body, cursor, limit);
    return {
        onError: (err, step) => log?.warn?.({ sheet_id: sheet.id, step, err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, "[DAILY_LEADS] step failed"),
        now: () => new Date(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        searchJobs: async (keywords, cursor) => {
            const res = await search({ api: "classic", category: "jobs", keywords }, cursor);
            // the titles that companies post are what the job roles list is built from (best effort, never blocks the run)
            void recordSightings((Array.isArray(res?.items) ? res.items : []).map((j: any) => ({ title: j?.title, companyRef: j?.company?.id })), "linkedin");
            return { items: Array.isArray(res?.items) ? res.items : [], cursor: typeof res?.cursor === "string" && res.cursor ? res.cursor : null };
        },
        getCompany: (companyId) => getCompanyProfile(companyId, unipileAccountId, () => spendCall(unipileAccountId)),
        getJob: async (jobId): Promise<JobDetail | null> => {
            await spendCall(unipileAccountId);
            try {
                const job = await unipileFetch(`/api/v1/linkedin/jobs/${encodeURIComponent(jobId)}?account_id=${encodeURIComponent(unipileAccountId)}`, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
                return {
                    description: typeof job?.description === "string" ? job.description : null,
                    applicants: typeof job?.applicants_counter === "number" ? job.applicants_counter : null,
                    publishedAt: parsePostedAt(job?.published_at),
                };
            } catch (err) {
                throw classifyUnipileError(err);
            }
        },
        recentlyDelivered: async (ids) => {
            const out = new Set<string>();
            const since = new Date(Date.now() - COOLDOWN_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
            for (const part of chunks(ids, IN_CHUNK)) {
                const rows = (await query(
                    `SELECT DISTINCT profile_id FROM leads WHERE workspace_id <> ? AND daily_batch_date IS NOT NULL AND daily_batch_date >= ? AND profile_id IN (${part.map(() => "?").join(",")})`,
                    [sheet.workspace_id, since, ...part],
                )) as any[];
                for (const r of rows) out.add(String(r.profile_id));
            }
            return out;
        },
        ...(evidenceEnabled() ? { getEvidence: (company: any) => getCompanyEvidence(company) } : {}),
        getSiteTechnologies: (company: any) => getSiteTechnologies(company),
        ...(hasSalesNavigator ? { getRevenueBracket: (company: any) => getRevenueBracket(company, (body) => search(body, null, 25)) } : {}),
        searchPeople: async (companyId, q) => {
            const res = await search({ api: "classic", category: "people", keywords: q, company: [companyId] }, null);
            return Array.isArray(res?.items) ? res.items : [];
        },
        knownCompanies: async (ids) => {
            const known = new Map<string, string>();
            for (const part of chunks(ids, IN_CHUNK)) {
                const rows = (await query(
                    `SELECT company_id, outcome FROM daily_lead_companies WHERE lead_sheet_id = ? AND checked_at > ? AND company_id IN (${part.map(() => "?").join(",")})`,
                    [sheet.id, new Date(Date.now() - KNOWN_COMPANY_DAYS * 24 * 60 * 60 * 1000), ...part],
                )) as any[];
                for (const r of rows) known.set(String(r.company_id), String(r.outcome));
            }
            return known;
        },
        // a dry run must leave no trace, so the same companies can be checked again for real
        recordCompany: async (companyId, outcome) => {
            if (dryRun) return;
            await execute(
                `INSERT INTO daily_lead_companies (lead_sheet_id, company_id, outcome, checked_at) VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE outcome = VALUES(outcome), checked_at = VALUES(checked_at)`,
                [sheet.id, companyId, outcome, new Date()],
            );
        },
        existingProfileIds: async (ids) => {
            const existing = new Set<string>();
            for (const part of chunks(ids, IN_CHUNK)) {
                const rows = (await query(`SELECT profile_id FROM leads WHERE workspace_id = ? AND profile_id IN (${part.map(() => "?").join(",")})`, [sheet.workspace_id, ...part])) as any[];
                for (const r of rows) existing.add(String(r.profile_id));
            }
            return existing;
        },
    };
}

/** Champions: someone in a live sequence or conversation is left alone (the last change on their lead is newer than this). */
const WATCH_QUIET_DAYS = 30;
const ACTIVE_STATUSES = ["initialized", "viewing_profile", "profile_viewed", "connection_sent", "sending_connection", "sending_message", "reacting_to_post", "endorsing_skill"];

/**
 * Champions: the people of the workspace who know you (they replied, or accepted), latest lead per person. Left out: anyone already on this
 * sheet, anyone with an active or recent sequence or conversation, and anyone a person ignored. Plain lookups, no JOIN (collations differ
 * between tables). Nobody is viewed: their headlines come from the connections list.
 */
export async function championWatchList(sheet: { id: string; workspace_id: string }, limit = 5000, now = new Date()): Promise<WatchedPerson[]> {
    const rows = (await query(
        `SELECT profile_id, name, company_id, current_company, status, updated_at FROM leads
          WHERE workspace_id = ? AND profile_id IS NOT NULL AND profile_id <> '' AND status IN ('replied', 'accepted', 'messaged', 'completed')
          ORDER BY updated_at DESC LIMIT 20000`,
        [sheet.workspace_id],
    )) as any[];
    const quietSince = now.getTime() - WATCH_QUIET_DAYS * 86_400_000;
    const latest = new Map<string, any>();
    const busy = new Set<string>();
    for (const r of rows) {
        const id = String(r.profile_id);
        const updated = r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (updated > quietSince) busy.add(id); // a live follow-up sequence or conversation
        if (!latest.has(id)) latest.set(id, r);
    }
    const ids = [...latest.keys()].filter((id) => !busy.has(id));
    if (ids.length === 0) return [];
    const excluded = new Set<string>();
    for (const part of chunks(ids, IN_CHUNK)) {
        const other = (await query(
            `SELECT profile_id FROM leads WHERE workspace_id = ? AND profile_id IN (${part.map(() => "?").join(",")})
               AND (lead_sheet_id = ? OR status = 'ignored' OR status IN (${ACTIVE_STATUSES.map(() => "?").join(",")}))`,
            [sheet.workspace_id, ...part, sheet.id, ...ACTIVE_STATUSES],
        )) as any[];
        for (const r of other) excluded.add(String(r.profile_id));
    }
    return ids
        .filter((id) => !excluded.has(id))
        .slice(0, limit)
        .map((id) => {
            const r = latest.get(id);
            return { profile_id: id, name: String(r.name ?? ""), known_company_id: r.company_id ? String(r.company_id) : null, known_company: r.current_company ? String(r.current_company) : null, relation: r.status === "replied" ? "replied" : "accepted" };
        });
}

/** Champions: the headline seen last time, per person of the workspace. */
export async function lastChampionHeadlines(workspaceId: string, ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const part of chunks(ids, IN_CHUNK)) {
        const rows = (await query(`SELECT profile_id, last_headline FROM daily_lead_watch WHERE workspace_id = ? AND last_headline IS NOT NULL AND profile_id IN (${part.map(() => "?").join(",")})`, [workspaceId, ...part])) as any[];
        for (const r of rows) out.set(String(r.profile_id), String(r.last_headline));
    }
    return out;
}

/** Champions: remember the headline seen now. */
export async function recordChampionHeadline(workspaceId: string, profileId: string, headline: string): Promise<void> {
    await execute(
        `INSERT INTO daily_lead_watch (workspace_id, profile_id, last_headline, checked_at) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE last_headline = VALUES(last_headline), checked_at = VALUES(checked_at)`,
        [workspaceId, profileId, headline.slice(0, 500), new Date()],
    );
}

/** LinkedIn and database calls of the posts and champions sources. None of them views a profile. */
function memberDeps(sheet: any, unipileAccountId: string, dryRun: boolean, daily: DailyLeadsDeps, log?: any): MemberSourceDeps {
    return {
        now: daily.now,
        sleep: daily.sleep,
        onError: (err, step) => log?.warn?.({ sheet_id: sheet.id, step, err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, "[DAILY_LEADS] source step failed"),
        searchPosts: async (keywords, cursor) => {
            const res = await searchLinkedIn(unipileAccountId, { api: "classic", category: "posts", keywords, sort_by: "date", date_posted: "past_week" }, cursor, 25);
            return { items: Array.isArray(res?.items) ? res.items : [], cursor: typeof res?.cursor === "string" && res.cursor ? res.cursor : null };
        },
        // a company search (nobody is notified) and only an exact name match counts: "Shipday", not "Shipday Logistics"
        findCompanyByName: async (name) => {
            const res = await searchLinkedIn(unipileAccountId, { api: "classic", category: "companies", keywords: name }, null, 5);
            const want = normalizeCompany(name);
            const hit = (Array.isArray(res?.items) ? res.items : []).find((c: any) => c?.id && normalizeCompany(c?.name) === want);
            if (!hit) return { profile: null, searched: true };
            const { profile } = await daily.getCompany(String(hit.id));
            return { profile, searched: true };
        },
        existingProfileIds: daily.existingProfileIds,
        recentlyDelivered: daily.recentlyDelivered,
        suppressed: async (ids) => {
            const out = new Set<string>();
            for (const id of ids) if (await findActiveSuppression(sheet.workspace_id, { providerId: id })) out.add(id);
            return out;
        },
        connections: async (cursor) => {
            await spendCall(unipileAccountId);
            const params = new URLSearchParams({ account_id: unipileAccountId, limit: "1000" });
            if (cursor) params.set("cursor", cursor);
            try {
                const res = await unipileFetch(`/api/v1/users/relations?${params.toString()}`, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
                return { items: Array.isArray(res?.items) ? res.items : [], cursor: typeof res?.cursor === "string" && res.cursor ? res.cursor : null };
            } catch (err) {
                throw classifyUnipileError(err);
            }
        },
        knownPeople: () => championWatchList(sheet),
        lastHeadlines: (ids) => lastChampionHeadlines(sheet.workspace_id, ids),
        // a dry run leaves no trace, so the next real run still sees the change
        recordHeadline: async (profileId, headline) => {
            if (!dryRun) await recordChampionHeadline(sheet.workspace_id, profileId, headline);
        },
    };
}

async function insertLeads(sheet: any, leads: ProposedLead[], batchDate: string): Promise<number> {
    let inserted = 0;
    for (const l of leads) {
        try {
            const now = new Date();
            await execute(
                `INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, member_urn, name, first_name, last_name, profile_url, profile_picture_url,
                   location, headline, occupation, current_company, shared_connections_count, status, has_connection_note, created_at, updated_at,
                   company_id, company_website, primary_domain, primary_domain_source, company_headcount, company_industry, company_revenue_label,
                   company_revenue_source, signal_summary, signal_job_title, signal_job_url, daily_batch_date,
                   company_technologies, intent_signals, intent_level, company_evidence, connection_status)
                 VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', false, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    crypto.randomUUID(), sheet.id, sheet.workspace_id, l.profile_id, l.member_urn, l.name, l.first_name, l.last_name, l.profile_url, l.profile_picture_url,
                    l.location, l.headline, l.headline, l.company.name, l.shared_connections_count, now, now,
                    l.company.company_id, l.company.website, l.company.domain, l.company.domain ? "company" : null, l.company.employee_count, l.company.industry,
                    l.revenue_label, l.revenue_source, l.signal_summary, l.signal_job_title, l.signal_job_url, batchDate,
                    l.technologies.length ? JSON.stringify(l.technologies) : null, l.intent_signals.length ? JSON.stringify(l.intent_signals) : null, l.intent_level,
                    l.evidence.length ? JSON.stringify(l.evidence) : null,
                    // already a connection (a champion, or a post author you know): initialize-leads starts them at the follow-up, no request
                    l.connected ? "connected" : null,
                ],
            );
            inserted++;
        } catch {
            // a lead that cannot be stored is skipped; the rest of the batch still counts
        }
    }
    return inserted;
}

/**
 * One run of the daily leads funnel for one sheet. A dry run does everything except write: nothing is inserted, no company is marked
 * as checked, and the sheet is untouched, so it can be repeated. `respectBacklog` (the daily job) skips a sheet whose earlier leads
 * are still waiting unreviewed.
 */
export async function runDailyLeadsForSheet(
    sheetId: string,
    opts: { dryRun?: boolean; workspaceId?: string; respectBacklog?: boolean; limits?: Partial<DailyLeadsLimits>; log?: any } = {},
): Promise<RunOutcome> {
    const dryRun = !!opts.dryRun;
    const sheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ? LIMIT 1", [sheetId]);
    if (!sheet || (opts.workspaceId && sheet.workspace_id !== opts.workspaceId)) return { status: "not_found", dry_run: dryRun };
    if (sheet.type !== ICP_DAILY_SHEET_TYPE) return { status: "wrong_type", dry_run: dryRun };
    const icp = parseIcp(sheet.icp_config);
    if (!icp) return { status: "invalid_icp", dry_run: dryRun };

    let accountIds: string[] = [];
    try { accountIds = JSON.parse(sheet.linkedin_account_ids || "[]"); } catch { /* none */ }
    const dbAccountId = sheet.linkedin_account_id || accountIds[0];
    const account = dbAccountId ? await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [dbAccountId]) : null;
    if (!account?.account_id || (account.status && account.status !== "active")) return { status: "no_account", dry_run: dryRun };

    if (opts.respectBacklog) {
        const waiting = await queryOne("SELECT COUNT(*) AS n FROM leads WHERE lead_sheet_id = ? AND status = 'pending'", [sheet.id]);
        if (Number(waiting?.n ?? 0) >= icp.daily_target * BACKLOG_FACTOR) return { status: "backlog", dry_run: dryRun };
    }

    // an account that has already used its calls for today does not start a run
    if ((await usedToday(account.id ?? account.account_id, "shared")) >= accountCallCap()) return { status: "account_budget", dry_run: dryRun };

    const lock: any = await execute(
        `UPDATE lead_sheets SET icp_run_state = 'running', icp_run_started_at = ? WHERE id = ?
           AND (icp_run_state IS NULL OR icp_run_state <> 'running' OR icp_run_started_at < ?)`,
        [new Date(), sheet.id, new Date(Date.now() - STALE_LOCK_MINUTES * 60 * 1000)],
    );
    if (!lock?.affectedRows) return { status: "already_running", dry_run: dryRun };

    try {
        const day = today();
        const prev = parseRunStats(sheet.icp_last_run_stats);
        const sameDay = prev?.day === day;
        const addedBefore = Number((await queryOne("SELECT COUNT(*) AS n FROM leads WHERE lead_sheet_id = ? AND daily_batch_date = ?", [sheet.id, day]))?.n ?? 0);
        // the daily job only has to make up what earlier runs of the day missed; a person pressing "Add today's leads" gets a full run
        const need = opts.respectBacklog ? icp.daily_target - addedBefore : icp.daily_target;
        if (need <= 0) return { status: "target_met", dry_run: dryRun };
        const relax: RelaxLevel = sameDay && [0, 1, 2].includes(Number(prev?.next_relax_level)) ? (Number(prev?.next_relax_level) as RelaxLevel) : 0;
        const daily = realDeps(sheet, account.account_id, account.linkedin_account_type === "sales_navigator", dryRun, opts.log);
        // the sources fill the day's target warmest first: champions, then people who posted about the problem, then hiring for the rest.
        // Each source's leads are stored before the next one runs, so the next one sees them as already in the workspace.
        const sources = icpSources(icp);
        const leads: ProposedLead[] = [];
        const sourceStats: Record<string, MemberSourceStats | RunStats> = {};
        let inserted = 0;
        let stats: RunStats = newRunStats(0, relax);
        for (const source of sources) {
            const left = need - (dryRun ? leads.length : inserted);
            if (left <= 0) break;
            // the job runs every 15 minutes until the day's target is met: the new sources do one pass a day, so a short day does not
            // search again and again (a person pressing "Add today's leads" or Preview still gets a pass)
            if (source !== "hiring" && opts.respectBacklog && sameDay && prev?.sources?.[source]) { sourceStats[source] = prev.sources[source]; continue; }
            const found = source === "hiring"
                ? await findDailyLeads({ icp, deps: daily, limits: opts.limits, target: left, relax })
                : await (source === "posts" ? findPostLeads : findChampionLeads)({ icp, deps: memberDeps(sheet, account.account_id, dryRun, daily, opts.log), target: left });
            if (source === "hiring") stats = found.stats as RunStats;
            sourceStats[source] = found.stats;
            leads.push(...found.leads);
            if (!dryRun) inserted += await insertLeads(sheet, found.leads, day);
            // a rate limit or a used-up account budget ends the day's run for every source
            if (["rate_limited", "account_budget"].includes(String(found.stats.stopped))) break;
        }
        // the hiring source did not run today (switched off, or the other sources met the target): nothing to loosen, nothing exhausted
        if (!sourceStats.hiring) stats = { ...stats, stopped: "target" };
        const added = () => (dryRun ? leads.length : inserted);
        if (!dryRun) {
            const dayAdded = addedBefore + inserted;
            const reached = dayAdded >= icp.daily_target;
            const next = nextRelaxLevel(stats, relax, reached);
            const exhausted = !reached && stats.stopped === "no_more_jobs" && next === relax && relax >= 2;
            await execute(
                "UPDATE lead_sheets SET lead_count = COALESCE(lead_count, 0) + ?, icp_last_run_at = ?, icp_last_run_stats = ?, updated_at = ? WHERE id = ?",
                [inserted, new Date(), JSON.stringify({
                    ...stats, added: inserted, suggestions: suggestBroadening({ ...stats, added: inserted }, icp), sources: sourceStats,
                    day, day_added: dayAdded, day_target: icp.daily_target, runs_today: (sameDay ? Number(prev?.runs_today ?? 0) : 0) + 1, next_relax_level: next, exhausted,
                }), new Date(), sheet.id],
            );
        }
        const suggestions = suggestBroadening({ ...stats, added: added() }, icp);
        opts.log?.info?.({ sheet_id: sheet.id, dry_run: dryRun, inserted, stats }, "[DAILY_LEADS] run finished");
        return {
            status: "ok",
            dry_run: dryRun,
            stats: { ...stats, added: added(), sources: sourceStats } as any,
            suggestions,
            inserted,
            leads: leads.map((l) => ({
                name: l.name, headline: l.headline, location: l.location, signal_summary: l.signal_summary, revenue_label: l.revenue_label, intent_level: l.intent_level,
                company: l.company.name, headcount: l.company.employee_count,
                technologies: l.technologies.filter((t) => t.via !== "website").map((t) => t.name), site_technologies: l.technologies.filter((t) => t.via === "website").map((t) => t.name), signals: l.intent_signals.map((x) => x.label), evidence: l.evidence.map((e) => e.text),
            })),
        };
    } finally {
        await execute("UPDATE lead_sheets SET icp_run_state = 'idle' WHERE id = ?", [sheet.id]);
    }
}
