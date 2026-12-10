/** Vocabularies of the portfolio data (validated in code, not by ENUM columns, so adding one needs no migration). Same lists as the fund directory. */
export const SECTORS = [
    "b2b_saas", "ai", "fintech", "consumer", "d2c", "healthtech", "edtech", "deeptech", "climate", "enterprise", "logistics", "agritech", "web3", "gaming", "mobility", "generalist",
] as const;
export const STAGES = ["pre_seed", "seed", "series_a", "series_b", "growth"] as const;

export const MIN_YEAR = 1990;
/** A deal may be dated up to next year (an announced round); anything later is a typo. */
export const maxYear = (now: Date): number => now.getUTCFullYear() + 1;

/** "Series A", "series-a" and "series_a" all mean series_a. Returns the vocabulary key, or null when it is not in the list. */
export function normalizeKey(value: unknown, allowed: readonly string[]): string | null {
    if (typeof value !== "string") return null;
    const k = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
    return allowed.includes(k) ? k : null;
}

/** A clean https LinkedIn profile URL (linkedin.com/in/<id>), or null for anything else: a company page, a search link, plain text. */
export function cleanLinkedinProfileUrl(url: unknown): string | null {
    if (typeof url !== "string") return null;
    const m = url.trim().split("?")[0].split("#")[0].match(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([^/\s]+)/i);
    if (!m) return null;
    let id = m[1];
    try { id = decodeURIComponent(id); } catch { /* keep the raw text */ }
    id = id.trim().toLowerCase();
    return id && id.length <= 255 ? `https://www.linkedin.com/in/${id}/` : null;
}
