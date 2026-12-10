/**
 * Estimated annual revenue for a company, from its LinkedIn headcount.
 *
 * Revenue is not public for most companies, so this is an estimate and is always shown as one. The table below was fitted on
 * 548 companies whose revenue bracket LinkedIn itself reports (Sales Navigator company search through Unipile, wide
 * annual_revenue filter, 2026-11-01). Regenerate it with scripts/calibrate-revenue-estimate.mjs.
 *
 * What the data showed (5-fold cross-validation):
 *   - headcount carries nearly all of the signal: the likely bracket is exactly LinkedIn's 33% of the time, within one 59%
 *     (guessing the overall middle: 17% and 34%)
 *   - industry added nothing on top of headcount in this sample
 *   - 12-month headcount growth showed no relationship with the bracket (31 companies, correlation -0.05)
 *   - company age leaned negative (26 companies, correlation -0.44), too few to act on
 * So the answer is a range, not a point: the 15th to 85th percentile of each headcount band contains LinkedIn's bracket 82% of
 * the time, and is about 4.7 brackets wide on average. Growth and age are only used to flag a less reliable estimate.
 *
 * We do not always have an answer. With no headcount, or a headcount band fitted on too few companies to say anything (under 5
 * employees: revenue there varies too much), there is no estimate (null) and the product shows "N/A", never a guess.
 */

/** LinkedIn's revenue brackets, millions of USD. */
export const REVENUE_BRACKETS_M: ReadonlyArray<readonly [number, number]> = [
    [0, 0.5], [0.5, 1], [1, 2.5], [2.5, 5], [5, 10], [10, 20], [20, 50], [50, 100], [100, 500], [500, 1000],
];

/** Headcount bands: [from, to). */
const HEADCOUNT_BANDS: ReadonlyArray<readonly [number, number]> = [
    [0, 2], [2, 5], [5, 10], [10, 25], [25, 50], [50, 100], [100, 250], [250, 1000], [1000, Infinity],
];

/** Per headcount band: companies fitted (n) and the bracket index at the 15th (low), 50th (mid) and 85th (high) percentile. */
const REVENUE_TABLE: ReadonlyArray<{ n: number; low: number; mid: number; high: number }> = [
    { n: 12, low: 1, mid: 2, high: 4 },
    { n: 22, low: 1, mid: 2, high: 4 },
    { n: 40, low: 1, mid: 2, high: 4 },
    { n: 53, low: 1, mid: 2, high: 5 },
    { n: 64, low: 1, mid: 3, high: 5 },
    { n: 78, low: 3, mid: 3, high: 5 },
    { n: 103, low: 3, mid: 5, high: 7 },
    { n: 97, low: 4, mid: 7, high: 9 },
    { n: 79, low: 5, mid: 9, high: 9 },
];

/** Bands fitted on fewer companies than this get no estimate at all (N/A). */
const MIN_COMPANIES_FOR_ESTIMATE = 30;
/** Bands fitted on fewer companies than this are reported as low confidence. */
const MIN_COMPANIES_FOR_MEDIUM = 50;
/** What the product shows when there is no estimate. */
export const REVENUE_NOT_AVAILABLE = "N/A";
/** Growth above this (percent over 12 months) or a company this young (years) makes the estimate less reliable. */
const FAST_GROWTH_PERCENT = 50;
const YOUNG_COMPANY_YEARS = 2;

export interface RevenueEstimateInput {
    /** LinkedIn headcount: a number, or text such as "191" or "3.5K+". */
    headcount: unknown;
    /** Headcount growth over the last 12 months, percent. Only flags an unreliable estimate. */
    growth12m?: number | null;
    /** Year the company was founded. Only flags an unreliable estimate. */
    foundedYear?: number | null;
    /** Current year, for tests. */
    now?: Date;
}

export interface RevenueEstimate {
    source: "estimate";
    /** The range, millions of USD: LinkedIn's bracket falls inside it about 81% of the time. */
    min_usd_m: number;
    max_usd_m: number;
    /** The single most likely bracket, millions of USD. */
    likely_min_usd_m: number;
    likely_max_usd_m: number;
    label: string;
    likely_label: string;
    confidence: "low" | "medium";
    /** Why the estimate says what it says. */
    basis: string;
    flags: Array<"fast_growth" | "young_company">;
}

export interface RevenueFromLinkedIn {
    source: "linkedin";
    min_usd_m: number;
    max_usd_m: number;
    label: string;
}

/** "191", "1,200", "3.5K+", 40 -> a number; anything else -> null. */
export function parseHeadcount(value: unknown): number | null {
    if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
    if (typeof value !== "string") return null;
    const m = value.replace(/,/g, "").trim().toUpperCase().match(/^([\d.]+)\s*(K?)\+?$/);
    if (!m) return null;
    const n = Number(m[1]) * (m[2] === "K" ? 1000 : 1);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function formatMoney(millions: number): string {
    if (millions < 1) return `$${Math.round(millions * 1000)}K`;
    return `$${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
}

/** "$1M to $2.5M"; the top bracket reads "$500M or more". */
export function formatRevenueRange(minM: number, maxM: number): string {
    const top = REVENUE_BRACKETS_M[REVENUE_BRACKETS_M.length - 1][1];
    if (maxM >= top) return `${formatMoney(minM)} or more`;
    if (minM <= 0) return `under ${formatMoney(maxM)}`;
    return `${formatMoney(minM)} to ${formatMoney(maxM)}`;
}

export function estimateRevenue(input: RevenueEstimateInput): RevenueEstimate | null {
    const headcount = parseHeadcount(input.headcount);
    if (headcount === null) return null;
    const band = HEADCOUNT_BANDS.findIndex(([from, to]) => headcount >= from && headcount < to);
    if (band < 0) return null;
    const row = REVENUE_TABLE[band];
    if (row.n < MIN_COMPANIES_FOR_ESTIMATE) return null;
    const lowBracket = REVENUE_BRACKETS_M[row.low];
    const highBracket = REVENUE_BRACKETS_M[row.high];
    const midBracket = REVENUE_BRACKETS_M[row.mid];

    const flags: RevenueEstimate["flags"] = [];
    if (typeof input.growth12m === "number" && input.growth12m > FAST_GROWTH_PERCENT) flags.push("fast_growth");
    const year = (input.now ?? new Date()).getFullYear();
    if (typeof input.foundedYear === "number" && input.foundedYear > 1800 && year - input.foundedYear < YOUNG_COMPANY_YEARS) flags.push("young_company");

    const [from, to] = HEADCOUNT_BANDS[band];
    const bandText = to === Infinity ? `${from}+ employees` : `${from} to ${to - 1} employees`;
    return {
        source: "estimate",
        min_usd_m: lowBracket[0],
        max_usd_m: highBracket[1],
        likely_min_usd_m: midBracket[0],
        likely_max_usd_m: midBracket[1],
        label: `Est. ${formatRevenueRange(lowBracket[0], highBracket[1])}`,
        likely_label: `Est. ${formatRevenueRange(midBracket[0], midBracket[1])}`,
        confidence: flags.length === 0 && row.n >= MIN_COMPANIES_FOR_MEDIUM ? "medium" : "low",
        basis: `Companies with ${bandText} on LinkedIn (${row.n} compared)`,
        flags,
    };
}

/** LinkedIn's own bracket when we have it (Sales Navigator), else our estimate from headcount. */
export function resolveRevenue(input: RevenueEstimateInput & { linkedinBracket?: { min: number; max: number } | null }): RevenueFromLinkedIn | RevenueEstimate | null {
    const b = input.linkedinBracket;
    if (b && Number.isFinite(b.min) && Number.isFinite(b.max) && b.max > b.min) {
        return { source: "linkedin", min_usd_m: b.min, max_usd_m: b.max, label: formatRevenueRange(b.min, b.max) };
    }
    return estimateRevenue(input);
}

/** The text to show for a revenue result: its label, or "N/A" when there is none. */
export function revenueLabel(result: RevenueFromLinkedIn | RevenueEstimate | null | undefined): string {
    return result ? result.label : REVENUE_NOT_AVAILABLE;
}
