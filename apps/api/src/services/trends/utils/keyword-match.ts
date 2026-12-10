/**
 * Which of a monitor's keywords an article matches (title + summary).
 *
 * Until 2026-11-20 a keyword matched when its exact text appeared anywhere, letters inside other words included. Two problems:
 *   - short keywords matched inside unrelated words: "ai" matched "Chair", "raises" and "said", so an AI monitor took in hundreds of
 *     articles about Tesla, Walmart and oil prices;
 *   - phrases matched only word for word: "freight brokerage", "trucking company" or "carrier operations" rarely appear exactly like that,
 *     so a freight monitor found 5 articles in a week from freight publications that wrote about freight every day.
 * Now every word of a keyword must appear as a whole word, in any order, singular or plural: "freight brokerage" matches "brokerages
 * are squeezed as freight rates fall". Small joining words ("and", "of", "based") are ignored. The AI step afterwards still judges
 * relevance; this only decides what it gets to read.
 */
const STOP_WORDS = new Set(["a", "an", "and", "or", "the", "of", "in", "on", "for", "to", "with", "vs", "based", "s"]);

function wordPattern(word: string): RegExp {
    // "logistics" -> "logistic" + optional s/es; "company" also matches "companies"; "business" and short words stay as they are.
    const stem = word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
    const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const body = stem.length > 3 && /[^aeiou]y$/.test(stem) ? `${escaped.slice(0, -1)}(?:y|ies)` : `${escaped}(?:s|es)?`;
    return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`);
}

/** Compile the keywords once; the returned function lists the keywords a text matches (empty when none). */
export function keywordMatcher(keywords: string[]): (text: string) => string[] {
    const compiled = keywords
        .map((k) => String(k ?? "").toLowerCase().trim())
        .filter(Boolean)
        .map((k) => ({ keyword: k, words: k.split(/[^a-z0-9]+/).filter((w) => w && !STOP_WORDS.has(w)).map(wordPattern) }))
        .filter((k) => k.words.length > 0);
    return (text: string) => {
        const haystack = String(text ?? "").toLowerCase();
        return compiled.filter((k) => k.words.every((re) => re.test(haystack))).map((k) => k.keyword);
    };
}
