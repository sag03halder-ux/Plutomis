import { getUnipileConfig } from "../lib/unipile.js";
import { withKeywordExclusions } from "../lib/keyword-exclusions.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
const cleanArray = (arr) => {
    if (!Array.isArray(arr))
        return [];
    return arr.filter((item) => {
        if (item === null || item === undefined || item === "")
            return false;
        if (typeof item === "string")
            return item !== "undefined";
        return item.id && item.id !== "undefined";
    });
};
function mapProfile(profile) {
    return {
        id: profile.id,
        profile_id: profile.id,
        name: profile.name || profile.full_name,
        first_name: profile.first_name,
        last_name: profile.last_name,
        profile_picture_url: profile.profile_picture_url,
        headline: profile.headline,
        location: profile.location,
        shared_connections_count: profile.shared_connections_count || 0,
        network_distance: profile.network_distance,
        profile_url: profile.profile_url,
        premium: profile.premium || false,
        current_company: profile.current_company,
        occupation: profile.occupation,
    };
}
/**
 * Build one Unipile classic-search payload from a single cell (one set of
 * filter values). Used by both the manual Search and the cartesian fan-out.
 */
function buildClassicPayloadCell({ keywords, selectedFilters, cursor_id, excluded_keywords }) {
    const payload = {
        api: "classic",
        category: "people",
        network_distance: [2, 3],
    };
    // Keywords: array → join with " OR " (LinkedIn classic treats space-separated
    // terms as OR). String → trim and pass through.
    if (Array.isArray(keywords)) {
        const valid = keywords.filter((k) => typeof k === "string" && k.trim()).map((k) => k.trim());
        if (valid.length > 0)
            payload.keywords = valid.join(" OR ");
    }
    else if (typeof keywords === "string" && keywords.trim()) {
        payload.keywords = keywords.trim();
    }
    if (payload.keywords) {
        payload.keywords = withKeywordExclusions(payload.keywords, excluded_keywords);
    }
    if (cursor_id) {
        payload.cursor_id = cursor_id;
    }
    if (selectedFilters && typeof selectedFilters === "object") {
        const filters = [
            ["location", selectedFilters.locations],
            ["industry", selectedFilters.industries],
            ["company", selectedFilters.current_companies],
            ["past_company", selectedFilters.past_companies],
            ["school", selectedFilters.schools],
            ["skill", selectedFilters.skills],
            ["connections_of", selectedFilters.connections_of],
            ["followers_of", selectedFilters.followers_of],
            ["profile_language", selectedFilters.profile_languages],
        ];
        for (const [key, value] of filters) {
            const clean = cleanArray(value);
            if (clean.length > 0) {
                payload[key] = clean.map((item) => (typeof item === "string" ? item : item.id));
            }
        }
    }
    return payload;
}

/**
 * Manual Search: ONE request to Unipile, ONE page of results, and that is all. It used to follow the cursor chain for up to 30 sequential
 * requests inside a single HTTP call, which made the Search button slow. The cursor Unipile returns is passed back so the screen can fetch the
 * next page ONLY when the person asks for it ("load more"); this service never follows it.
 */
export async function searchLinkedInProfiles(input, log) {
    const { account_id, keywords, selectedFilters, cursor_id, excluded_keywords } = input;
    const { unipileAccountId } = await resolveUnipileAccountId(account_id);
    const { apiKey, apiUrl } = getUnipileConfig();
    const searchUrl = new URL(`${apiUrl}/api/v1/linkedin/search`);
    searchUrl.searchParams.set("limit", "25");
    searchUrl.searchParams.set("account_id", unipileAccountId);
    const payload = buildClassicPayloadCell({ keywords, selectedFilters, cursor_id: cursor_id || undefined, excluded_keywords });
    const response = await fetch(searchUrl.toString(), {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            "X-API-KEY": apiKey,
        },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const text = await response.text();
        throw new LinkedInServiceError(response.status, text);
    }
    const data = await response.json();
    const rawItems = Array.isArray(data.items) ? data.items : [];
    const seen = new Set();
    const items = [];
    for (const it of rawItems) {
        const mapped = mapProfile(it);
        if (mapped.id && !seen.has(mapped.id)) {
            seen.add(mapped.id);
            items.push(mapped);
        }
    }
    const nextCursor = data.cursor
        ?? data.paging?.cursor
        ?? data.paging?.next_cursor
        ?? data.next_cursor
        ?? null;
    log.info({ count: items.length }, "[SEARCH] LinkedIn profile search completed (one request, one page)");
    return {
        items,
        paging: { next_cursor: nextCursor || null, has_more: !!nextCursor },
    };
}
