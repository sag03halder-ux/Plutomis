/**
 * URL normalization utilities.
 */
/** Normalize a URL for deduplication — removes trailing slashes, www, query params that are tracking params. */
export function normalizeUrl(url) {
    if (!url || url.startsWith("javascript:"))
        return "";
    let normalized = url.trim();
    // Remove trailing slash
    normalized = normalized.replace(/\/+$/, "");
    // Remove common tracking query params
    try {
        const u = new URL(normalized);
        const trackingParams = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid", "ref", "source"];
        trackingParams.forEach(p => u.searchParams.delete(p));
        normalized = u.toString().replace(/\/+$/, "");
    }
    catch {
        // Not a valid URL, return as-is
    }
    return normalized;
}
/** Create a stable hash key for a URL for use as article external ID */
export function urlToKey(url) {
    const normalized = normalizeUrl(url);
    if (!normalized)
        return "";
    let hash = 0;
    for (let i = 0; i < normalized.length; i++) {
        const char = normalized.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash |= 0;
    }
    return Math.abs(hash).toString(36);
}
