/**
 * The daily lead sources beyond hiring (2026-11-19). Each finds people, checks them against the same ICP as the hiring source (a
 * decision-maker title where the source needs one, and a company that fits the headcount and industry), and gives a lead that says why.
 *
 * NO PROFILE IS VIEWED (owner, 2026-11-19: "isn't that bad if it views people so much?"). A profile lookup shows up as a profile view, so
 * these sources work only from what LinkedIn returns without one: the author on a post, the headline in the account's connections list,
 * and company search / company pages (nobody is notified of those). The only profile views are the outreach's own, for people who are
 * then actually contacted.
 *
 *   posts      people who posted in the last week about the problem: a LinkedIn post search for each of the ICP's post_keywords. The post
 *              must really contain the phrase (LinkedIn's search is loose), the author must be a person (not a company page, not a repost,
 *              not a job seeker, not a hiring post) with a decision-maker title, and the employer named in their headline ("Founder at
 *              Acme") must be a LinkedIn company that fits. No employer in the headline: skipped.
 *   champions  people who already know you (they replied, or accepted and were messaged a while ago) whose headline in the connections
 *              list now names a different employer than before, one that fits. The headline is remembered (daily_lead_watch), so a change
 *              is seen the next time the list is read.
 *
 * Pure: LinkedIn and the database are passed in as `deps`, so every branch is tested without a network. Nobody who asked to stop, nobody
 * already in the workspace (champions: nobody still in an active sequence), and nobody another workspace was just given is ever proposed.
 */
import { icpMismatch, type Icp } from "../../lib/icp.js";
import { decisionMakerFit, looksLikeJobSeeker } from "../../lib/decision-maker-fit.js";
import { LinkedInBudgetExhausted, LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { resolveRevenue, revenueLabel } from "../../lib/revenue-estimate.js";
import type { CompanyProfile } from "./company-profile.service.js";
import type { ProposedLead } from "./daily-leads.engine.js";

export interface PostItem {
    social_id?: string;
    text?: string;
    parsed_datetime?: string;
    share_url?: string;
    is_repost?: boolean;
    author?: { id?: string; public_identifier?: string; name?: string; is_company?: boolean; headline?: string; profile_picture_url?: string } | null;
}

/** One entry of the account's connections list (GET /api/v1/users/relations). */
export interface Connection {
    member_id?: string;
    public_identifier?: string;
    first_name?: string;
    last_name?: string;
    headline?: string;
    profile_picture_url?: string | null;
}

/** Someone who already knows you, from an earlier lead of the workspace. */
export interface WatchedPerson {
    profile_id: string;
    name: string;
    /** the company we knew them at (the old lead's) */
    known_company_id: string | null;
    known_company: string | null;
    /** what they did with you: "replied", "accepted" */
    relation: string;
}

export interface MemberSourceDeps {
    now(): Date;
    sleep(ms: number): Promise<void>;
    /** One page of LinkedIn posts for a phrase, newest first, from the last week. */
    searchPosts?(keywords: string, cursor: string | null): Promise<{ items: PostItem[]; cursor: string | null }>;
    /** The LinkedIn company with exactly this name (company search, then its page), or null. May throw LinkedInRateLimited. */
    findCompanyByName(name: string): Promise<{ profile: CompanyProfile | null; searched: boolean }>;
    existingProfileIds(profileIds: string[]): Promise<Set<string>>;
    recentlyDelivered?(profileIds: string[]): Promise<Set<string>>;
    /** Profile ids that asked to stop (contact suppression): never proposed. */
    suppressed(profileIds: string[]): Promise<Set<string>>;
    /** Champions: the account's connections, one page at a time (cursor null = the first). */
    connections?(cursor: string | null): Promise<{ items: Connection[]; cursor: string | null }>;
    /** Champions: the people of the workspace who know you and may be looked at. */
    knownPeople?(): Promise<WatchedPerson[]>;
    /** Champions: the headline seen last time, per person. */
    lastHeadlines?(profileIds: string[]): Promise<Map<string, string>>;
    /** Champions: remember the headline seen now. */
    recordHeadline?(profileId: string, headline: string): Promise<void>;
    onError?(err: unknown, step: "search_posts" | "company" | "connections" | "watch"): void;
}

export interface MemberSourceLimits {
    /** Post search pages per phrase. */
    maxPostPages: number;
    /** Company searches per run (a search, not a profile view; cached companies are free). */
    maxCompanySearches: number;
    /** Pages of the connections list read per run (up to 1000 people each). */
    maxConnectionPages: number;
    maxConsecutiveErrors: number;
    pauseMs: number;
    /** Posts older than this are not used. */
    postFreshDays: number;
}

export const DEFAULT_MEMBER_LIMITS: MemberSourceLimits = { maxPostPages: 2, maxCompanySearches: 12, maxConnectionPages: 5, maxConsecutiveErrors: 3, pauseMs: 1500, postFreshDays: 7 };

export interface MemberSourceStats {
    source: "posts" | "champions";
    target: number;
    added: number;
    post_pages: number;
    posts_seen: number;
    skipped_not_a_person: number;
    skipped_off_topic: number;
    skipped_stale: number;
    skipped_wrong_person: number;
    skipped_known: number;
    skipped_suppressed: number;
    skipped_no_company: number;
    skipped_company: number;
    connections_read: number;
    watched: number;
    baselines: number;
    no_new_role: number;
    company_searches: number;
    /** always 0: these sources never view a profile (kept so a run record proves it) */
    profile_views: number;
    errors: number;
    stopped: "target" | "no_more" | "budget" | "rate_limited" | "account_budget" | "errors" | "off";
}

const emptyStats = (source: MemberSourceStats["source"], target: number): MemberSourceStats => ({
    source, target, added: 0, post_pages: 0, posts_seen: 0, skipped_not_a_person: 0, skipped_off_topic: 0, skipped_stale: 0, skipped_wrong_person: 0, skipped_known: 0,
    skipped_suppressed: 0, skipped_no_company: 0, skipped_company: 0, connections_read: 0, watched: 0, baselines: 0, no_new_role: 0, company_searches: 0, profile_views: 0,
    errors: 0, stopped: "no_more",
});

// ------------------------------------------------------------------------------------------------------------------------- pure helpers

const STOP_WORDS = new Set(["the", "a", "an", "of", "for", "to", "and", "in", "on", "at", "with", "my", "our", "is", "are", "we", "i", "it", "its", "this", "that", "be"]);
const wordsOf = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).map((w) => w.replace(/'/g, ""));

/**
 * The post really talks about the phrase: at least two thirds of the phrase's words (rounded up) are in it, or the phrase itself.
 * LinkedIn's post search also returns posts that match only one word. "not" and "no" count as words, since a pain is often a negation.
 */
export function postMatchesPhrase(text: string | null | undefined, phrase: string): boolean {
    const body = String(text ?? "").toLowerCase();
    if (!body.trim()) return false;
    if (body.includes(phrase.toLowerCase().trim())) return true;
    const words = wordsOf(phrase).filter((w) => !STOP_WORDS.has(w));
    if (words.length === 0) return false;
    const present = new Set(wordsOf(body.replace(/n't\b/g, " not")));
    const hits = words.filter((w) => present.has(w)).length;
    return hits >= Math.ceil((words.length * 2) / 3);
}

const HIRING_POST = /(#hiring\b|we('| a)re hiring|\bjob opening\b|\bopen role\b|\bapply (now|here)\b|\bjoin our team\b)/i;
/** A post that announces a job, not a problem: a recruiter's or a company's hiring post. */
export const isHiringPost = (text: string | null | undefined) => HIRING_POST.test(String(text ?? ""));

const COMPANY_SUFFIX = /\b(inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|llp|lp|pvt|private|s\.?a|b\.?v)\b\.?/gi;
/** A company name made comparable: lower case, no legal suffix, no punctuation. "Acme, Inc." -> "acme". */
export const normalizeCompany = (name: string | null | undefined) =>
    String(name ?? "").toLowerCase().replace(COMPANY_SUFFIX, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The employer a headline names: "Founder at Acme", "VP Sales @ Acme | ex-Google", "Founder of Acme". The first section that names one; null
 * when none does (a headline like "Helping founders scale" names no employer). The name must look like one: starts with a letter or digit, at
 * most six words, and is cut at a comma, a dash or a bracket.
 */
export function employerFromHeadline(headline: string | null | undefined): string | null {
    const sections = String(headline ?? "").split(/\s*[|•·●]\s*/).map((x) => x.trim()).filter(Boolean);
    for (const section of sections) {
        const m = section.match(/(?:^|\s)(?:at|@)\s*([\p{L}\p{N}][^,;()\[\]]{0,60})/iu) ?? section.match(/\b(?:co-?founder|founder|owner|ceo)\s+of\s+([\p{L}\p{N}][^,;()\[\]]{0,60})/iu);
        if (!m) continue;
        const name = m[1].split(/\s+[-–—]\s+/)[0].trim().replace(/[.\s]+$/, "");
        if (name && name.split(/\s+/).length <= 6) return name;
    }
    return null;
}

/** The headline names a different employer than before (null when either is unknown, or they are the same company). */
export function employerChanged(before: string | null | undefined, now: string | null | undefined): boolean {
    const a = normalizeCompany(before), b = normalizeCompany(now);
    if (!a || !b) return false;
    if (a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)) return false;
    return true;
}

const ago = (from: Date, now: Date): string => {
    const days = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 86_400_000));
    return days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};
const monthYear = (d: Date) => d.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const excerpt = (text: string, max = 140) => {
    const one = text.replace(/\s+/g, " ").trim();
    return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};
const splitName = (full: string) => {
    const parts = full.trim().split(/\s+/);
    return { first: parts[0] ?? "", last: parts.slice(1).join(" ") };
};

function companyLine(company: CompanyProfile, label: string): string {
    const parts: string[] = [];
    if (company.name) parts.push(company.name);
    if (company.employee_count) parts.push(`${company.employee_count} employees`);
    if (label && label !== "N/A") parts.push(label);
    return parts.join(" · ");
}

function leadFrom(a: {
    profileId: string; name: string; headline: string | null; publicId?: string | null; picture?: string | null;
    company: CompanyProfile; now: Date; summary: string; url: string | null; signal: { key: "pain_post" | "new_role"; label: string }; source: "posts" | "champions"; connected: boolean;
}): ProposedLead {
    const revenue = resolveRevenue({ headcount: a.company.employee_count, growth12m: a.company.headcount_growth_12m, foundedYear: a.company.founded_year, now: a.now, linkedinBracket: null });
    const label = revenueLabel(revenue);
    const { first, last } = splitName(a.name);
    return {
        profile_id: a.profileId,
        member_urn: null,
        name: a.name,
        first_name: first,
        last_name: last,
        profile_url: a.publicId ? `https://www.linkedin.com/in/${a.publicId}` : null,
        profile_picture_url: a.picture ?? null,
        location: null,
        headline: a.headline,
        shared_connections_count: 0,
        company: a.company,
        revenue_label: label,
        revenue_source: revenue?.source ?? null,
        signal_summary: [a.summary, companyLine(a.company, label)].filter(Boolean).join(" · ").slice(0, 500),
        signal_job_title: null,
        signal_job_url: a.url,
        technologies: [],
        intent_signals: [a.signal],
        intent_level: "high",
        evidence: [],
        source: a.source,
        connected: a.connected,
    };
}

// ------------------------------------------------------------------------------------------------------------------------- shared steps

type Run = { stats: MemberSourceStats; limits: MemberSourceLimits; deps: MemberSourceDeps; consecutiveErrors: number; perCompany: Map<string, number>; companyByName: Map<string, CompanyProfile | null> };

class StopRun extends Error {
    constructor(public reason: MemberSourceStats["stopped"]) { super(reason); }
}

/** One LinkedIn call with the shared stop rules: a rate limit or a used-up account budget ends the run, other failures are counted. */
async function call<T>(run: Run, step: "search_posts" | "company" | "connections" | "watch", fn: () => Promise<T>): Promise<T | null> {
    try {
        const out = await fn();
        run.consecutiveErrors = 0;
        return out;
    } catch (err) {
        if (err instanceof LinkedInRateLimited) throw new StopRun("rate_limited");
        if (err instanceof LinkedInBudgetExhausted) throw new StopRun("account_budget");
        run.deps.onError?.(err, step);
        run.stats.errors++;
        if (++run.consecutiveErrors >= run.limits.maxConsecutiveErrors) throw new StopRun("errors");
        return null;
    }
}

/** The LinkedIn company an employer name stands for, when it fits the ICP (the per-company cap included); null otherwise. */
async function fittingCompanyByName(run: Run, icp: Icp, employer: string): Promise<CompanyProfile | null> {
    const key = normalizeCompany(employer);
    let found = run.companyByName.get(key);
    if (found === undefined) {
        if (run.stats.company_searches >= run.limits.maxCompanySearches) throw new StopRun("budget");
        const res = await call(run, "company", () => run.deps.findCompanyByName(employer));
        if (res?.searched) { run.stats.company_searches++; await run.deps.sleep(run.limits.pauseMs); }
        found = res?.profile ?? null;
        run.companyByName.set(key, found);
    }
    if (!found) { run.stats.skipped_no_company++; return null; }
    if ((run.perCompany.get(found.company_id) ?? 0) >= icp.max_people_per_company) { run.stats.skipped_company++; return null; }
    if (icpMismatch(found, icp)) { run.stats.skipped_company++; return null; }
    return found;
}

/** Drops people already in the workspace, given to another workspace lately, or who asked to stop. */
async function freshPeople<T extends { id: string }>(run: Run, people: T[], opts: { allowExisting?: boolean } = {}): Promise<T[]> {
    if (people.length === 0) return [];
    const ids = people.map((p) => p.id);
    const stop = await run.deps.suppressed(ids);
    const existing = opts.allowExisting ? new Set<string>() : await run.deps.existingProfileIds(ids);
    const elsewhere = run.deps.recentlyDelivered ? await run.deps.recentlyDelivered(ids) : new Set<string>();
    return people.filter((p) => {
        if (stop.has(p.id)) { run.stats.skipped_suppressed++; return false; }
        if (existing.has(p.id) || elsewhere.has(p.id)) { run.stats.skipped_known++; return false; }
        return true;
    });
}

// ------------------------------------------------------------------------------------------------------------------------- posts

/** People who posted about the problem in the last week. */
export async function findPostLeads(input: { icp: Icp; deps: MemberSourceDeps; target: number; limits?: Partial<MemberSourceLimits> }): Promise<{ leads: ProposedLead[]; stats: MemberSourceStats }> {
    const { icp, deps } = input;
    const limits = { ...DEFAULT_MEMBER_LIMITS, ...(input.limits ?? {}) };
    const stats = emptyStats("posts", input.target);
    const leads: ProposedLead[] = [];
    if (input.target <= 0 || !deps.searchPosts || !(icp.post_keywords?.length)) return { leads, stats: { ...stats, stopped: input.target <= 0 ? "target" : "off" } };
    const run: Run = { stats, limits, deps, consecutiveErrors: 0, perCompany: new Map(), companyByName: new Map() };
    const now = deps.now();
    try {
        // 1. the posts: newest first, one entry per author (their most recent matching post)
        const byAuthor = new Map<string, { post: PostItem; phrase: string; rank: number; at: Date | null; employer: string | null }>();
        for (const phrase of icp.post_keywords) {
            let cursor: string | null = null;
            for (let page = 0; page < limits.maxPostPages; page++) {
                const res = await call(run, "search_posts", () => deps.searchPosts!(phrase, cursor));
                await deps.sleep(limits.pauseMs);
                if (!res) break;
                stats.post_pages++;
                for (const post of res.items ?? []) {
                    stats.posts_seen++;
                    const author = post.author;
                    if (!author?.id || author.is_company || post.is_repost) { stats.skipped_not_a_person++; continue; }
                    const at = post.parsed_datetime ? new Date(post.parsed_datetime) : null;
                    if (at && !Number.isNaN(at.getTime()) && now.getTime() - at.getTime() > limits.postFreshDays * 86_400_000) { stats.skipped_stale++; continue; }
                    if (!postMatchesPhrase(post.text, phrase) || isHiringPost(post.text)) { stats.skipped_off_topic++; continue; }
                    if (looksLikeJobSeeker(author.headline)) { stats.skipped_wrong_person++; continue; }
                    const fit = decisionMakerFit({ name: author.name, headline: author.headline }, icp, null, null);
                    if (fit.rank <= 0) { stats.skipped_wrong_person++; continue; }
                    if (!byAuthor.has(author.id)) byAuthor.set(author.id, { post, phrase, rank: fit.rank, at: at && !Number.isNaN(at.getTime()) ? at : null, employer: employerFromHeadline(author.headline) });
                }
                cursor = res.cursor;
                if (!cursor) break;
            }
        }
        // 2. the most senior first, then the newest post; an author whose headline names no employer cannot be checked without viewing them
        const ranked = [...byAuthor.entries()]
            .map(([id, v]) => ({ id, ...v }))
            .filter((c) => (c.employer ? true : (stats.skipped_no_company++, false)))
            .sort((a, b) => b.rank - a.rank || (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
        const candidates = await freshPeople(run, ranked);
        // 3. the employer in their headline must be a company that fits
        for (const c of candidates) {
            if (leads.length >= input.target) break;
            const company = await fittingCompanyByName(run, icp, c.employer!);
            if (!company) continue;
            run.perCompany.set(company.company_id, (run.perCompany.get(company.company_id) ?? 0) + 1);
            const author = c.post.author!;
            leads.push(leadFrom({
                profileId: c.id, name: String(author.name ?? "").trim(), headline: author.headline ?? null, publicId: author.public_identifier, picture: author.profile_picture_url, company, now,
                summary: `Posted ${c.at ? ago(c.at, now) : "this week"}: "${excerpt(String(c.post.text ?? ""))}"`, url: c.post.share_url ?? null,
                signal: { key: "pain_post", label: `Posted about "${c.phrase}"` }, source: "posts", connected: false,
            }));
        }
        stats.stopped = leads.length >= input.target ? "target" : "no_more";
    } catch (err) {
        if (!(err instanceof StopRun)) throw err;
        stats.stopped = err.reason;
    }
    stats.added = leads.length;
    return { leads, stats };
}

// ------------------------------------------------------------------------------------------------------------------------- champions

/** People who know you whose headline now names a different employer, one that fits. */
export async function findChampionLeads(input: { icp: Icp; deps: MemberSourceDeps; target: number; limits?: Partial<MemberSourceLimits> }): Promise<{ leads: ProposedLead[]; stats: MemberSourceStats }> {
    const { icp, deps } = input;
    const limits = { ...DEFAULT_MEMBER_LIMITS, ...(input.limits ?? {}) };
    const stats = emptyStats("champions", input.target);
    const leads: ProposedLead[] = [];
    if (input.target <= 0 || !deps.connections || !deps.knownPeople || !deps.lastHeadlines || !deps.recordHeadline) return { leads, stats: { ...stats, stopped: input.target <= 0 ? "target" : "off" } };
    const run: Run = { stats, limits, deps, consecutiveErrors: 0, perCompany: new Map(), companyByName: new Map() };
    const now = deps.now();
    try {
        const known = (await call(run, "watch", () => deps.knownPeople!())) ?? [];
        stats.watched = known.length;
        if (known.length === 0) return { leads, stats: { ...stats, stopped: "no_more" } };
        const byId = new Map(known.map((w) => [w.profile_id, w]));
        // 1. their current headlines, from the connections list (no profile is viewed)
        const seen = new Map<string, Connection>();
        let cursor: string | null = null;
        for (let page = 0; page < limits.maxConnectionPages; page++) {
            const res = await call(run, "connections", () => deps.connections!(cursor));
            await deps.sleep(limits.pauseMs);
            if (!res) break;
            for (const c of res.items ?? []) {
                stats.connections_read++;
                if (c.member_id && byId.has(c.member_id)) seen.set(c.member_id, c);
            }
            cursor = res.cursor;
            if (!cursor) break;
        }
        // 2. a different employer than last time (or than the old lead's company, the first time)
        const before = await deps.lastHeadlines!([...seen.keys()]);
        const movers: { w: WatchedPerson; c: Connection; was: string; now: string }[] = [];
        for (const [id, c] of seen) {
            const w = byId.get(id)!;
            const headline = String(c.headline ?? "").trim();
            const last = before.get(id);
            const was = (last !== undefined ? employerFromHeadline(last) : null) ?? w.known_company;
            const nowAt = employerFromHeadline(headline);
            if (last === undefined) stats.baselines++;
            if (headline && headline !== last) await call(run, "watch", () => deps.recordHeadline!(id, headline));
            if (!nowAt || !was || !employerChanged(was, nowAt)) { stats.no_new_role++; continue; }
            movers.push({ w, c, was, now: nowAt });
        }
        const fresh = await freshPeople(run, movers.map((m) => ({ ...m, id: m.w.profile_id })), { allowExisting: true });
        // 3. the new employer must fit
        for (const m of fresh) {
            if (leads.length >= input.target) break;
            const company = await fittingCompanyByName(run, icp, m.now);
            if (!company) continue;
            run.perCompany.set(company.company_id, (run.perCompany.get(company.company_id) ?? 0) + 1);
            const name = m.w.name || [m.c.first_name, m.c.last_name].filter(Boolean).join(" ");
            leads.push(leadFrom({
                profileId: m.w.profile_id, name, headline: m.c.headline ?? null, publicId: m.c.public_identifier, picture: m.c.profile_picture_url ?? null, company, now,
                summary: `Moved from ${m.was} to ${company.name ?? m.now}: "${excerpt(String(m.c.headline ?? ""), 100)}"; they ${m.w.relation === "replied" ? "replied to you before" : "accepted your request before"}`,
                url: null, signal: { key: "new_role", label: `New job at ${company.name ?? m.now}` }, source: "champions", connected: true,
            }));
        }
        stats.stopped = leads.length >= input.target ? "target" : "no_more";
    } catch (err) {
        if (!(err instanceof StopRun)) throw err;
        stats.stopped = err.reason;
    }
    stats.added = leads.length;
    return { leads, stats };
}
