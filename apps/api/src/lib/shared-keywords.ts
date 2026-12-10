/**
 * One keyword list per workspace. Pure helpers (no I/O) for the one-time merge that folds the keywords which only live in a Feed
 * Automation row or a Trend monitor into the shared list (the Business Profile keywords, see services/shared-keywords.service.ts).
 *
 * Rules of the merge
 *   - the shared list keeps its order and is never shortened;
 *   - keywords found only in a feed row or a monitor are appended in the order feed rows (oldest first), then monitors (oldest first);
 *   - everything goes through `normalizeKeywords`, so the same trimming, space collapsing and case-insensitive de-duplication apply as everywhere else;
 *   - the list never exceeds MAX_KEYWORDS. What does not fit is returned in `overflow`, never dropped silently.
 */
import { MAX_KEYWORDS, normalizeKeywords } from "./content-automation.js";

export type KeywordSource = { label: string; keywords: unknown };
export type MergeResult = {
    /** the new shared list: the old list, then the added keywords that fit */
    merged: string[];
    /** keywords added (in order) */
    added: string[];
    /** keywords that did not fit under the maximum, with the source that held them */
    overflow: { keyword: string; source: string }[];
    /** how many distinct keywords each source contributed that the shared list did not have yet (before the cap) */
    fromSource: Record<string, number>;
};

export function mergeKeywordSources(shared: unknown, sources: KeywordSource[], max: number = MAX_KEYWORDS): MergeResult {
    const base = normalizeKeywords(shared);
    const seen = new Set(base.map((k) => k.toLowerCase()));
    const merged = [...base];
    const added: string[] = [];
    const overflow: { keyword: string; source: string }[] = [];
    const fromSource: Record<string, number> = {};
    for (const src of sources) {
        for (const keyword of normalizeKeywords(src.keywords)) {
            const key = keyword.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            fromSource[src.label] = (fromSource[src.label] ?? 0) + 1;
            if (merged.length < max) {
                merged.push(keyword);
                added.push(keyword);
            } else {
                overflow.push({ keyword, source: src.label });
            }
        }
    }
    return { merged, added, overflow, fromSource };
}
