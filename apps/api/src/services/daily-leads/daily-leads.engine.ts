/**
 * The daily leads funnel: jobs that match the ICP -> the companies behind them -> a headcount and industry filter -> decision makers
 * at the companies that pass -> leads that carry their company signals. It keeps pulling jobs until the daily target is met or a budget
 * runs out. Companies drop out at every step, which is why it pulls more jobs than leads.
 *
 * All outside work (LinkedIn, the database) is passed in as `deps`, so every branch is tested without a network. The caller decides
 * what to do with the leads (insert them, or only show them in a dry run).
 */
import { decisionMakerQuery, icpMismatch, relaxIcp, type Icp, type RelaxLevel } from "../../lib/icp.js";
import { decisionMakerFit } from "../../lib/decision-maker-fit.js";
import { LinkedInBudgetExhausted, LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { resolveRevenue, revenueLabel } from "../../lib/revenue-estimate.js";
import { buyingSignals, parsePostedAt, signalScore, type BuyingSignal } from "../../lib/buying-signals.js";
import { findTechnologies, type Technology } from "../../lib/technologies.js";
import type { Evidence } from "../../lib/company-evidence.js";
import type { CompanyProfile } from "./company-profile.service.js";

export interface JobItem {
    id?: string;
    title?: string;
    url?: string;
    location?: string;
    posted_at?: string;
    company?: { id?: string | number; name?: string } | string | null;
}

export interface PersonItem {
    id?: string;
    member_urn?: string;
    name?: string;
    headline?: string;
    location?: string;
    profile_url?: string;
    profile_picture_url?: string;
    shared_connections_count?: number;
}

export interface JobDetail {
    description: string | null;
    applicants: number | null;
    publishedAt: Date | null;
}

export interface DailyLeadsDeps {
    now(): Date;
    sleep(ms: number): Promise<void>;
    /** One page of LinkedIn jobs for a keyword. `cursor` is null for the first page and the previous page's cursor after that. */
    searchJobs(keywords: string, cursor: string | null): Promise<{ items: JobItem[]; cursor: string | null }>;
    /** Company facts, from the cache when possible. `fetched` is true when LinkedIn was asked. May throw LinkedInRateLimited. */
    getCompany(companyId: string): Promise<{ profile: CompanyProfile; fetched: boolean }>;
    searchPeople(companyId: string, query: string): Promise<PersonItem[]>;
    /** Called for every failure that is not a rate limit, so the reason is not lost. */
    onError?(err: unknown, step: "search_jobs" | "company" | "search_people" | "job" | "evidence" | "site" | "revenue"): void;
    /** Companies this sheet looked at in the last 30 days: company id -> outcome. */
    knownCompanies(companyIds: string[]): Promise<Map<string, string>>;
    recordCompany(companyId: string, outcome: string): Promise<void>;
    /** Profile ids that already exist as leads in the workspace. */
    existingProfileIds(profileIds: string[]): Promise<Set<string>>;
    /** Profile ids another workspace was given in the last two weeks, so the same person is not sent to several users at once. */
    recentlyDelivered?(profileIds: string[]): Promise<Set<string>>;
    /** The full job post, for the technologies it names and what it says about the hire. May throw LinkedInRateLimited. */
    getJob?(jobId: string): Promise<JobDetail | null>;
    /** Revenue and funding lines found by web search. Optional extra; must not throw for an ordinary failure. */
    getEvidence?(company: CompanyProfile): Promise<Evidence[]>;
    /** Technologies the company's own website loads. Optional extra; must not throw for an ordinary failure. `fetched` is true when a page was read. */
    getSiteTechnologies?(company: CompanyProfile): Promise<{ technologies: Technology[]; fetched: boolean }>;
    /** LinkedIn's own revenue bracket (millions of USD) through Sales Navigator, only given when the account has it. May throw LinkedInRateLimited. */
    getRevenueBracket?(company: CompanyProfile): Promise<{ bracket: { min: number; max: number } | null; fetched: boolean }>;
}

export interface DailyLeadsLimits {
    /** Pages of jobs per keyword. */
    maxJobPages: number;
    /** LinkedIn company lookups (cache hits are free). LinkedIn answered 429 after about 30 in a few minutes. */
    maxCompanyLookups: number;
    maxPeopleSearches: number;
    maxConsecutiveErrors: number;
    /** Job posts opened per run, each is one more LinkedIn call. */
    maxJobDetails: number;
    /** Company websites read per run (not LinkedIn calls, so a higher limit than the others). */
    maxSiteFetches: number;
    /** Sales Navigator revenue lookups per run, each is one more LinkedIn call. */
    maxBracketLookups: number;
    /** Pause after every call that reached LinkedIn. */
    pauseMs: number;
    /** Jobs older than this many days are skipped. */
    freshDays: number;
}

export const DEFAULT_LIMITS: DailyLeadsLimits = { maxJobPages: 6, maxCompanyLookups: 20, maxPeopleSearches: 25, maxConsecutiveErrors: 3, maxJobDetails: 14, maxSiteFetches: 25, maxBracketLookups: 14, pauseMs: 1500, freshDays: 14 };

export interface ProposedLead {
    profile_id: string;
    member_urn: string | null;
    name: string;
    first_name: string;
    last_name: string;
    profile_url: string | null;
    profile_picture_url: string | null;
    location: string | null;
    headline: string | null;
    shared_connections_count: number;
    company: CompanyProfile;
    revenue_label: string;
    revenue_source: "estimate" | "linkedin" | null;
    signal_summary: string;
    signal_job_title: string | null;
    signal_job_url: string | null;
    technologies: Technology[];
    intent_signals: BuyingSignal[];
    intent_level: "high" | "medium" | "low";
    evidence: Evidence[];
    /** which daily source found the lead (hiring when absent) */
    source?: "hiring" | "posts" | "champions";
    /** already a 1st-degree connection of the account: no connection request is sent, the first message is a follow-up */
    connected?: boolean;
}

export interface RunStats {
    target: number;
    added: number;
    job_pages: number;
    jobs_seen: number;
    jobs_stale: number;
    companies_seen: number;
    companies_looked_up: number;
    companies_from_cache: number;
    skipped_known: number;
    skipped_headcount: number;
    skipped_industry: number;
    no_decision_maker: number;
    /** People who held a decision-maker title but were dropped: another function than the job, another company in the headline, looking for work, or a hidden profile. */
    skipped_wrong_person: number;
    people_searches: number;
    job_details: number;
    site_fetches: number;
    /** Sales Navigator revenue lookups made, and how many gave LinkedIn's own bracket. */
    bracket_lookups: number;
    bracket_hits: number;
    skipped_cooldown: number;
    errors: number;
    stopped: "target" | "no_more_jobs" | "budget" | "account_budget" | "rate_limited" | "errors";
    /** How far the industry and headcount filters were loosened in this run (0 = the ICP as written). */
    relax_level: RelaxLevel;
    /** Companies accepted only because of the loosened filters. */
    accepted_relaxed: number;
}

const OUTCOME = { delivered: "delivered", headcount: "skip_headcount", industry: "skip_industry", noDecisionMaker: "no_decision_maker" } as const;

function jobCompany(job: JobItem): { id: string; name: string | null } | null {
    const c = job.company;
    if (!c || typeof c === "string") return null;
    const id = c.id !== undefined && c.id !== null ? String(c.id) : "";
    return id ? { id, name: typeof c.name === "string" ? c.name : null } : null;
}

function isStale(job: JobItem, now: Date, freshDays: number): boolean {
    if (!job.posted_at) return false;
    const t = Date.parse(job.posted_at);
    return Number.isFinite(t) && now.getTime() - t > freshDays * 24 * 60 * 60 * 1000;
}

function splitName(full: string): { first: string; last: string } {
    const parts = full.trim().split(/\s+/);
    return { first: parts[0] ?? "", last: parts.slice(1).join(" ") };
}

export function signalSummary(jobTitle: string | null, company: CompanyProfile, label: string): string {
    const parts: string[] = [];
    if (jobTitle) parts.push(`Hiring: ${jobTitle}`);
    if (company.employee_count) parts.push(`${company.employee_count} employees`);
    parts.push(label === "N/A" ? "Revenue N/A" : label);
    if (company.headcount_growth_12m !== null) parts.push(`headcount ${company.headcount_growth_12m >= 0 ? "+" : ""}${company.headcount_growth_12m}% in 12 months`);
    return parts.join(" · ").slice(0, 500);
}

/** The hiring source's counters before it runs (also what a run reports when the hiring source did not run). */
export function newRunStats(target: number, relax: RelaxLevel = 0): RunStats {
    return {
        target, added: 0, job_pages: 0, jobs_seen: 0, jobs_stale: 0, companies_seen: 0, companies_looked_up: 0, companies_from_cache: 0,
        skipped_known: 0, skipped_headcount: 0, skipped_industry: 0, no_decision_maker: 0, skipped_wrong_person: 0, people_searches: 0, job_details: 0, site_fetches: 0, bracket_lookups: 0, bracket_hits: 0, skipped_cooldown: 0, errors: 0, stopped: "no_more_jobs", relax_level: relax, accepted_relaxed: 0,
    };
}

/**
 * `target` overrides the ICP's daily target (a run that only has to make up what earlier runs of the day missed). `relax` loosens the company filters
 * (see relaxIcp) and makes the sheet look again at companies it dropped for exactly the filters that were loosened.
 */
export async function findDailyLeads(input: { icp: Icp; deps: DailyLeadsDeps; limits?: Partial<DailyLeadsLimits>; target?: number; relax?: RelaxLevel }): Promise<{ leads: ProposedLead[]; stats: RunStats }> {
    const { icp, deps } = input;
    const relax: RelaxLevel = input.relax ?? 0;
    const matchIcp = relaxIcp(icp, relax);
    const reconsider = new Set<string>(relax >= 2 ? [OUTCOME.industry, OUTCOME.headcount] : relax >= 1 ? [OUTCOME.industry] : []);
    const limits = { ...DEFAULT_LIMITS, ...(input.limits ?? {}) };
    const target = Math.max(0, Math.min(icp.daily_target, input.target ?? icp.daily_target));
    const leads: ProposedLead[] = [];
    const stats: RunStats = newRunStats(target, relax);
    const query = decisionMakerQuery(icp);
    const seenCompanies = new Set<string>();
    const pickedProfiles = new Set<string>();
    const cursors = new Map<string, string | null>(icp.job_keywords.map((k) => [k, null]));
    const exhausted = new Set<string>();
    const seenJobs = new Set<string>();
    const openRoles = new Map<string, number>();
    let consecutiveErrors = 0;
    let bracketErrors = 0;

    const stop = (reason: RunStats["stopped"]) => { stats.stopped = reason; };

    pages: for (let page = 1; page <= limits.maxJobPages; page++) {
        // one entry per company across every keyword of this page, in the order the jobs came back, with the job that made us look
        const found = new Map<string, { name: string | null; job: JobItem }>();
        for (const keyword of icp.job_keywords) {
            if (exhausted.has(keyword)) continue;
            if (leads.length >= target) { stop("target"); break pages; }

            let jobs: JobItem[];
            try {
                const res = await deps.searchJobs(keyword, cursors.get(keyword) ?? null);
                jobs = res.items ?? [];
                cursors.set(keyword, res.cursor ?? null);
                if (!res.cursor || jobs.length === 0) exhausted.add(keyword);
                stats.job_pages++;
                stats.jobs_seen += jobs.length;
                consecutiveErrors = 0;
            } catch (err) {
                if (err instanceof LinkedInRateLimited) { stop("rate_limited"); break pages; }
                if (err instanceof LinkedInBudgetExhausted) { stop("account_budget"); break pages; }
                deps.onError?.(err, "search_jobs");
                stats.errors++;
                if (++consecutiveErrors >= limits.maxConsecutiveErrors) { stop("errors"); break pages; }
                exhausted.add(keyword);
                continue;
            }
            await deps.sleep(limits.pauseMs);

            for (const job of jobs) {
                if (isStale(job, deps.now(), limits.freshDays)) { stats.jobs_stale++; continue; }
                const company = jobCompany(job);
                if (company) {
                    const jobKey = String(job.id ?? `${company.id}:${job.title ?? ""}`);
                    if (!seenJobs.has(jobKey)) { seenJobs.add(jobKey); openRoles.set(company.id, (openRoles.get(company.id) ?? 0) + 1); }
                }
                if (company && !seenCompanies.has(company.id) && !found.has(company.id)) found.set(company.id, { name: company.name, job });
            }
        }

        // the likeliest buyers first: leader hires, several open roles and fresh postings are known before any company lookup
        const now = deps.now();
        const ranked = [...found.entries()]
            .map(([companyId, entry], order) => ({ companyId, entry, order, score: signalScore(buyingSignals({ jobTitle: entry.job.title ?? null, description: null, openRoles: openRoles.get(companyId) ?? 1, growth12m: null, postedAt: parsePostedAt(entry.job.posted_at), now }).signals) }))
            .sort((a, b) => b.score - a.score || a.order - b.order)
            .map(({ companyId, entry }) => [companyId, entry] as const);
        const ids = ranked.map(([id]) => id);
        const known = ids.length ? await deps.knownCompanies(ids) : new Map<string, string>();

        for (const [companyId, { job }] of ranked) {
            seenCompanies.add(companyId);
            stats.companies_seen++;
            if (known.has(companyId) && !reconsider.has(known.get(companyId) as string)) { stats.skipped_known++; continue; }
            if (leads.length >= target) { stop("target"); break pages; }
            if (stats.companies_looked_up >= limits.maxCompanyLookups) { stop("budget"); break pages; }

            try {
                const { profile, fetched } = await deps.getCompany(companyId);
                if (fetched) { stats.companies_looked_up++; await deps.sleep(limits.pauseMs); } else stats.companies_from_cache++;

                const mismatch = icpMismatch(profile, matchIcp);
                if (mismatch) {
                    const outcome = mismatch === "industry" ? OUTCOME.industry : OUTCOME.headcount;
                    if (mismatch === "industry") stats.skipped_industry++; else stats.skipped_headcount++;
                    await deps.recordCompany(companyId, outcome);
                    consecutiveErrors = 0;
                    continue;
                }

                // accepted only because the filters were loosened: said on the lead, so nobody is told it matched the ICP as written
                const strict = relax > 0 ? icpMismatch(profile, icp) : null;
                const relaxedNote = strict === "industry" ? "outside your industries" : strict === "headcount" || strict === "no_headcount" ? "outside your company size" : null;
                if (stats.people_searches >= limits.maxPeopleSearches) { stop("budget"); break pages; }
                const people = await deps.searchPeople(companyId, query);
                stats.people_searches++;
                await deps.sleep(limits.pauseMs);

                // the most senior first, so a CEO is taken before a director when a company has several
                const fits = people.map((p, order) => ({ p, order, verdict: decisionMakerFit(p, icp, job.title ?? null, profile) }));
                stats.skipped_wrong_person += fits.filter(({ verdict }) => verdict.reason === "wrong_function" || verdict.reason === "job_seeker" || verdict.reason === "hidden_profile" || verdict.reason === "other_company").length;
                const candidates = fits
                    .filter(({ p, verdict }) => verdict.rank > 0 && !!(p.id || p.member_urn) && !pickedProfiles.has(String(p.id || p.member_urn)))
                    .sort((a, b) => b.verdict.rank - a.verdict.rank || a.order - b.order)
                    .map(({ p }) => p);
                const candidateIds = candidates.map((p) => String(p.id || p.member_urn));
                const existing = candidates.length ? await deps.existingProfileIds(candidateIds) : new Set<string>();
                const elsewhere = candidates.length && deps.recentlyDelivered ? await deps.recentlyDelivered(candidateIds) : new Set<string>();
                stats.skipped_cooldown += candidateIds.filter((id) => elsewhere.has(id) && !existing.has(id)).length;
                const room = Math.min(icp.max_people_per_company, target - leads.length);
                const chosen = candidates.filter((p) => !existing.has(String(p.id || p.member_urn)) && !elsewhere.has(String(p.id || p.member_urn))).slice(0, room);
                consecutiveErrors = 0;

                if (chosen.length === 0) {
                    stats.no_decision_maker++;
                    await deps.recordCompany(companyId, OUTCOME.noDecisionMaker);
                    continue;
                }

                // what the job post says: technologies, and whether it talks about building something new
                let detail: JobDetail | null = null;
                if (deps.getJob && job.id && stats.job_details < limits.maxJobDetails) {
                    try {
                        detail = await deps.getJob(String(job.id));
                        stats.job_details++;
                        await deps.sleep(limits.pauseMs);
                    } catch (err) {
                        if (err instanceof LinkedInRateLimited || err instanceof LinkedInBudgetExhausted) throw err;
                        deps.onError?.(err, "job");
                    }
                }
                let evidence: Evidence[] = [];
                if (deps.getEvidence) {
                    try { evidence = await deps.getEvidence(profile); } catch (err) { deps.onError?.(err, "evidence"); }
                }
                const { signals, level } = buyingSignals({
                    jobTitle: job.title ?? null,
                    description: detail?.description ?? null,
                    openRoles: openRoles.get(companyId) ?? 1,
                    growth12m: profile.headcount_growth_12m,
                    postedAt: detail?.publishedAt ?? parsePostedAt(job.posted_at),
                    now: deps.now(),
                    fundingEvidence: evidence.find((e) => e.kind === "funding")?.text ?? null,
                });
                const technologies: Technology[] = findTechnologies(detail?.description).map((t) => ({ ...t, via: "job" as const }));
                if (deps.getSiteTechnologies && profile.website && stats.site_fetches < limits.maxSiteFetches) {
                    try {
                        const site = await deps.getSiteTechnologies(profile);
                        if (site.fetched) stats.site_fetches++;
                        const have = new Set(technologies.map((t) => t.name));
                        for (const t of site.technologies) if (!have.has(t.name)) technologies.push({ ...t, via: "website" });
                    } catch (err) { deps.onError?.(err, "site"); }
                }

                // LinkedIn's own bracket when the account has Sales Navigator; two failures in a row (an account without it) end the lookups for this run
                let linkedinBracket: { min: number; max: number } | null = null;
                if (deps.getRevenueBracket && bracketErrors < 2 && stats.bracket_lookups < limits.maxBracketLookups) {
                    try {
                        const res = await deps.getRevenueBracket(profile);
                        if (res.fetched) { stats.bracket_lookups++; await deps.sleep(limits.pauseMs); }
                        if (res.bracket) { linkedinBracket = res.bracket; stats.bracket_hits++; }
                        bracketErrors = 0;
                    } catch (err) {
                        if (err instanceof LinkedInRateLimited || err instanceof LinkedInBudgetExhausted) throw err;
                        bracketErrors++;
                        deps.onError?.(err, "revenue");
                    }
                }
                const revenue = resolveRevenue({ headcount: profile.employee_count, growth12m: profile.headcount_growth_12m, foundedYear: profile.founded_year, now: deps.now(), linkedinBracket });
                const label = revenueLabel(revenue);
                for (const p of chosen) {
                    const profileId = String(p.id || p.member_urn);
                    pickedProfiles.add(profileId);
                    const { first, last } = splitName(String(p.name ?? ""));
                    leads.push({
                        profile_id: profileId,
                        member_urn: p.member_urn ?? null,
                        name: String(p.name ?? "").trim(),
                        first_name: first,
                        last_name: last,
                        profile_url: p.profile_url ?? null,
                        profile_picture_url: p.profile_picture_url ?? null,
                        location: p.location ?? null,
                        headline: p.headline ?? null,
                        shared_connections_count: typeof p.shared_connections_count === "number" ? p.shared_connections_count : 0,
                        company: profile,
                        revenue_label: label,
                        revenue_source: revenue?.source ?? null,
                        signal_summary: (relaxedNote ? `${signalSummary(job.title ?? null, profile, label)} · ${relaxedNote}` : signalSummary(job.title ?? null, profile, label)).slice(0, 500),
                        signal_job_title: job.title ?? null,
                        signal_job_url: job.url ?? null,
                        technologies,
                        intent_signals: signals,
                        intent_level: level,
                        evidence,
                    });
                }
                if (relaxedNote) stats.accepted_relaxed++;
                await deps.recordCompany(companyId, OUTCOME.delivered);
            } catch (err) {
                if (err instanceof LinkedInRateLimited) { stop("rate_limited"); break pages; }
                if (err instanceof LinkedInBudgetExhausted) { stop("account_budget"); break pages; }
                deps.onError?.(err, "company");
                stats.errors++;
                if (++consecutiveErrors >= limits.maxConsecutiveErrors) { stop("errors"); break pages; }
            }
        }
        if (icp.job_keywords.every((k) => exhausted.has(k))) break;
    }

    if (leads.length >= target && stats.stopped !== "rate_limited" && stats.stopped !== "errors") stop("target");
    // every job search failed: that is an error, not "no matching jobs"
    else if (stats.stopped === "no_more_jobs" && stats.job_pages === 0 && stats.errors > 0) stop("errors");
    else if (stats.stopped === "no_more_jobs" && icp.job_keywords.some((k) => !exhausted.has(k))) stop("budget");
    stats.added = leads.length;
    return { leads, stats };
}
