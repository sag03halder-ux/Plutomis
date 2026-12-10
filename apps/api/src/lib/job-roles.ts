/**
 * Rules for job role names that users suggest: what counts as a role name, how it is written in the list, and the key that makes
 * "Head of Sales", "head of sales" and "Head  of Sales." the same role. Pure.
 */

export const ROLE_MAX_LENGTH = 80;
const MAX_WORDS = 10;
const SMALL_WORDS = new Set(["of", "and", "the", "for", "to", "in", "at", "a", "an", "&", "or", "on", "de", "la", "le", "el"]);
const ALLOWED = /^[\p{L}\p{N} &/,.'’+#()-]+$/u;
const LOOKS_LIKE_LINK = /https?:|www\.|@|\.(com|net|org|io|co)\b|[<>]|[\u0000-\u001f]/i;

export interface NormalizedRole {
    /** How it is shown in the list. */
    title: string;
    /** What two spellings of the same role share. */
    key: string;
}

/** The key of a role name: lowercase, no accents, "&" read as "and", punctuation collapsed to single spaces. */
export function roleKey(text: string): string {
    return text
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[^\p{L}\p{N}+#]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ");
}

function tidyCase(title: string): string {
    const letters = title.replace(/[^\p{L}]/gu, "");
    const allLower = letters === letters.toLowerCase();
    const allUpper = letters === letters.toUpperCase() && letters.length > 4;
    if (!allLower && !allUpper) return title;
    return title
        .split(" ")
        .map((word, i) => {
            const lower = word.toLowerCase();
            if (i > 0 && SMALL_WORDS.has(lower)) return lower;
            // short all-caps words (SDR, CEO, VP) stay as written when the whole title was upper case
            if (allUpper && word.length <= 3) return word;
            return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join(" ");
}

/** A role name ready for the list, or null when it is not a plausible role name (a link, an email, mostly digits, spam, too long or short). */
export function normalizeRoleTitle(raw: unknown): NormalizedRole | null {
    if (typeof raw !== "string") return null;
    const collapsed = raw.replace(/\s+/g, " ").trim().replace(/^[\s\-,;:.]+|[\s\-,;:]+$/g, "").replace(/\.+$/, "");
    if (collapsed.length < 2 || collapsed.length > ROLE_MAX_LENGTH) return null;
    if (collapsed.split(" ").length > MAX_WORDS) return null;
    if (LOOKS_LIKE_LINK.test(collapsed) || !ALLOWED.test(collapsed)) return null;
    const letters = (collapsed.match(/\p{L}/gu) ?? []).length;
    const digits = (collapsed.match(/\p{N}/gu) ?? []).length;
    if (letters < 2 || digits > letters) return null;
    if (/(.)\1{4,}/u.test(collapsed)) return null;
    const title = tidyCase(collapsed);
    const key = roleKey(title);
    return key.length >= 2 ? { title, key } : null;
}

/** LIKE pattern for a search: the text with the wildcard characters escaped. */
export function likePattern(key: string, mode: "prefix" | "contains"): string {
    const escaped = key.replace(/[\\%_]/g, "\\$&");
    return mode === "prefix" ? `${escaped}%` : `%${escaped}%`;
}
