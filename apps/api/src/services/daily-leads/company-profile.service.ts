import { execute, queryOne } from "@plutomis/db";
import { unipileFetch } from "../../lib/unipile.js";
import { hostOf, isCompanySiteHost } from "../../lib/profile-contact.js";
import { classifyUnipileError } from "../../lib/linkedin-limits.js";

/** Headcount moves slowly and LinkedIn limits company lookups, so a company is fetched once a month. */
const PROFILE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 15000;

export interface CompanyProfile {
    company_id: string;
    name: string | null;
    website: string | null;
    domain: string | null;
    employee_count: number | null;
    headcount_growth_12m: number | null;
    founded_year: number | null;
    industry: string | null;
}

/** Reads the fields we use out of a Unipile LinkedIn company record. Pure. */
export function parseCompanyRecord(company: any): Omit<CompanyProfile, "company_id"> {
    const count = typeof company?.employee_count === "number" && Number.isFinite(company.employee_count) && company.employee_count > 0 ? Math.round(company.employee_count) : null;

    const graph = company?.insights?.employeesCount?.growthGraph;
    const twelve = Array.isArray(graph) ? graph.find((g: any) => Number(g?.monthRange) === 12) : null;
    const growth = typeof twelve?.growthPercentage === "number" && Number.isFinite(twelve.growthPercentage) ? Math.round(twelve.growthPercentage) : null;

    const year = String(company?.foundation_date ?? company?.founded ?? "").match(/\b(1[89]\d\d|20\d\d)\b/);
    const industry = Array.isArray(company?.industry) ? company.industry[0] : company?.industry;

    const rawSite = typeof company?.website === "string" ? company.website : Array.isArray(company?.websites) ? company.websites[0] : null;
    const host = hostOf(rawSite);
    const domain = isCompanySiteHost(host) ? host : null;

    return {
        name: typeof company?.name === "string" ? company.name.slice(0, 255) : null,
        website: domain ? String(rawSite).trim().slice(0, 500) : null,
        domain,
        employee_count: count,
        headcount_growth_12m: growth,
        founded_year: year ? Number(year[1]) : null,
        industry: typeof industry === "string" && industry.trim() ? industry.trim().slice(0, 160) : null,
    };
}

/**
 * A LinkedIn company's facts: from our cache when fetched in the last 30 days, otherwise one Unipile lookup that is then cached.
 * Throws LinkedInRateLimited on a 429 so the caller can stop; other failures throw as they are and are not cached.
 * `beforeFetch` runs right before a real LinkedIn call, and may throw to refuse it (the daily call budget).
 */
export async function getCompanyProfile(companyId: string, unipileAccountId: string, beforeFetch?: () => Promise<void>): Promise<{ profile: CompanyProfile; fetched: boolean }> {
    const cached = await queryOne("SELECT * FROM linkedin_companies WHERE company_id = ? LIMIT 1", [companyId]);
    if (cached?.profile_fetched_at && Date.now() - new Date(cached.profile_fetched_at).getTime() < PROFILE_TTL_MS) {
        return {
            fetched: false,
            profile: {
                company_id: companyId,
                name: cached.name ?? null,
                website: cached.website ?? null,
                domain: cached.domain ?? null,
                employee_count: cached.employee_count ?? null,
                headcount_growth_12m: cached.headcount_growth_12m ?? null,
                founded_year: cached.founded_year ?? null,
                industry: cached.industry ?? null,
            },
        };
    }

    // only a real LinkedIn call needs the caller's permission (cache hits are free)
    if (beforeFetch) await beforeFetch();
    let record: any;
    try {
        record = await unipileFetch(
            `/api/v1/linkedin/company/${encodeURIComponent(companyId)}?account_id=${encodeURIComponent(unipileAccountId)}`,
            { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) },
        );
    } catch (err) {
        throw classifyUnipileError(err);
    }

    const facts = parseCompanyRecord(record);
    const now = new Date();
    await execute(
        `INSERT INTO linkedin_companies (company_id, name, website, domain, employee_count, headcount_growth_12m, founded_year, industry, profile_fetched_at, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), website = VALUES(website), domain = VALUES(domain), employee_count = VALUES(employee_count),
           headcount_growth_12m = VALUES(headcount_growth_12m), founded_year = VALUES(founded_year), industry = VALUES(industry),
           profile_fetched_at = VALUES(profile_fetched_at), fetched_at = VALUES(fetched_at)`,
        [companyId, facts.name, facts.website, facts.domain, facts.employee_count, facts.headcount_growth_12m, facts.founded_year, facts.industry, now, now],
    );
    return { fetched: true, profile: { company_id: companyId, ...facts } };
}
