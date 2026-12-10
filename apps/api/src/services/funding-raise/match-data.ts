/**
 * Fund facts the matching reads: the fund card, the portfolio facts per fund and the portfolio rows that may be a listed competitor.
 * Plain lookups, no JOIN between tables (collations may differ). All values are bound parameters.
 */
import { query } from "@plutomis/db";
import { COLD_OUTREACH, CONTACT_METHODS, fundTypeOf, csv } from "../fundraising/funds.service.js";
import { confirmedSql } from "../fundraising/evidence.js";
import { competitorHits, hostOf, type CompetitorHit, type PortfolioStats } from "./matching.js";

export interface FundCard {
    id: string; slug: string; name: string; fund_type: string; country: string;
    stages: string[]; sectors: string[]; cheque_min_usd: number | null; cheque_max_usd: number | null;
    contact_method: string | null; cold_outreach: string | null; verified: boolean;
}
export const FUND_COLUMNS = "id, slug, name, fund_type, country, stages, sectors, cheque_min_usd, cheque_max_usd, contact_method, cold_outreach, investing_status, reviewed_at";

const int = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export const fundCardOf = (r: any): FundCard => ({
    id: String(r.id), slug: String(r.slug), name: String(r.name), fund_type: fundTypeOf(r.fund_type), country: String(r.country ?? ""),
    stages: csv(r.stages), sectors: csv(r.sectors), cheque_min_usd: int(r.cheque_min_usd), cheque_max_usd: int(r.cheque_max_usd),
    contact_method: (CONTACT_METHODS as readonly string[]).includes(r.contact_method) ? r.contact_method : null,
    cold_outreach: (COLD_OUTREACH as readonly string[]).includes(r.cold_outreach) ? r.cold_outreach : null,
    verified: !!r.reviewed_at,
});

const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const likeEsc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Portfolio facts per fund (rows whose name was not found on the fund's page, evidence 'unconfirmed', are never counted): deals, deals that carry a sector (by sector), newest stated year. Funds with no deals are absent from the map. */
export async function portfolioStatsFor(fundIds: string[]): Promise<Map<string, PortfolioStats>> {
    const out = new Map<string, PortfolioStats>();
    // 400 ids per query: MariaDB turns an IN list of 1,000 values or more into a materialised table, which is many times slower here
    for (const part of chunk([...new Set(fundIds)], 400)) {
        const rows = await query<any>(
            `SELECT fund_id, sector, COUNT(*) AS n, MAX(NULLIF(year, 0)) AS last_year FROM vc_portfolio WHERE fund_id IN (${part.map(() => "?").join(",")}) AND ${confirmedSql()} GROUP BY fund_id, sector`,
            part,
        );
        for (const r of rows) {
            const id = String(r.fund_id);
            const s = out.get(id) ?? { deals: 0, labelled: 0, bySector: {}, last_year: null };
            const n = Number(r.n);
            s.deals += n;
            if (r.sector) { s.labelled += n; s.bySector[String(r.sector)] = (s.bySector[String(r.sector)] ?? 0) + n; }
            const ly = r.last_year === null || r.last_year === undefined ? null : Number(r.last_year);
            if (ly && (s.last_year === null || ly > s.last_year)) s.last_year = ly;
            out.set(id, s);
        }
    }
    return out;
}

/**
 * Portfolio facts for the funds of one scoring chunk, read as ONE range scan of vc_portfolio over [firstId, lastId] (the chunk's ids are an ordered slice of
 * the directory) and aggregated here; rows of funds in the range that are not in `wanted` are skipped. Far cheaper than an IN list of many ids.
 */
export async function portfolioStatsBetween(firstId: string, lastId: string, wanted: Set<string>): Promise<Map<string, PortfolioStats>> {
    const out = new Map<string, PortfolioStats>();
    const rows = await query<any>(`SELECT fund_id, sector, year FROM vc_portfolio WHERE fund_id >= ? AND fund_id <= ? AND ${confirmedSql()}`, [firstId, lastId]);
    for (const r of rows) {
        const id = String(r.fund_id);
        if (!wanted.has(id)) continue;
        const s = out.get(id) ?? { deals: 0, labelled: 0, bySector: {}, last_year: null };
        s.deals++;
        if (r.sector) { s.labelled++; s.bySector[String(r.sector)] = (s.bySector[String(r.sector)] ?? 0) + 1; }
        const y = Number(r.year);
        if (y > 0 && (s.last_year === null || y > s.last_year)) s.last_year = y;
        out.set(id, s);
    }
    return out;
}

/**
 * Portfolio rows that may be one of the listed competitors, per fund. The query is a coarse prefix filter on the first word of each name (or the
 * domain), then competitorHits() confirms with exact normalised names, so "Stripe" never matches "Stripes".
 */
export async function competitorHitsFor(competitors: string[], fundIds?: Set<string>): Promise<Map<string, CompetitorHit[]>> {
    const out = new Map<string, CompetitorHit[]>();
    const names = competitors.map((c) => c.trim()).filter(Boolean).slice(0, 20);
    if (!names.length) return out;
    const conds: string[] = [];
    const params: string[] = [];
    for (const c of names) {
        const host = hostOf(c);
        if (host) { conds.push("company_url LIKE ?"); params.push(`%${likeEsc(host)}%`); continue; }
        const first = c.split(/[^A-Za-z0-9]+/).filter(Boolean)[0];
        if (first && first.length >= 2) { conds.push("company LIKE ?"); params.push(`${likeEsc(first)}%`); }
    }
    if (!conds.length) return out;
    // a few funds (the snapshot of one target): read only their rows, through the fund index, instead of the whole portfolio table
    const few = fundIds && fundIds.size > 0 && fundIds.size <= 400 ? [...fundIds] : null;
    const rows = await query<any>(
        `SELECT fund_id, company, company_url, year FROM vc_portfolio WHERE (${conds.join(" OR ")}) AND ${confirmedSql()}${few ? ` AND fund_id IN (${few.map(() => "?").join(",")})` : ""} LIMIT 20000`,
        few ? [...params, ...few] : params,
    );
    const byFund = new Map<string, any[]>();
    for (const r of rows) {
        const id = String(r.fund_id);
        if (fundIds && !fundIds.has(id)) continue;
        byFund.set(id, [...(byFund.get(id) ?? []), { company: String(r.company), company_url: r.company_url ?? null, year: Number(r.year) > 0 ? Number(r.year) : null }]);
    }
    for (const [id, list] of byFund) {
        const hits = competitorHits(names, list);
        if (hits.length) out.set(id, hits);
    }
    return out;
}

/** The columns the scorer needs (not the whole fund card): kept short because a run reads every fund of the directory, 1,000 at a time. */
export const SCORE_COLUMNS = "id, name, stages, sectors, cheque_min_usd, cheque_max_usd, country, cold_outreach, contact_method, investing_status, reviewed_at";
