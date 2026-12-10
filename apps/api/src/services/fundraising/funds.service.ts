/**
 * The VC fund directory (migration 110): search, a fund's profile with its people, and the facets the filters use.
 * Global reference data: every workspace sees the same funds, none can change them (the platform loads them, see import.service.ts).
 * All values reach SQL as bound parameters; the only text built here is fixed.
 */
import { query, queryOne } from "@plutomis/db";
import { confirmedSql } from "./evidence.js";

export const STAGES = ["pre_seed", "seed", "series_a", "series_b", "growth"] as const;
export type FundStage = (typeof STAGES)[number];
export const STAGE_LABELS: Record<FundStage, string> = { pre_seed: "Pre-seed", seed: "Seed", series_a: "Series A", series_b: "Series B", growth: "Growth" };

export const SECTORS = [
    "b2b_saas", "ai", "fintech", "consumer", "d2c", "healthtech", "edtech", "deeptech", "climate", "enterprise", "logistics", "agritech", "web3", "gaming", "mobility", "generalist",
] as const;
export type FundSector = (typeof SECTORS)[number];
export const SECTOR_LABELS: Record<FundSector, string> = {
    b2b_saas: "B2B SaaS", ai: "AI", fintech: "Fintech", consumer: "Consumer", d2c: "D2C", healthtech: "Healthtech", edtech: "Edtech", deeptech: "Deeptech", climate: "Climate",
    enterprise: "Enterprise", logistics: "Logistics", agritech: "Agritech", web3: "Web3", gaming: "Gaming", mobility: "Mobility", generalist: "Generalist",
};

export const FUND_TYPES = ["vc", "accelerator", "incubator", "angel_network", "corporate_vc", "family_office", "growth_equity", "government", "angel_investor", "other"] as const;
export type FundType = (typeof FUND_TYPES)[number];
export const FUND_TYPE_LABELS: Record<FundType, string> = {
    vc: "Venture capital", accelerator: "Accelerator", incubator: "Incubator", angel_network: "Angel network", corporate_vc: "Corporate VC",
    family_office: "Family office", growth_equity: "Growth equity", government: "Government programme", angel_investor: "Angel investor", other: "Other",
};
export const fundTypeOf = (v: unknown): FundType => ((FUND_TYPES as readonly string[]).includes(String(v)) ? (v as FundType) : "vc");

export const CONTACT_METHODS = ["email", "deck", "intros"] as const;
export type ContactMethod = (typeof CONTACT_METHODS)[number];
export const CONTACT_METHOD_LABELS: Record<ContactMethod, string> = { email: "Prefers email", deck: "Send a deck", intros: "Prefers warm intros" };
export const COLD_OUTREACH = ["always", "sometimes", "never"] as const;
export type ColdOutreach = (typeof COLD_OUTREACH)[number];
export const COLD_OUTREACH_LABELS: Record<ColdOutreach, string> = { always: "Takes cold outreach", sometimes: "Sometimes takes cold outreach", never: "No cold outreach" };

export const INVESTING_STATUSES = ["active", "selective", "paused", "unknown"] as const;
/** What the app tells the founder about a fund. Only the curated status: nothing is guessed from deals (the portfolio is a later, separate feature). */
export type Investing = (typeof INVESTING_STATUSES)[number];
export const investingOf = (status: string | null | undefined): Investing =>
    (INVESTING_STATUSES as readonly string[]).includes(String(status)) ? (status as Investing) : "unknown";

/** Cheque size bands the filter offers (USD). A fund matches a band when its stated range overlaps it; a fund with no range on file never matches. */
export const CHEQUE_BANDS = [
    { key: "under_100k", label: "Under $100k", min: 0, max: 100_000 },
    { key: "100k_500k", label: "$100k to $500k", min: 100_000, max: 500_000 },
    { key: "500k_2m", label: "$500k to $2M", min: 500_000, max: 2_000_000 },
    { key: "2m_10m", label: "$2M to $10M", min: 2_000_000, max: 10_000_000 },
    { key: "10m_plus", label: "$10M and above", min: 10_000_000, max: 9_000_000_000_000 },
] as const;
export type ChequeBand = (typeof CHEQUE_BANDS)[number]["key"];

export interface FundFilters {
    q?: string;
    stage?: string;
    sector?: string;
    /** one type, or several (a list or a comma separated string): funds of any of them */
    fund_type?: string | string[];
    cheque?: string;
    /** only funds that take cold outreach (sometimes or always) */
    cold_outreach?: boolean;
    /** only funds with an email on file, for the fund or for a person at it */
    has_email?: boolean;
    city?: string;
    country?: string;
    /** only funds a person curated as investing now (active or selective) */
    active?: boolean;
    limit?: number;
    offset?: number;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
export const csv = (v: unknown): string[] => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
export const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const int = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** An email is on file for the fund or for someone at it. */
// People whose name was not found on the fund's page (evidence 'unconfirmed', migration 114) are not counted and their email is not "on file": they are lower trust everywhere.
const HAS_EMAIL_SQL = `(f.contact_email IS NOT NULL OR EXISTS (SELECT 1 FROM vc_fund_people x WHERE x.fund_id = f.id AND x.email IS NOT NULL AND ${confirmedSql("x")}))`;
const DM_SQL = `(SELECT COUNT(*) FROM vc_fund_people x WHERE x.fund_id = f.id AND x.decision_maker = 1 AND ${confirmedSql("x")})`;
const PEOPLE_SQL = `(SELECT COUNT(*) FROM vc_fund_people x WHERE x.fund_id = f.id AND ${confirmedSql("x")})`;
const UNCONFIRMED_SQL = "(SELECT COUNT(*) FROM vc_fund_people x WHERE x.fund_id = f.id AND x.evidence = 'unconfirmed')";

export function summaryOf(r: any) {
    return {
        id: String(r.id),
        slug: String(r.slug),
        name: String(r.name),
        website: r.website ?? null,
        description: r.description ?? null,
        hq_city: r.hq_city ?? null,
        fund_type: fundTypeOf(r.fund_type),
        fund_type_label: FUND_TYPE_LABELS[fundTypeOf(r.fund_type)],
        country: r.country ?? "India",
        stages: csv(r.stages),
        sectors: csv(r.sectors),
        cheque_min_usd: int(r.cheque_min_usd),
        cheque_max_usd: int(r.cheque_max_usd),
        investing: investingOf(r.investing_status),
        people_count: Number(r.people_count ?? 0),
        decision_makers: Number(r.decision_makers ?? 0),
        contact_method: (CONTACT_METHODS as readonly string[]).includes(r.contact_method) ? (r.contact_method as ContactMethod) : null,
        cold_outreach: (COLD_OUTREACH as readonly string[]).includes(r.cold_outreach) ? (r.cold_outreach as ColdOutreach) : null,
        has_email: !!Number(r.has_email ?? 0),
        verified: !!r.reviewed_at,
    };
}
export type FundSummary = ReturnType<typeof summaryOf>;

/** The WHERE clause and bound values of a search. Exported for the unit tests. */
export function whereOf(f: FundFilters): { sql: string; params: any[] } {
    const w: string[] = [];
    const params: any[] = [];
    if (f.q?.trim()) {
        const p = like(f.q.trim().slice(0, 80));
        // the fund's name, city, description and contact email, or the name or email of anyone at it
        w.push(`(f.name LIKE ? OR f.hq_city LIKE ? OR f.description LIKE ? OR f.contact_email LIKE ? OR EXISTS (SELECT 1 FROM vc_fund_people x WHERE x.fund_id = f.id AND ${confirmedSql("x")} AND (x.name LIKE ? OR x.email LIKE ?)))`);
        params.push(p, p, p, p, p, p);
    }
    if (f.stage && (STAGES as readonly string[]).includes(f.stage)) { w.push("FIND_IN_SET(?, f.stages) > 0"); params.push(f.stage); }
    if (f.sector && (SECTORS as readonly string[]).includes(f.sector)) { w.push("FIND_IN_SET(?, f.sectors) > 0"); params.push(f.sector); }
    const types = (Array.isArray(f.fund_type) ? f.fund_type : String(f.fund_type ?? "").split(",")).map((t) => t.trim()).filter((t) => (FUND_TYPES as readonly string[]).includes(t));
    if (types.length) { w.push(`f.fund_type IN (${types.map(() => "?").join(",")})`); params.push(...types); }
    if (f.city?.trim()) { w.push("f.hq_city = ?"); params.push(f.city.trim().slice(0, 120)); }
    if (f.country?.trim()) { w.push("f.country = ?"); params.push(f.country.trim().slice(0, 80)); }
    const band = CHEQUE_BANDS.find((b) => b.key === f.cheque);
    if (band) {
        w.push("(f.cheque_min_usd IS NOT NULL OR f.cheque_max_usd IS NOT NULL) AND COALESCE(f.cheque_min_usd, 0) <= ? AND COALESCE(f.cheque_max_usd, 9000000000000) >= ?");
        params.push(band.max, band.min);
    }
    if (f.active) w.push("f.investing_status IN ('active', 'selective')");
    if (f.cold_outreach) w.push("f.cold_outreach IN ('sometimes', 'always')");
    if (f.has_email) w.push(HAS_EMAIL_SQL);
    return { sql: w.length ? `WHERE ${w.join(" AND ")}` : "", params };
}

/** The most rows a list answer carries: every list of the app loads 50, then asks for the next 50. A bigger limit is clamped, not refused. */
export const MAX_PAGE = 50;
export const pageLimit = (v: unknown) => Math.min(Math.max(Math.trunc(Number(v ?? MAX_PAGE)) || MAX_PAGE, 1), MAX_PAGE);
export const nextOffset = (offset: number, got: number, total: number) => (offset + got < total && got > 0 ? offset + got : null);

// ---- caches of global reference data ---------------------------------------------------------------------------------------------------------------
// The directory is the same for every workspace and changes only when the platform imports funds, so the filter choices and the match counts of a search
// are kept in memory for a short while instead of being counted again on every request (and on every page of a scroll). An import clears them.

/** How long the filter choices (facets) are kept. */
export const FACETS_TTL_MS = 5 * 60_000;
/** How long the number of funds matching a search is kept. */
export const COUNT_TTL_MS = 60_000;
const COUNT_CACHE_MAX = 500;
let facetsCache: { at: number; value: Promise<Facets> } | null = null;
const countCache = new Map<string, { at: number; value: Promise<number> }>();
/** Forget the cached facets and counts (after an import, and in tests). */
export function clearFundCaches() {
    facetsCache = null;
    countCache.clear();
}
/** Counts per search are cached by their SQL and values; a failed count is never kept. */
function countOf(sql: string, params: any[], now = Date.now()): Promise<number> {
    const key = `${sql}\u0000${JSON.stringify(params)}`;
    const hit = countCache.get(key);
    if (hit && now - hit.at < COUNT_TTL_MS) return hit.value;
    const value = queryOne<any>(`SELECT COUNT(*) AS n FROM vc_funds f ${sql}`, params).then((r) => Number(r?.n ?? 0));
    value.catch(() => { if (countCache.get(key)?.value === value) countCache.delete(key); });
    countCache.delete(key);
    countCache.set(key, { at: now, value });
    while (countCache.size > COUNT_CACHE_MAX) countCache.delete(countCache.keys().next().value as string); // the oldest first
    return value;
}

export async function searchFunds(f: FundFilters): Promise<{ items: FundSummary[]; total: number; next_offset: number | null }> {
    const { sql, params } = whereOf(f);
    const limit = pageLimit(f.limit);
    const offset = Math.max(Math.trunc(f.offset ?? 0) || 0, 0);
    // the count and the page are independent: read them at the same time
    const [n, rows] = await Promise.all([
        countOf(sql, params),
        query<any>(
            `SELECT f.*, ${PEOPLE_SQL} AS people_count, ${DM_SQL} AS decision_makers, ${HAS_EMAIL_SQL} AS has_email FROM vc_funds f ${sql} ORDER BY f.name ASC, f.id ASC LIMIT ${limit} OFFSET ${offset}`,
            params,
        ),
    ]);
    return { items: rows.map((r: any) => summaryOf(r)), total: n, next_offset: nextOffset(offset, rows.length, n) };
}

/** The ids of every fund matching the filters (the "save all these funds" action), capped. */
export async function fundIdsMatching(f: FundFilters, cap = 300): Promise<string[]> {
    const { sql, params } = whereOf(f);
    const rows = await query<any>(`SELECT f.id FROM vc_funds f ${sql} ORDER BY f.name ASC LIMIT ${Math.min(Math.max(Math.trunc(cap) || 1, 1), 500)}`, params);
    return rows.map((r: any) => String(r.id));
}

export type Facets = Awaited<ReturnType<typeof readFacets>>;

/** The filter choices and the cities on file. Global, so kept for FACETS_TTL_MS; a failed read is never kept. */
export function facets(now = Date.now()): Promise<Facets> {
    if (facetsCache && now - facetsCache.at < FACETS_TTL_MS) return facetsCache.value;
    const value = readFacets();
    value.catch(() => { if (facetsCache?.value === value) facetsCache = null; });
    facetsCache = { at: now, value };
    return value;
}

async function readFacets() {
    const [cities, total, types] = await Promise.all([
        query<any>("SELECT hq_city AS city, COUNT(*) AS n FROM vc_funds WHERE hq_city IS NOT NULL AND hq_city <> '' GROUP BY hq_city ORDER BY n DESC, hq_city ASC LIMIT 60"),
        queryOne<any>("SELECT COUNT(*) AS n FROM vc_funds"),
        query<any>("SELECT fund_type, COUNT(*) AS n FROM vc_funds GROUP BY fund_type"),
    ]);
    const typeCount = new Map(types.map((t: any) => [String(t.fund_type), Number(t.n)]));
    return {
        total: Number(total?.n ?? 0),
        types: FUND_TYPES.map((k) => ({ key: k, label: FUND_TYPE_LABELS[k], funds: typeCount.get(k) ?? 0 })),
        stages: STAGES.map((k) => ({ key: k, label: STAGE_LABELS[k] })),
        sectors: SECTORS.map((k) => ({ key: k, label: SECTOR_LABELS[k] })),
        cheques: CHEQUE_BANDS.map((b) => ({ key: b.key, label: b.label })),
        cities: cities.map((c: any) => ({ city: String(c.city), funds: Number(c.n) })),
    };
}

const personOf = (p: any) => ({
    id: String(p.id), name: String(p.name), title: p.title ?? null, kind: p.kind ?? "partner", decision_maker: !!p.decision_maker,
    linkedin_url: p.linkedin_url ?? null, email: p.email ?? null, twitter_url: p.twitter_url ?? null, has_linkedin: !!p.profile_id, source_url: p.source_url ?? null, verified: !!p.reviewed_at,
    /** 'page' (the name was found on the fund's own page) or 'unconfirmed' (it was not; shown only when asked for) */
    evidence: p.evidence === "unconfirmed" ? ("unconfirmed" as const) : ("page" as const),
});
const PEOPLE_ORDER = "ORDER BY decision_maker DESC, name ASC, id ASC";

/**
 * One page of a fund's people (decision makers first, then A to Z). Null when the slug is unknown. People whose name was not found on the fund's page
 * (evidence 'unconfirmed') are left out unless `include_unconfirmed` is set. `total` follows that filter; `unconfirmed_total` is how many unconfirmed people the fund has either way
 * (the screen says "12 more not found on the fund's page").
 */
export async function fundPeople(slug: string, q: { limit?: number; offset?: number; include_unconfirmed?: boolean } = {}) {
    const fund = await queryOne<any>("SELECT id FROM vc_funds WHERE slug = ? LIMIT 1", [slug]);
    if (!fund) return null;
    const limit = pageLimit(q.limit);
    const offset = Math.max(Math.trunc(Number(q.offset ?? 0)) || 0, 0);
    const where = q.include_unconfirmed ? "fund_id = ?" : `fund_id = ? AND ${confirmedSql()}`;
    const [total, rows, unconfirmed] = await Promise.all([
        queryOne<any>(`SELECT COUNT(*) AS n FROM vc_fund_people WHERE ${where}`, [fund.id]),
        query<any>(`SELECT * FROM vc_fund_people WHERE ${where} ${PEOPLE_ORDER} LIMIT ${limit} OFFSET ${offset}`, [fund.id]),
        queryOne<any>("SELECT COUNT(*) AS n FROM vc_fund_people WHERE fund_id = ? AND evidence = 'unconfirmed'", [fund.id]),
    ]);
    const n = Number(total?.n ?? 0);
    return { items: rows.map(personOf), total: n, unconfirmed_total: Number(unconfirmed?.n ?? 0), next_offset: nextOffset(offset, rows.length, n) };
}

/** The fund with its first 50 people (confirmed ones only: `people_unconfirmed` says how many more were not found on the fund's page, they come from /people?include_unconfirmed=1). `people_total` and `people_without_linkedin` (decision makers) come from the whole team; the rest of the team is /funds/:slug/people. */
export async function fundProfile(slug: string) {
    const row = await queryOne<any>(`SELECT f.*, ${PEOPLE_SQL} AS people_count, ${DM_SQL} AS decision_makers, ${HAS_EMAIL_SQL} AS has_email, ${UNCONFIRMED_SQL} AS people_unconfirmed FROM vc_funds f WHERE f.slug = ? LIMIT 1`, [slug]);
    if (!row) return null;
    const [people, noLi] = await Promise.all([
        query<any>(`SELECT * FROM vc_fund_people WHERE fund_id = ? AND ${confirmedSql()} ${PEOPLE_ORDER} LIMIT ${MAX_PAGE}`, [row.id]),
        queryOne<any>(`SELECT COUNT(*) AS n FROM vc_fund_people WHERE fund_id = ? AND ${confirmedSql()} AND decision_maker = 1 AND (profile_id IS NULL OR profile_id = '')`, [row.id]),
    ]);
    return {
        ...summaryOf(row),
        linkedin_url: row.linkedin_url ?? null,
        contact_email: row.contact_email ?? null,
        twitter_url: row.twitter_url ?? null,
        source_url: row.source_url ?? null,
        reviewed_at: iso(row.reviewed_at),
        people: people.map(personOf),
        people_total: Number(row.people_count ?? people.length),
        people_unconfirmed: Number(row.people_unconfirmed ?? 0),
        people_without_linkedin: Number(noLi?.n ?? 0),
    };
}
