/**
 * What kind of LinkedIn page an address is, from the ADDRESS ONLY. The browser extension has the same rules
 * (extension/meeting-notes/src/core/linkedin.js); both are tested against extension/meeting-notes/test/fixtures/linkedin-pages.json.
 * Only https://linkedin.com and https://www.linkedin.com count; anything else is null.
 */
export type LinkedInPageKind = "profile" | "sales_profile" | "search_people" | "sales_search" | "sales_list" | "post" | "event" | "company_people" | "other";

export type LinkedInPage = { kind: LinkedInPageKind; url: string; publicId?: string; memberId?: string; activityId?: string; listId?: string; slug?: string };

/** Pages whose people can be saved to a list through an EXISTING import path today (the others are recognised but not offered yet). */
export const SAVABLE_KINDS: LinkedInPageKind[] = ["search_people", "post"];

function safeDecode(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}

export function classifyLinkedInUrl(raw: unknown): LinkedInPage | null {
    if (typeof raw !== "string" || !raw.trim() || raw.length > 4000) return null;
    let u: URL;
    try {
        u = new URL(raw.trim());
    } catch {
        return null;
    }
    if (u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    if (host !== "linkedin.com" && host !== "www.linkedin.com") return null;
    const path = u.pathname.replace(/\/{2,}/g, "/");
    const parts = path.split("/").filter(Boolean);
    const base = `https://www.linkedin.com${path}`;
    const p0 = (parts[0] ?? "").toLowerCase();
    const p1 = (parts[1] ?? "").toLowerCase();
    const p2 = (parts[2] ?? "").toLowerCase();

    if (p0 === "in" && parts[1]) {
        const publicId = safeDecode(parts[1]).trim().toLowerCase();
        if (!publicId || publicId.length > 200) return { kind: "other", url: base };
        return { kind: "profile", url: `https://www.linkedin.com/in/${encodeURIComponent(publicId)}/`, publicId };
    }
    if (p0 === "sales" && (p1 === "lead" || p1 === "people") && parts[2]) {
        const memberId = safeDecode(parts[2]).split(",")[0]!.trim();
        if (/^[A-Za-z0-9_-]{10,80}$/.test(memberId)) return { kind: "sales_profile", url: `https://www.linkedin.com/sales/lead/${parts[2]}`, memberId };
        return { kind: "other", url: base };
    }
    if (p0 === "sales" && p1 === "search" && p2 === "people") return { kind: "sales_search", url: `https://www.linkedin.com/sales/search/people${u.search}${u.hash}` };
    if (p0 === "sales" && p1 === "lists" && p2 === "people" && parts[3] && /^[A-Za-z0-9_-]{1,80}$/.test(parts[3])) {
        return { kind: "sales_list", url: `https://www.linkedin.com/sales/lists/people/${parts[3]}${u.search}`, listId: parts[3] };
    }
    if (p0 === "search" && p1 === "results" && p2 === "people") return { kind: "search_people", url: `https://www.linkedin.com/search/results/people/${u.search}` };
    if (p0 === "posts" && parts[1]) {
        const m = /activity-(\d{10,25})/.exec(parts[1]);
        if (m) return { kind: "post", url: `https://www.linkedin.com/posts/${parts[1]}/`, activityId: m[1] };
    }
    if (p0 === "feed" && p1 === "update" && parts[2]) {
        const m = /urn:li:(?:activity|ugcPost|share):(\d{10,25})/.exec(safeDecode(parts[2]));
        if (m) return { kind: "post", url: `https://www.linkedin.com/feed/update/urn:li:activity:${m[1]}/`, activityId: m[1] };
    }
    if (p0 === "events" && parts[1] && /^[A-Za-z0-9_-]{1,200}$/.test(parts[1])) return { kind: "event", url: `https://www.linkedin.com/events/${parts[1]}/`, slug: parts[1] };
    if (p0 === "company" && parts[1] && p2 === "people") {
        const slug = safeDecode(parts[1]).toLowerCase();
        if (/^[\p{L}\p{N}_.-]{1,200}$/u.test(slug)) return { kind: "company_people", url: `https://www.linkedin.com/company/${encodeURIComponent(slug)}/people/${u.search}`, slug };
    }
    return { kind: "other", url: base };
}

/** "priya-nair-12ab" -> "Priya Nair": a readable placeholder name for a person saved from their address only (the profile view step fills the real one). */
export function nameFromPublicId(publicId: string): string {
    const words = publicId.split(/[-_.]+/).filter((w) => w && !/\d/.test(w) && w.length <= 40);
    const name = words.slice(0, 4).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").trim();
    return name || "LinkedIn member";
}
