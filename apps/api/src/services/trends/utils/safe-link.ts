/**
 * The link as an absolute http(s) address, or null. Relative links are read against the feed's own address; anything else
 * (javascript:, data:, mailto:, garbage) is dropped so it is never stored, shown as a link, or fetched.
 */
export function httpLinkOrNull(link: string | null | undefined, base?: string): string | null {
    const raw = String(link ?? "").trim();
    if (!raw) return null;
    try {
        const u = base ? new URL(raw, base) : new URL(raw);
        if (u.protocol !== "http:" && u.protocol !== "https:") return null;
        if (u.username || u.password) return null;
        return u.toString();
    }
    catch {
        return null;
    }
}
