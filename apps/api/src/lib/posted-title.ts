/**
 * Turns the title of a posted job into the role name behind it: "(Senior) Google Ads Manager – AI-First Performance Marketing (m/w/d) · Remote"
 * becomes "Google Ads Manager". Postings carry gender tags, locations, flags, team names and requisition codes that are not part of the role.
 * Returns null for things that are not a role at all ("Future Opportunities", "General Application"). Pure.
 */
import { normalizeRoleTitle, type NormalizedRole } from "./job-roles.js";

const MAX_WORDS = 7;
const GEO = new Set([
    "remote", "hybrid", "onsite", "on-site", "emea", "apac", "latam", "dach", "na", "amer", "americas", "europe", "asia", "africa", "global", "worldwide", "nordics", "benelux", "mena",
    "uk", "us", "usa", "eu", "uae", "canada", "mexico", "brazil", "germany", "france", "spain", "italy", "netherlands", "belgium", "poland", "sweden", "norway", "denmark", "finland",
    "ireland", "portugal", "switzerland", "austria", "india", "japan", "china", "singapore", "australia", "israel", "turkey", "romania", "czechia", "czech republic", "prague",
    "london", "berlin", "paris", "madrid", "amsterdam", "dublin", "munich", "hamburg", "warsaw", "new york", "san francisco", "austin", "boston", "chicago", "toronto", "sydney",
]);
const NOT_A_ROLE = /\b(general|open|spontaneous|speculative|unsolicited) application\b|\btalent (pool|community|network)\b|\bfuture (opportunit\w*|roles?|openings?)\b|expression of interest|we'?re hiring|\binitiativbewerbung\b|\bapply (now|here|today)\b/i;
const GENDER_TAG = /\b[mwfdx](?:\s*[/|*]\s*[mwfdx]){1,3}\b|\ball genders\b|\bgender[- ]neutral\b/gi;
const SEPARATORS = / [-–—|·@•] |: /;

/** "Manager, Customer Success" is how some companies write "Customer Success Manager": the same role must count once. */
const FLIP_NOUNS = /^(manager|specialist|analyst|coordinator|associate|representative|lead|consultant|engineer|designer|recruiter),\s+([^,]+)$/i;
const AE_FLIP = /^(account executive|account manager),\s+(enterprise|commercial|smb|mid[- ]?market|strategic|corporate|major|key)$/i;

function flipInverted(t: string): string {
    const noun = t.match(FLIP_NOUNS);
    if (noun) return `${noun[2].trim()} ${noun[1]}`;
    const ae = t.match(AE_FLIP);
    if (ae) return `${ae[2]} ${ae[1]}`;
    return t;
}

/** The role name behind a posted job title, or null when there is none. */
export function cleanPostedTitle(raw: unknown): NormalizedRole | null {
    if (typeof raw !== "string") return null;
    if (NOT_A_ROLE.test(raw)) return null;
    let t = raw
        .replace(/&amp;/gi, "&")
        .replace(/&#0?39;|&apos;/gi, "'")
        .replace(/(?<=\p{L})[:*_/]in(?:nen)?\b/giu, "")
        .replace(/\d{1,3}(?:\s?[-–]\s?\d{1,3})?\s?%/g, " ")
        .replace(/\*/g, " ")
        .replace(/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|️/gu, " ")
        .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, " ")
        .replace(GENDER_TAG, " ")
        .replace(/(^|\s)#\s?\d+|\b[A-Z]{1,4}-?\d{3,}\b|\b(req|job|id)\s*(id|no|number)?\s*[:#]?\s*\d{3,}\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    // the role is what comes before the first separator: " - Remote", " | DACH", " · Berlin", ": team name"
    t = t.split(SEPARATORS)[0].trim();
    // trailing "Remote", ", UK" and "- EMEA" style location words: try the last one, two or three words
    for (let guard = 0; guard < 3; guard++) {
        const words = t.split(" ");
        let cut = -1;
        for (let k = Math.min(3, words.length - 1); k >= 1; k--) {
            const tail = words.slice(-k).join(" ").replace(/^[,\-–—]+|[,]+$/g, "").trim().toLowerCase();
            if (GEO.has(tail)) { cut = words.length - k; break; }
        }
        if (cut < 0) break;
        t = words.slice(0, cut).join(" ").replace(/[,\-–—]+$/, "").trim();
    }
    t = t.replace(/^(remote|hybrid|onsite|on-site|full[- ]?time|part[- ]?time|contract|temporary)\b[\s,:-]*/i, "").trim();
    t = t.replace(/\s*[,/]\s*$/, "");
    if (!t || t.split(" ").length > MAX_WORDS) return null;
    return normalizeRoleTitle(flipInverted(t));
}
