import { execute, queryOne } from "@plutomis/db";
import { bracketSearchBody, pickBracket } from "../../lib/revenue-bracket.js";
import type { CompanyProfile } from "./company-profile.service.js";

/** A bracket found by LinkedIn is kept this long; a company it had none for is asked again after a month. */
const FOUND_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * LinkedIn's revenue bracket for a company through a Sales Navigator search (`searchSn` makes the call and may throw), cached on the
 * company row. Returns no bracket without a call when the company has no name or no headcount, or when a cached answer is fresh.
 * A failed call throws and is not cached.
 */
export async function getRevenueBracket(
    profile: CompanyProfile,
    searchSn: (body: Record<string, unknown>) => Promise<any>,
): Promise<{ bracket: { min: number; max: number } | null; fetched: boolean }> {
    const cached = await queryOne("SELECT revenue_min_m, revenue_max_m, revenue_checked_at FROM linkedin_companies WHERE company_id = ? LIMIT 1", [profile.company_id]);
    if (cached?.revenue_checked_at) {
        const hasBracket = cached.revenue_min_m !== null && cached.revenue_max_m !== null;
        if (Date.now() - new Date(cached.revenue_checked_at).getTime() < (hasBracket ? FOUND_TTL_MS : MISSING_TTL_MS)) {
            return { bracket: hasBracket ? { min: Number(cached.revenue_min_m), max: Number(cached.revenue_max_m) } : null, fetched: false };
        }
    }
    const body = bracketSearchBody(profile.name, profile.employee_count);
    if (!body) return { bracket: null, fetched: false };
    const res = await searchSn(body);
    const bracket = pickBracket(res?.items, profile.company_id);
    await execute("UPDATE linkedin_companies SET revenue_min_m = ?, revenue_max_m = ?, revenue_checked_at = ? WHERE company_id = ?", [bracket?.min ?? null, bracket?.max ?? null, new Date(), profile.company_id]);
    return { bracket, fetched: true };
}
