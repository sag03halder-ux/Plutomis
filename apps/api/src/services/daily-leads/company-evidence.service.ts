import { execute, queryOne } from "@plutomis/db";
import { extractEvidence, type Evidence, type SearchResult } from "../../lib/company-evidence.js";
import type { CompanyProfile } from "./company-profile.service.js";

/** What a company earns or raises rarely changes within a month. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 10000;
/** Pause between the two searches for one company, so a self-hosted search engine is not asked too fast. */
const SEARCH_GAP_MS = 2000;

export const evidenceEnabled = () => !!process.env.SEARXNG_URL;

async function search(base: string, query: string): Promise<SearchResult[]> {
    const url = `${base.replace(/\/$/, "")}/search?${new URLSearchParams({ q: query, format: "json" }).toString()}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`search ${res.status}`);
    const body: any = await res.json();
    return (Array.isArray(body?.results) ? body.results : []).map((r: any) => ({ url: String(r.url ?? ""), title: r.title ?? null, content: r.content ?? null }));
}

/**
 * Revenue and funding lines for a company from a self-hosted search engine (SearXNG), cached for 30 days. Off, and free of any network
 * call, unless SEARXNG_URL is set. Plain queries only: quoted OR lists and `site:` operators returned nothing useful on any engine tried.
 * A failed search returns nothing and is not cached, and never throws.
 */
export async function getCompanyEvidence(company: CompanyProfile, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<Evidence[]> {
    const base = process.env.SEARXNG_URL;
    if (!base || !company.name) return [];
    try {
        const cached = await queryOne("SELECT evidence, fetched_at FROM company_evidence WHERE company_id = ? LIMIT 1", [company.company_id]);
        if (cached?.fetched_at && Date.now() - new Date(cached.fetched_at).getTime() < TTL_MS) {
            try { const parsed = JSON.parse(cached.evidence ?? "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
        }
        const first = await search(base, `"${company.name}" annual revenue`);
        await sleep(SEARCH_GAP_MS);
        const second = await search(base, `"${company.name}" funding raised investors`);
        const evidence = extractEvidence({ name: company.name, domain: company.domain }, [...first, ...second]);
        await execute(
            `INSERT INTO company_evidence (company_id, evidence, fetched_at) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE evidence = VALUES(evidence), fetched_at = VALUES(fetched_at)`,
            [company.company_id, JSON.stringify(evidence), new Date()],
        );
        return evidence;
    } catch {
        return [];
    }
}
