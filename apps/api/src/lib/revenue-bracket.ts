/**
 * LinkedIn's own revenue bracket for one company, from a Sales Navigator company search. Pure.
 *
 * Measured on real companies: a search by company name alone does not reliably return the company, but the name together with a
 * headcount filter around its known size and a wide annual-revenue filter did, for all four tried, and the match is by company id so a
 * look-alike name is never taken. The revenue filter also means companies LinkedIn has no revenue range for do not appear: a miss is
 * normal and falls back to our estimate.
 */

/** LinkedIn's headcount buckets. Above 10,000 employees no lookup is made (the estimate covers those). */
const BUCKETS: Array<{ min: number; max: number }> = [
    { min: 1, max: 10 }, { min: 11, max: 50 }, { min: 51, max: 200 }, { min: 201, max: 500 }, { min: 501, max: 1000 }, { min: 1001, max: 5000 }, { min: 5001, max: 10000 },
];

/** The bucket a headcount falls in and the ones next to it, since LinkedIn's count and ours can differ a little. Empty when out of range. */
export function bucketsAround(count: number | null | undefined): Array<{ min: number; max: number }> {
    if (typeof count !== "number" || !Number.isFinite(count) || count < 1) return [];
    const i = BUCKETS.findIndex((b) => count >= b.min && count <= b.max);
    return i < 0 ? [] : BUCKETS.slice(Math.max(0, i - 1), i + 2);
}

/** The search body for a company, or null when there is no name or no usable headcount. */
export function bracketSearchBody(name: string | null | undefined, headcount: number | null | undefined): Record<string, unknown> | null {
    const keywords = (name ?? "").trim();
    const headcountBuckets = bucketsAround(headcount);
    if (!keywords || headcountBuckets.length === 0) return null;
    return { api: "sales_navigator", category: "companies", keywords, annual_revenue: { min: 0, max: 1000, currency: "USD" }, headcount: headcountBuckets };
}

/** The revenue range (millions of US dollars) of the result with this company id, or null. */
export function pickBracket(items: unknown, companyId: string): { min: number; max: number } | null {
    if (!Array.isArray(items)) return null;
    const hit = items.find((it: any) => String(it?.id ?? "") === companyId);
    const min = Number(hit?.revenue_range?.min);
    const max = Number(hit?.revenue_range?.max);
    if (!hit?.revenue_range || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
    return { min, max };
}
