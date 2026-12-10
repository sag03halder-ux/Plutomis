/**
 * "Must exclude" keywords for LinkedIn people search. The UI let people mark a keyword "Must exclude" but the
 * request only ever carried the included ones, so excluded words had no effect. LinkedIn's classic search
 * understands boolean operators in the keywords string (the OR already used for fan-out is one), so an
 * exclusion is appended as `NOT "word"`.
 */

function cleanTerm(term: unknown): string {
    // Quotes would end the phrase early; control characters have no place in a query.
    return String(term ?? "").replace(/["\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
}

export function cleanExcludedKeywords(excluded: unknown): string[] {
    if (!Array.isArray(excluded)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of excluded) {
        const term = cleanTerm(raw);
        const key = term.toLowerCase();
        if (term && !seen.has(key)) {
            seen.add(key);
            out.push(term);
        }
    }
    return out.slice(0, 20);
}

/**
 * `(a OR b) NOT "x" NOT "y"`. A query with nothing to exclude from (no included keywords) is returned
 * unchanged: LinkedIn cannot search for "not x" alone.
 */
export function withKeywordExclusions(query: string | undefined | null, excluded: unknown): string | undefined {
    const base = (query ?? "").trim();
    const terms = cleanExcludedKeywords(excluded);
    if (!base) return base || undefined;
    if (terms.length === 0) return base;
    const wrapped = /\b(OR|AND)\b/.test(base) ? `(${base})` : base;
    return `${wrapped} ${terms.map((t) => `NOT "${t}"`).join(" ")}`;
}
