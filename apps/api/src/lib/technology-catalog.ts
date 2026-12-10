/**
 * Matches the generated technology catalogue (data/technology-catalog.ts, about 11,000 names from TheirStack's catalogue) against a text.
 * Pure. The curated list in lib/technologies.ts stays first: it holds the names that need special care (aliases, ordinary words), and this
 * adds the long tail of everything else. The catalogue is built so that ordinary English words are left out (see
 * scripts/build-technology-catalog.mjs), and names are matched with exactly their own capitalisation, a whole name at a time.
 */
import { CATALOG, CATALOG_CATEGORIES } from "../data/technology-catalog.js";
import type { Technology } from "./technologies.js";

/** Longest name in words that the lookup tries. */
const MAX_WORDS = 6;
const EDGE = /^[\s.,;:()[\]{}"'!?*/\\|–—•·●]+|[\s.,;:()[\]{}"'!?*/\\|–—•·●]+$/g;
/** A word that ends like this closes a phrase: "Microsoft, Excel" is two things, not "Microsoft Excel". */
const CLOSES_PHRASE = /[,;:.!?)\]|•·●]$/;

let index: Map<string, Technology> | null = null;

function catalogIndex(): Map<string, Technology> {
    if (!index) {
        index = new Map();
        for (const [name, category] of CATALOG) if (!index.has(name)) index.set(name, { name, category: CATALOG_CATEGORIES[category] ?? "Other" });
    }
    return index;
}

export const CATALOG_SIZE = () => catalogIndex().size;

/** Catalogue technologies a text names, with where each first appears, in order of appearance, each once. */
export function findCatalogMatches(text: unknown, limit = 12): Array<{ tech: Technology; at: number }> {
    if (typeof text !== "string" || !text) return [];
    const names = catalogIndex();
    const words: Array<{ word: string; at: number; closes: boolean }> = [];
    for (const m of text.matchAll(/\S+/g)) {
        const word = m[0].replace(EDGE, "").replace(/['’]s$/, "");
        if (word) words.push({ word, at: m.index ?? 0, closes: CLOSES_PHRASE.test(m[0]) });
    }
    const found = new Map<string, { tech: Technology; at: number }>();
    for (let i = 0; i < words.length && found.size < limit; i++) {
        let phrase = "";
        for (let len = 1; len <= MAX_WORDS && i + len <= words.length; len++) {
            phrase = len === 1 ? words[i].word : `${phrase} ${words[i + len - 1].word}`;
            const tech = names.get(phrase);
            if (tech && !found.has(tech.name)) found.set(tech.name, { tech, at: words[i].at });
            if (words[i + len - 1].closes) break;
        }
    }
    return [...found.values()];
}
