/**
 * How well a fund person or a portfolio company is backed (migration 114, column `evidence`).
 *
 *   page         the name was found in the fund's own saved page text (every row that existed before the column)
 *   unconfirmed  AI extraction produced the name but it was NOT found in that text. Kept in the database, treated as lower trust everywhere:
 *                hidden from lists by default, never used by matching, intro paths, saved lists, outreach or exports.
 *
 * Pure helpers with no database access, used by the importers, the readers and the consumers of vc_fund_people and vc_portfolio.
 */
export const EVIDENCE = ["page", "unconfirmed"] as const;
export type Evidence = (typeof EVIDENCE)[number];
export const DEFAULT_EVIDENCE: Evidence = "page";

/** The SQL condition every consumer that must ignore unconfirmed rows adds. A fixed string (no values), `alias` is a trusted literal like "x" or "". */
export const confirmedSql = (alias = ""): string => `${alias ? `${alias}.` : ""}evidence = 'page'`;

/**
 * The evidence of an importer row. Missing, null or empty means 'page'. Anything else must be one of the two values (case and spaces ignored) or the
 * row is rejected: a typo must never silently become trusted data.
 */
export function parseEvidence(v: unknown): { ok: true; evidence: Evidence } | { ok: false; reason: string } {
    if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { ok: true, evidence: DEFAULT_EVIDENCE };
    const k = typeof v === "string" ? v.trim().toLowerCase() : "";
    if ((EVIDENCE as readonly string[]).includes(k)) return { ok: true, evidence: k as Evidence };
    return { ok: false, reason: `evidence "${String(v)}" is not one of ${EVIDENCE.join(", ")}` };
}

/** What a re-import stores: page wins. A stored page row is never downgraded, an unconfirmed row is upgraded by a page row. */
export const mergeEvidence = (stored: Evidence | string | null | undefined, incoming: Evidence): Evidence => (stored === "page" || incoming === "page" ? "page" : "unconfirmed");

/** The query flag `include_unconfirmed`: true only for 1 / true (default false). */
export const wantsUnconfirmed = (v: unknown): boolean => v === true || v === "1" || v === "true";
