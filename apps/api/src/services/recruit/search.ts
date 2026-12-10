/**
 * Candidate sourcing criteria, and how each LinkedIn search wants them. Pure: builds the body of `POST /api/v1/linkedin/search` for the classic, Sales
 * Navigator or Recruiter people search from one set of criteria a recruiter fills in once per job.
 *
 * The shapes come from Unipile's own validation schema for that endpoint (research.md, source V):
 *   recruiter        role / skills / company as [{ keywords, priority: CAN_HAVE | MUST_HAVE | DOESNT_HAVE, scope }], location as [{ id, priority, scope }],
 *                    tenure { min, max } (years of experience), seniority { include: [owner, partner, cxo, vp, director, manager, senior, entry, training, unpaid] },
 *                    spotlights [OPEN_TO_WORK], hide_previously_viewed { timespan }.
 *   sales_navigator  keywords (boolean), location { include: [ids] }, seniority { include: [owner/partner, cxo, vice_president, director, experienced_manager,
 *                    entry_level_manager, strategic, senior, entry_level, in_training] }, tenure [{ min: 0|1|3|6|10, max: 1|2|5|10 }] (years of experience).
 *                    Titles and skills have no free-text filter (role needs ids), so they go into the keywords.
 *   classic          keywords, advanced_keywords { title }, location [ids]. No experience, seniority or skills filters.
 * Whatever an account's search cannot use is listed in `unused`, so the page can say so instead of pretending.
 */

export type SearchApi = "classic" | "sales_navigator" | "recruiter";
export const SEARCH_APIS: SearchApi[] = ["classic", "sales_navigator", "recruiter"];

export const SENIORITIES = ["entry", "senior", "manager", "director", "vp", "cxo", "owner"] as const;
export type Seniority = (typeof SENIORITIES)[number];

export interface SearchCriteria {
    keywords?: string | null;
    titles?: string[];
    skills?: string[];
    /** skills a candidate must list (Recruiter only; the other searches treat them like `skills`) */
    required_skills?: string[];
    locations?: Array<{ id: string; title?: string | null }>;
    min_years?: number | null;
    max_years?: number | null;
    seniority?: Seniority[];
    open_to_work?: boolean;
    exclude_companies?: string[];
    /** Recruiter: leave out people this seat viewed in the last N days */
    hide_viewed_days?: number | null;
}

const RECRUITER_SENIORITY: Record<Seniority, string[]> = {
    entry: ["entry"], senior: ["senior"], manager: ["manager"], director: ["director"], vp: ["vp"], cxo: ["cxo"], owner: ["owner", "partner"],
};
const SALES_NAV_SENIORITY: Record<Seniority, string[]> = {
    entry: ["entry_level"], senior: ["senior"], manager: ["experienced_manager", "entry_level_manager"], director: ["director"], vp: ["vice_president"], cxo: ["cxo"], owner: ["owner/partner"],
};
/** Sales Navigator's years-of-experience buckets (min, max), max null = and more. */
const SALES_NAV_TENURE: Array<{ min: number; max: number | null }> = [
    { min: 0, max: 1 }, { min: 1, max: 2 }, { min: 3, max: 5 }, { min: 6, max: 10 }, { min: 10, max: null },
];

const clean = (s: unknown, max = 80) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const list = (xs: unknown, max = 15, len = 80) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const x of Array.isArray(xs) ? xs : []) {
        const v = clean(x, len);
        if (!v || seen.has(v.toLowerCase())) continue;
        seen.add(v.toLowerCase());
        out.push(v);
        if (out.length >= max) break;
    }
    return out;
};
const yearsOf = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= 50 ? n : null;
};
/** A term inside a boolean keyword string: quoted when it has a space, quotes inside removed. */
const quote = (t: string) => (/\s/.test(t) ? `"${t.replace(/"/g, "")}"` : t.replace(/"/g, ""));
const orGroup = (xs: string[]) => (xs.length === 0 ? "" : xs.length === 1 ? quote(xs[0]) : `(${xs.map(quote).join(" OR ")})`);

/** The criteria with every value bounded and cleaned. Unknown seniorities and location entries without an id are dropped. */
export function normalizeCriteria(input: SearchCriteria | null | undefined): Required<SearchCriteria> {
    const c = input ?? {};
    let min = yearsOf(c.min_years);
    let max = yearsOf(c.max_years);
    if (min !== null && max !== null && min > max) [min, max] = [max, min];
    const locs: Array<{ id: string; title: string | null }> = [];
    for (const l of Array.isArray(c.locations) ? c.locations : []) {
        const id = clean(l?.id, 40);
        if (/^\d+$/.test(id) && !locs.some((x) => x.id === id)) locs.push({ id, title: clean(l?.title, 120) || null });
        if (locs.length >= 10) break;
    }
    const hide = yearsOf(c.hide_viewed_days);
    return {
        keywords: clean(c.keywords, 300) || null,
        titles: list(c.titles, 10),
        skills: list(c.skills, 15),
        required_skills: list(c.required_skills, 8),
        locations: locs,
        min_years: min,
        max_years: max,
        seniority: (Array.isArray(c.seniority) ? c.seniority : []).filter((s): s is Seniority => (SENIORITIES as readonly string[]).includes(s as string)).filter((s, i, a) => a.indexOf(s) === i),
        open_to_work: c.open_to_work === true,
        exclude_companies: list(c.exclude_companies, 10),
        hide_viewed_days: hide && hide > 0 ? Math.min(hide, 365) : null,
    };
}

export interface BuiltSearch {
    body: Record<string, unknown>;
    /** criteria this search cannot use (shown to the person) */
    unused: string[];
}

/** True when the criteria hold at least one thing to search on. */
export function hasCriteria(c: Required<SearchCriteria>): boolean {
    return !!(c.keywords || c.titles.length || c.skills.length || c.required_skills.length || c.locations.length || c.seniority.length || c.min_years !== null || c.max_years !== null || c.open_to_work);
}

export function buildCandidateSearch(api: SearchApi, input: SearchCriteria): BuiltSearch {
    const c = normalizeCriteria(input);
    const unused: string[] = [];
    const allSkills = [...c.required_skills, ...c.skills.filter((s) => !c.required_skills.some((r) => r.toLowerCase() === s.toLowerCase()))];

    if (api === "recruiter") {
        const body: Record<string, unknown> = { api: "recruiter", category: "people" };
        if (c.keywords) body.keywords = c.keywords;
        if (c.titles.length) body.role = c.titles.map((t) => ({ keywords: t, priority: "CAN_HAVE", scope: "CURRENT" }));
        if (allSkills.length) body.skills = allSkills.map((s) => ({ keywords: s, priority: c.required_skills.includes(s) ? "MUST_HAVE" : "CAN_HAVE" }));
        if (c.locations.length) body.location = c.locations.map((l) => ({ id: l.id, priority: "MUST_HAVE", scope: "CURRENT_OR_OPEN_TO_RELOCATE", ...(l.title ? { title: l.title } : {}) }));
        if (c.min_years !== null || c.max_years !== null) body.tenure = { ...(c.min_years !== null ? { min: c.min_years } : {}), ...(c.max_years !== null ? { max: c.max_years } : {}) };
        if (c.seniority.length) body.seniority = { include: [...new Set(c.seniority.flatMap((s) => RECRUITER_SENIORITY[s]))] };
        if (c.open_to_work) body.spotlights = ["OPEN_TO_WORK"];
        if (c.exclude_companies.length) body.company = c.exclude_companies.map((k) => ({ keywords: k, priority: "DOESNT_HAVE", scope: "CURRENT" }));
        if (c.hide_viewed_days) body.hide_previously_viewed = { timespan: c.hide_viewed_days };
        return { body, unused };
    }

    const kw: string[] = [];
    if (c.keywords) kw.push(c.keywords.includes(" ") && !/^\(.*\)$/.test(c.keywords) && /\b(AND|OR|NOT)\b/.test(c.keywords) ? `(${c.keywords})` : c.keywords);

    if (api === "sales_navigator") {
        const body: Record<string, unknown> = { api: "sales_navigator", category: "people" };
        if (c.titles.length) kw.push(orGroup(c.titles));
        if (allSkills.length) kw.push(orGroup(allSkills));
        if (kw.length) body.keywords = kw.join(" AND ").slice(0, 500);
        if (c.locations.length) body.location = { include: c.locations.map((l) => l.id) };
        if (c.seniority.length) body.seniority = { include: [...new Set(c.seniority.flatMap((s) => SALES_NAV_SENIORITY[s]))] };
        if (c.min_years !== null || c.max_years !== null) {
            const lo = c.min_years ?? 0;
            const hi = c.max_years ?? 99;
            const buckets = SALES_NAV_TENURE.filter((b) => (b.max === null ? 99 : b.max) >= lo && b.min <= hi).map((b) => (b.max === null ? { min: b.min } : { min: b.min, max: b.max }));
            if (buckets.length) body.tenure = buckets;
        }
        if (c.open_to_work) unused.push("Open to work");
        if (c.exclude_companies.length) unused.push("Exclude companies");
        if (c.hide_viewed_days) unused.push("Hide people viewed recently");
        return { body, unused };
    }

    const body: Record<string, unknown> = { api: "classic", category: "people" };
    if (allSkills.length) kw.push(orGroup(allSkills));
    if (kw.length) body.keywords = kw.join(" AND ").slice(0, 500);
    if (c.titles.length) body.advanced_keywords = { title: c.titles.map(quote).join(" OR ").slice(0, 300) };
    if (c.locations.length) body.location = c.locations.map((l) => l.id);
    if (c.min_years !== null || c.max_years !== null) unused.push("Years of experience");
    if (c.seniority.length) unused.push("Seniority");
    if (c.open_to_work) unused.push("Open to work");
    if (c.exclude_companies.length) unused.push("Exclude companies");
    if (c.hide_viewed_days) unused.push("Hide people viewed recently");
    return { body, unused };
}

/** Criteria a job suggests before anyone edits them: its title, must-haves as skills, its locations and years. */
export function criteriaFromJob(job: { title: string; must_haves: string[]; nice_to_haves: string[]; locations: Array<{ id: string; title?: string | null }>; min_years: number | null; max_years: number | null; seniority: string | null }): SearchCriteria {
    const plainSkills = (xs: string[]) => xs.map((s) => s.replace(/^\d{1,2}\s*\+?\s*(years?|yrs?)\s*(of|in|with)?\s*/i, "").trim()).filter((s) => s && s.split(" ").length <= 4);
    const seniorityMap: Record<string, Seniority[]> = { entry: ["entry"], associate: ["entry", "senior"], mid_senior: ["senior", "manager"], director: ["director"], executive: ["vp", "cxo"] };
    return normalizeCriteria({
        titles: [job.title],
        skills: plainSkills(job.must_haves).slice(0, 8),
        locations: job.locations,
        min_years: job.min_years,
        max_years: job.max_years,
        seniority: job.seniority ? seniorityMap[job.seniority] ?? [] : [],
    });
}
