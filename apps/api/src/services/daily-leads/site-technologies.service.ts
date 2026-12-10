import { execute, queryOne } from "@plutomis/db";
import { fetchPublicHtml } from "../../lib/public-fetch.js";
import { findSiteTechnologies } from "../../lib/site-technologies.js";
import type { Technology } from "../../lib/technologies.js";
import type { CompanyProfile } from "./company-profile.service.js";

/** A company changes its website tools rarely. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A site that could not be read is tried again after a week, not every day. */
const FAILED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const siteTechnologiesEnabled = () => process.env.SITE_TECH_ENABLED !== "false";

/**
 * The technologies a company's own website loads, cached for 30 days. Reads only the home page, only from a public address
 * (lib/public-fetch.ts), and never throws: a site that cannot be read gives an empty list and is retried in a week.
 */
export async function getSiteTechnologies(company: CompanyProfile): Promise<{ technologies: Technology[]; fetched: boolean }> {
    if (!siteTechnologiesEnabled() || !company.website) return { technologies: [], fetched: false };
    try {
        const cached = await queryOne("SELECT technologies, ok, fetched_at FROM company_site_tech WHERE company_id = ? LIMIT 1", [company.company_id]);
        if (cached?.fetched_at && Date.now() - new Date(cached.fetched_at).getTime() < (cached.ok ? TTL_MS : FAILED_TTL_MS)) {
            try { const parsed = JSON.parse(cached.technologies ?? "[]"); return { technologies: Array.isArray(parsed) ? parsed : [], fetched: false }; } catch { return { technologies: [], fetched: false }; }
        }
        const page = await fetchPublicHtml(company.website);
        const technologies = page ? findSiteTechnologies(page.html) : [];
        await execute(
            `INSERT INTO company_site_tech (company_id, technologies, ok, fetched_at) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE technologies = VALUES(technologies), ok = VALUES(ok), fetched_at = VALUES(fetched_at)`,
            [company.company_id, JSON.stringify(technologies), page ? 1 : 0, new Date()],
        );
        return { technologies, fetched: true };
    } catch {
        return { technologies: [], fetched: false };
    }
}
