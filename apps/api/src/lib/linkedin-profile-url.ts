/**
 * LinkedIn profile URLs that come from people (CSV files, the extension, the
 * import endpoint) are shown later as links in the web app. A value such as
 * `javascript:alert(1)//linkedin.com/in/x` used to pass the old
 * `includes("linkedin.com/in/")` check and was stored as-is, so it ran script
 * when someone clicked "LinkedIn profile".
 *
 * Here a value only counts as a LinkedIn URL when it is an http(s) URL whose
 * host is linkedin.com or one of its subdomains. Imports then store a URL we
 * build ourselves (`https://www.linkedin.com/in/<id>`), never the raw text.
 */

// Browsers drop tabs and newlines inside URLs, so "java\nscript:" is still javascript:.
// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE = /[\u0000-\u001f\u007f-\u009f\s]/;
// Characters that never appear in a real LinkedIn id and only help markup injection.
const ID_CHARS = /^[^/?#<>"'`\\{}|^]+$/;

interface LinkedInUrlParts {
    /** The URL as typed (trimmed), with "https://" added when it started at the host. */
    url: string;
    /** The path, query and fragment as typed (the URL parser would percent-encode non-ASCII slugs). */
    rest: string;
}

function isLinkedInHost(hostname: string): boolean {
    const h = hostname.toLowerCase().replace(/\.$/, "");
    return h === "linkedin.com" || h.endsWith(".linkedin.com");
}

function linkedinUrlParts(raw: unknown): LinkedInUrlParts | null {
    if (typeof raw !== "string") return null;
    let v = raw.trim();
    if (!v || v.length > 2000 || CONTROL_OR_SPACE.test(v)) return null;
    // "linkedin.com/in/jane" and "www.linkedin.com/in/jane" are common in exported files.
    if (/^(?:[a-z0-9-]+\.)*linkedin\.com(?:[/?#]|$)/i.test(v)) v = `https://${v}`;
    if (!/^https?:\/\//i.test(v)) return null;
    let parsed: URL;
    try {
        parsed = new URL(v);
    }
    catch {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (!isLinkedInHost(parsed.hostname)) return null;
    // The authority as typed must be exactly the host (plus an optional port): this rules out
    // backslash and other tricks where the parser and a plain regex disagree about the host.
    const m = v.match(/^https?:\/\/([^/?#]*)(.*)$/i);
    if (!m) return null;
    const authority = m[1]!.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
    if (authority !== parsed.hostname.toLowerCase().replace(/\.$/, "")) return null;
    return { url: v, rest: m[2] ?? "" };
}

/** The value when it is an http(s) URL on linkedin.com (or a subdomain), else null. */
export function safeLinkedInUrl(raw: unknown): string | null {
    return linkedinUrlParts(raw)?.url ?? null;
}

/**
 * A profile URL from an import, as the id we key leads on plus the URL we store.
 * Accepts /in/<slug> profile URLs and Sales Navigator /sales/lead/<id>,... URLs.
 * Returns null for anything else, and the row is then rejected as an invalid LinkedIn URL.
 */
export function normalizeLinkedInProfileUrl(raw: unknown): { profileId: string; profileUrl: string } | null {
    const parts = linkedinUrlParts(raw);
    if (!parts) return null;
    // Sales Navigator lead URLs (…/sales/lead/<id>,NAME_SEARCH,<token>): the lead id is the profile id,
    // which is how the Sales Navigator import stores these leads.
    const sales = parts.rest.match(/^\/sales\/lead\/([^,/?#]+)([^/?#]*)/i);
    if (sales) {
        const id = sales[1]!;
        const suffix = sales[2] ?? "";
        if (!ID_CHARS.test(id) || (suffix && !ID_CHARS.test(suffix))) return null;
        return { profileId: id, profileUrl: `https://www.linkedin.com/sales/lead/${id}${suffix}` };
    }
    const profile = parts.rest.match(/^\/in\/([^/?#]+)/i);
    if (profile) {
        const id = profile[1]!;
        if (!ID_CHARS.test(id)) return null;
        return { profileId: id, profileUrl: `https://www.linkedin.com/in/${id}` };
    }
    return null;
}
