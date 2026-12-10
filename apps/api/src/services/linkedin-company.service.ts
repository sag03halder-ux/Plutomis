import { execute, queryOne } from "@plutomis/db";
import { unipileFetch } from "../lib/unipile.js";
import { hostOf, isCompanySiteHost } from "../lib/profile-contact.js";

/** A company's website rarely changes; "no website listed" is rechecked sooner. */
const FOUND_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 8000;

export interface CompanySite {
    website: string | null;
    domain: string | null;
}

/**
 * The website of a LinkedIn company, from our cache or, once per company, from Unipile
 * (GET /api/v1/linkedin/company/{id}). Best effort: any failure returns null and never throws, so it can sit next to
 * the profile view without ever breaking it. Failures are not cached.
 */
export async function getCompanyWebsite(companyId: string, unipileAccountId: string, log?: any): Promise<CompanySite | null> {
    try {
        const cached = await queryOne("SELECT website, domain, fetched_at FROM linkedin_companies WHERE company_id = ? LIMIT 1", [companyId]);
        if (cached?.fetched_at) {
            const age = Date.now() - new Date(cached.fetched_at).getTime();
            if (age < (cached.website ? FOUND_TTL_MS : MISSING_TTL_MS)) return { website: cached.website ?? null, domain: cached.domain ?? null };
        }

        const company = await unipileFetch(
            `/api/v1/linkedin/company/${encodeURIComponent(companyId)}?account_id=${encodeURIComponent(unipileAccountId)}`,
            { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) },
        );
        const raw = typeof company?.website === "string" ? company.website : Array.isArray(company?.websites) ? company.websites[0] : null;
        const host = hostOf(raw);
        // a company that lists its LinkedIn page or a link hub as its website has no usable site
        const domain = isCompanySiteHost(host) ? host : null;
        const website = domain ? (/^[a-z][a-z0-9+.-]*:\/\//i.test(String(raw).trim()) ? String(raw).trim() : `https://${String(raw).trim()}`).slice(0, 500) : null;

        await execute(
            `INSERT INTO linkedin_companies (company_id, name, website, domain, fetched_at) VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE name = VALUES(name), website = VALUES(website), domain = VALUES(domain), fetched_at = VALUES(fetched_at)`,
            [companyId, typeof company?.name === "string" ? company.name.slice(0, 255) : null, website, domain, new Date()],
        );
        return { website, domain };
    } catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), company_id: companyId }, "[COMPANY] website lookup failed");
        return null;
    }
}
