import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";

async function resolveSocialId(accountId, postId) {
    const apiUrl = process.env.UNIPILE_API_URL || "https://api.unipile.com";
    const apiKey = process.env.UNIPILE_API_KEY || "";
    try {
        const retrieveUrl = `${apiUrl}/api/v1/posts/${encodeURIComponent(postId)}?account_id=${encodeURIComponent(accountId)}`;
        const retrieveResponse = await fetch(retrieveUrl, {
            headers: { accept: "application/json", "X-API-KEY": apiKey },
        });
        if (retrieveResponse.ok) {
            const postData = await retrieveResponse.json();
            const resolvedId = String(postData.social_id || postData.id || postId);
            if (resolvedId !== postId) {
                return resolvedId;
            }
        }
    }
    catch {
        // Ignore resolution errors, use original postId
    }
    return postId;
}

/**
 * Fetch a single page from a Unipile `/posts/{id}/<endpoint>` route.
 * Returns `{ items, total, cursor }` where `cursor` is the next-page cursor
 * (or null if there are no more pages).
 */
async function fetchPostPage(apiUrl, apiKey, resolvedSocialId, endpoint, unipileAccountId, limit, cursor) {
    const params = new URLSearchParams({ account_id: unipileAccountId });
    params.set("limit", String(limit));
    if (cursor)
        params.set("cursor", cursor);
    const url = `${apiUrl}/api/v1/posts/${encodeURIComponent(resolvedSocialId)}/${endpoint}?${params.toString()}`;
    const response = await fetch(url, {
        method: "GET",
        headers: { accept: "application/json", "X-API-KEY": apiKey },
    });
    if (!response.ok) {
        const text = await response.text();
        throw new LinkedInServiceError(response.status, text);
    }
    const data = await response.json();
    const items = Array.isArray(data.items) ? data.items : [];
    const total = data.paging?.total_count ?? data.total_count ?? items.length;
    const nextCursor = data.paging?.cursor ?? data.paging?.next_cursor ?? data.cursor ?? data.next_cursor ?? null;
    return { items, total, cursor: nextCursor };
}

/**
 * Fetch ALL pages from a Unipile `/posts/{id}/<endpoint>` route until cursor is null.
 * Caps at `maxPages` to avoid runaway loops if Unipile misbehaves.
 */
async function fetchAllPages(apiUrl, apiKey, resolvedSocialId, endpoint, unipileAccountId, perPageLimit, maxPages = 20) {
    const allItems = [];
    let total = 0;
    let cursor = null;
    for (let page = 0; page < maxPages; page++) {
        const { items, total: pageTotal, cursor: nextCursor } = await fetchPostPage(
            apiUrl,
            apiKey,
            resolvedSocialId,
            endpoint,
            unipileAccountId,
            perPageLimit,
            cursor,
        );
        allItems.push(...items);
        // Prefer the total_count from the first page (it's the actual upstream total).
        if (page === 0)
            total = pageTotal;
        if (!nextCursor || items.length === 0)
            break;
        cursor = nextCursor;
    }
    return { items: allItems, total, lastCursor: cursor };
}

export async function getPostEngagers(_db, input) {
    const { account_id, social_id, limit = 100, cursor = null } = input;
    const apiUrl = process.env.UNIPILE_API_URL || "https://api.unipile.com";
    const apiKey = process.env.UNIPILE_API_KEY || "";
    // Resolve the caller's account_id (DB UUID) to Unipile's hosted account id.
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    const resolvedSocialId = await resolveSocialId(unipileAccountId, social_id);
    const perPageLimit = Math.max(1, Math.min(100, limit));
    // Fetch reactions + comments in parallel. Each endpoint paginates internally
    // until its cursor is null. This fixes the prior single-call behavior where
    // Unipile's per-page cap (~10–15) capped the entire result set.
    const [reactionsResult, commentsResult] = await Promise.all([
        fetchAllPages(apiUrl, apiKey, resolvedSocialId, "reactions", unipileAccountId, perPageLimit),
        fetchAllPages(apiUrl, apiKey, resolvedSocialId, "comments", unipileAccountId, perPageLimit),
    ]);
    const reactionItems = reactionsResult.items.map((item) => ({
        id: item.author?.id || "",
        name: item.author?.name || "",
        headline: item.author?.headline || "",
        profile_url: item.author?.profile_url || "",
        network_distance: item.author?.network_distance || "",
        reaction_type: item.value || "LIKE",
    }));
    const commentItems = commentsResult.items
        .filter((item) => !item.author?.is_me)
        .map((item) => ({
        id: item.author?.id || "",
        name: item.author?.name || "",
        headline: "",
        profile_url: item.author?.profile_url || "",
        network_distance: "",
        reaction_type: "COMMENT",
    }));
    const allItems = [...reactionItems, ...commentItems];
    const seen = new Set();
    const dedupedItems = allItems.filter(item => {
        if (!item.id || seen.has(item.id))
            return false;
        seen.add(item.id);
        return true;
    });
    // Total = sum of upstream totals for reactions + comments (matches prior semantics).
    const total = reactionsResult.total + commentsResult.total;
    // Expose the next cursor so the frontend (if it ever wants to paginate) can continue.
    const nextCursor = reactionsResult.lastCursor ?? commentsResult.lastCursor ?? null;
    return {
        success: true,
        items: dedupedItems,
        total,
        cursor: nextCursor,
    };
}
export function extractSocialIdFromPostUrl(postUrl) {
    const url = postUrl.trim();
    const activityMatch = url.match(/activity[-:]?(\d{10,})/i);
    if (activityMatch)
        return activityMatch[1];
    const ugcMatch = url.match(/ugcPost[-:]?(\d+)/i);
    if (ugcMatch)
        return `urn:li:ugcPost:${ugcMatch[1]}`;
    const shareMatch = url.match(/share[-:]?(\d+)/i);
    if (shareMatch)
        return `urn:li:share:${shareMatch[1]}`;
    const urnMatch = url.match(/(urn:li:ugcPost:\d+|urn:li:share:\d+)/i);
    if (urnMatch)
        return urnMatch[1];
    const parts = url.split("/");
    const lastIdx = parts.length - 1;
    const lastSegment = parts[lastIdx].split("?")[0];
    if (lastSegment && /^\d{10,}$/.test(lastSegment))
        return lastSegment;
    if (lastSegment && /^urn:li:ugcPost:\d+$/i.test(lastSegment))
        return lastSegment;
    if (lastSegment && /^urn:li:share:\d+$/i.test(lastSegment))
        return lastSegment;
    const activityFallback = url.match(/activity[-:]?([A-Za-z0-9]+)/i);
    if (activityFallback)
        return activityFallback[1];
    return null;
}
