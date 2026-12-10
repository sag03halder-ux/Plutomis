/**
 * The ideal customer profile (ICP) of a daily leads sheet: which jobs signal a buyer, which company sizes and industries fit, and
 * which titles count as decision makers. Pure, so the rules are tested without a network.
 */
import { z } from "zod";

/** Order matters: the people-search query uses the first few distinct words (see decisionMakerQuery). */
export const DEFAULT_DECISION_MAKER_TITLES = [
    "CEO", "Founder", "Owner", "President", "VP", "Director", "Co-Founder", "Managing Director", "Managing Partner", "Chief", "Vice President", "Head of",
];

/** LinkedIn's people search returns nobody for long OR chains or several multi-word titles (measured), so the query stays this small. */
const MAX_QUERY_WORDS = 6;
const FILLER_WORDS = new Set(["of", "the", "and", "for", "at", "&"]);

export const icpSchema = z
    .object({
        /** LinkedIn job searches: a job like these means the company is working on this area. */
        job_keywords: z.array(z.string().trim().min(2).max(80)).max(5),
        /** Titles that count as a decision maker. Defaults to the owner and executive titles above. */
        decision_maker_titles: z.array(z.string().trim().min(2).max(60)).min(1).max(12).optional(),
        headcount_min: z.number().int().min(1).max(1_000_000).optional(),
        headcount_max: z.number().int().min(1).max(1_000_000).optional(),
        /** A company fits when its LinkedIn industry contains one of these words. */
        industries: z.array(z.string().trim().min(2).max(80)).max(10).optional(),
        daily_target: z.number().int().min(1).max(50).default(14),
        max_people_per_company: z.number().int().min(1).max(3).default(2),
        /**
         * Where the daily leads come from (2026-11-19). hiring: companies hiring for the job keywords (the original source, on unless switched
         * off). posts: people who posted about the problem, found with post_keywords. champions: people who already know you (they replied
         * or accepted) and just started a new job at a company that fits.
         */
        sources: z.object({ hiring: z.boolean().optional(), posts: z.boolean().optional(), champions: z.boolean().optional() }).strict().optional(),
        /** Phrases people write in a post when they have the problem you solve ("outbound is not working"). Used by the posts source. */
        post_keywords: z.array(z.string().trim().min(3).max(80)).max(5).optional(),
    })
    .refine((v) => v.sources?.hiring === false || v.job_keywords.length > 0, {
        message: "job_keywords: add at least one job that signals a buyer (or switch the hiring source off)",
        path: ["job_keywords"],
    })
    .refine((v) => !v.sources?.posts || (v.post_keywords?.length ?? 0) > 0, {
        message: "post_keywords: add at least one phrase people write when they have the problem",
        path: ["post_keywords"],
    })
    .refine((v) => v.sources?.hiring !== false || v.sources?.posts === true || v.sources?.champions === true, {
        message: "sources: keep at least one source on",
        path: ["sources"],
    })
    .refine((v) => v.headcount_min === undefined || v.headcount_max === undefined || v.headcount_min <= v.headcount_max, {
        message: "headcount_min must not be above headcount_max",
        path: ["headcount_min"],
    });

export type Icp = z.infer<typeof icpSchema>;

export type IcpSource = "champions" | "posts" | "hiring";
/** The sources a sheet runs, in the order they fill the day's target: the warmest first. Hiring is on unless switched off. */
export function icpSources(icp: Icp): IcpSource[] {
    const out: IcpSource[] = [];
    if (icp.sources?.champions === true) out.push("champions");
    if (icp.sources?.posts === true && (icp.post_keywords?.length ?? 0) > 0) out.push("posts");
    if (icp.sources?.hiring !== false) out.push("hiring");
    return out;
}

/** The ICP from a JSON string or object, or null when it is missing or invalid. */
export function parseIcp(raw: unknown): Icp | null {
    if (raw === null || raw === undefined || raw === "") return null;
    let value: unknown = raw;
    if (typeof raw === "string") {
        try { value = JSON.parse(raw); } catch { return null; }
    }
    const parsed = icpSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/**
 * How far the company filters are loosened when a day's target is not reached with the strict ICP. Level 0 is the ICP as written, level 1 ignores the
 * industry list, level 2 also widens the headcount range (half the minimum, double the maximum). The decision-maker rules never relax.
 */
export type RelaxLevel = 0 | 1 | 2;
export function relaxIcp(icp: Icp, level: RelaxLevel): Icp {
    if (level <= 0) return icp;
    const out: Icp = { ...icp, industries: undefined };
    if (level >= 2) {
        if (icp.headcount_min !== undefined) out.headcount_min = Math.max(1, Math.floor(icp.headcount_min / 2));
        if (icp.headcount_max !== undefined) out.headcount_max = Math.min(1_000_000, Math.ceil(icp.headcount_max * 2));
    }
    return out;
}

export interface CompanyFacts {
    employee_count: number | null;
    industry: string | null;
}

/** Why a company does not fit the ICP ("headcount", "no_headcount", "industry"), or null when it fits. */
export function icpMismatch(company: CompanyFacts, icp: Icp): "headcount" | "no_headcount" | "industry" | null {
    if (icp.headcount_min !== undefined || icp.headcount_max !== undefined) {
        if (company.employee_count === null || !Number.isFinite(company.employee_count)) return "no_headcount";
        if (icp.headcount_min !== undefined && company.employee_count < icp.headcount_min) return "headcount";
        if (icp.headcount_max !== undefined && company.employee_count > icp.headcount_max) return "headcount";
    }
    if (icp.industries && icp.industries.length > 0) {
        const industry = (company.industry ?? "").toLowerCase();
        if (!industry || !icp.industries.some((i) => industry.includes(i.toLowerCase()))) return "industry";
    }
    return null;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A LinkedIn people-search query for the titles: one distinctive word per title, at most six, joined with OR (`CEO OR Founder OR
 * Owner OR President OR VP OR Director`). Measured on real companies, quoted phrases returned 0 people for every company, and so did
 * ten or more terms or several multi-word titles, while six single words returned decision makers. The search is only a net:
 * isDecisionMaker checks every headline against the full titles afterwards.
 */
export function decisionMakerQuery(icp: Icp): string {
    const titles = icp.decision_maker_titles ?? DEFAULT_DECISION_MAKER_TITLES;
    const words: string[] = [];
    for (const title of titles) {
        const parts = title.trim().split(/[\s-]+/).filter((w) => w && !FILLER_WORDS.has(w.toLowerCase()));
        // "Managing Director" -> Director, "Head of" -> Head, "Co-Founder" -> Founder
        const word = parts.length > 1 && /^(head|chief)$/i.test(parts[0]) ? parts[0] : parts[parts.length - 1];
        if (word && !words.some((w) => w.toLowerCase() === word.toLowerCase())) words.push(word);
        if (words.length >= MAX_QUERY_WORDS) break;
    }
    return words.join(" OR ");
}

/** True when a headline carries one of the decision-maker titles as a whole word or phrase. */
export function isDecisionMaker(headline: unknown, icp: Icp): boolean {
    if (typeof headline !== "string" || !headline.trim()) return false;
    const titles = icp.decision_maker_titles ?? DEFAULT_DECISION_MAKER_TITLES;
    return titles.some((t) => new RegExp(`(^|[^a-z0-9])${escapeRegex(t.trim())}($|[^a-z0-9])`, "i").test(headline));
}

/** Roles that carry a title word but are not the person who decides (only applied to the default titles). */
const NOT_DECISION_MAKERS = /chief of staff|product owner|project owner|\bassistant\b|\bintern\b|\bstudent\b|\banalyst\b|\bcoordinator\b/i;
const OWNER_LEVEL = /(^|[^a-z0-9])(ceo|founder|co-?founder|owner|president|managing (director|partner)|chief [a-z ]{2,30} officer|c[a-z]o)($|[^a-z0-9])/i;
const HEAD_LEVEL = /(^|[^a-z0-9])(vp|vice[\s-]+president|head of|general manager|partner)($|[^a-z0-9])/i;

/**
 * How senior a decision maker a headline shows: 4 owner or chief officer, 3 VP or head of, 2 director, 0 not a decision maker.
 * With titles the user chose, any match is a 3 (they asked for it) and nothing is excluded.
 */
/** The very top of a company: who a "decision maker" means first (above other chief officers). */
const TOP_LEVEL = /(^|[^a-z0-9])(ceo|chief executive( officer)?|founder|co-?founder|owner|president|managing (director|partner))($|[^a-z0-9])/i;

/**
 * The rank of a person with titles the user chose themselves. Every match is a fit (rank 3 or more: the user decides who counts), but the
 * most senior come first: founder, CEO, owner or president (4.5), another chief officer (4), VP or head (3.5), any other chosen title (3).
 * Read from the part of the headline that holds the matching title, so "Consultant to CEOs" or "Advisor | ex-CEO" do not jump the queue.
 * 2026-11-18: a Shipday consultant was taken over Shipday's co-founder and CEO because both ranked the same and LinkedIn listed him first.
 */
function chosenTitleRank(headline: string, icp: Icp): number {
    const sections = headline.split(/\s*[|•·●]\s*/).map((x) => x.trim()).filter(Boolean);
    const segment = sections.find((x) => isDecisionMaker(x, icp)) ?? headline;
    if (NOT_DECISION_MAKERS.test(segment) || /\b(to|for|of) (the )?(ceo|founder|owner|president)s?\b/i.test(segment)) return 3;
    const noVice = segment.replace(/vice[\s-]+president/gi, " ");
    if (TOP_LEVEL.test(noVice)) return 4.5;
    if (OWNER_LEVEL.test(noVice)) return 4;
    if (HEAD_LEVEL.test(segment)) return 3.5;
    return 3;
}

export function decisionMakerRank(headline: unknown, icp: Icp): number {
    if (!isDecisionMaker(headline, icp)) return 0;
    if (icp.decision_maker_titles) return chosenTitleRank(String(headline), icp);
    const text = String(headline);
    if (NOT_DECISION_MAKERS.test(text)) return 0;
    // "Vice President" must not count as "President"
    if (OWNER_LEVEL.test(text.replace(/vice[\s-]+president/gi, " "))) return 4;
    if (HEAD_LEVEL.test(text)) return 3;
    return 2;
}
