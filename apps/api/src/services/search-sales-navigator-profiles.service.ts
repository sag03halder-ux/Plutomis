import { getUnipileConfig } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { toNetworkDistance, toLanguageCodes, toPlainIdList, toCompanyType, unsupportedExcludes, unsupportedExcludeMessage } from "../lib/salesnav-filters.js";
const parseHeadcountRange = (range) => {
    const map = {
        "1-10": { min: 1, max: 10 },
        "11-50": { min: 11, max: 50 },
        "51-200": { min: 51, max: 200 },
        "201-500": { min: 201, max: 500 },
        "501-1,000": { min: 501, max: 1000 },
        "1,001-5,000": { min: 1001, max: 5000 },
        "5,000-10,000": { min: 5001, max: 10000 },
        "10,000+": { min: 10001 },
    };
    return map[range] || null;
};
const UNSUPPORTED_FILTERS = ["tenure_at_company", "tenure_at_role", "tenure"];
const normalizeFilterValue = (value) => {
    if (typeof value === "string")
        return value;
    if (value && typeof value === "object" && value.id && value.id !== "undefined") {
        return value.id;
    }
    return null;
};
export async function searchSalesNavigatorProfiles(input, log) {
    const { account_id, searchParams, cursor } = input;
    const { apiKey, apiUrl } = getUnipileConfig();
    const excludeNames = unsupportedExcludes(searchParams);
    if (excludeNames.length > 0) {
        return {
            items: [],
            paging: { total_count: 0 },
            error: "Filter not supported",
            message: unsupportedExcludeMessage(excludeNames),
        };
    }
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    const buildSearchPayload = () => {
        const payload: Record<string, any> = {
            api: "sales_navigator",
            category: "people",
        };
        for (const [key, rawValue] of Object.entries(searchParams || {})) {
            if (UNSUPPORTED_FILTERS.includes(key))
                continue;
            if (rawValue === null || rawValue === undefined || rawValue === "")
                continue;
            if (key === "company_headcount" && Array.isArray(rawValue)) {
                const ranges = rawValue.map(parseHeadcountRange).filter(Boolean);
                if (ranges.length > 0)
                    payload.company_headcount = ranges;
                continue;
            }
            if (key === "company_type" && Array.isArray(rawValue)) {
                const mapped = rawValue.map(toCompanyType);
                if (mapped.length > 0)
                    payload.company_type = mapped;
                continue;
            }
            // Unipile takes these as plain arrays of numbers, language codes or ids, not as { include: [...] }.
            if (key === "network_distance") {
                const degrees = toNetworkDistance(rawValue);
                if (degrees.length > 0)
                    payload.network_distance = degrees;
                continue;
            }
            if (key === "profile_language") {
                const codes = toLanguageCodes(rawValue);
                if (codes.length > 0)
                    payload.profile_language = codes;
                continue;
            }
            if (key === "groups" || key === "connections_of") {
                const ids = toPlainIdList(rawValue);
                if (ids.length > 0)
                    payload[key] = ids;
                continue;
            }
            if (typeof rawValue === "object" && !Array.isArray(rawValue) && (rawValue.include || rawValue.exclude)) {
                const includeIds = (rawValue.include || [])
                    .map(normalizeFilterValue)
                    .filter(Boolean);
                const excludeIds = (rawValue.exclude || [])
                    .map(normalizeFilterValue)
                    .filter(Boolean);
                if (includeIds.length || excludeIds.length) {
                    payload[key] = {};
                    if (includeIds.length)
                        payload[key].include = includeIds;
                    if (excludeIds.length)
                        payload[key].exclude = excludeIds;
                }
                continue;
            }
            if (Array.isArray(rawValue)) {
                const ids = rawValue.map(normalizeFilterValue).filter(Boolean);
                if (ids.length)
                    payload[key] = { include: ids };
                continue;
            }
            if (typeof rawValue === "boolean") {
                if (rawValue)
                    payload[key] = true;
                continue;
            }
            if (typeof rawValue === "string" && rawValue.trim()) {
                payload[key] = rawValue.trim();
                continue;
            }
            if (typeof rawValue === "number") {
                payload[key] = rawValue;
            }
        }
        return payload;
    };
    const payload = buildSearchPayload();
    // `cursor` is Unipile's own continuation token from the previous page; without it every call returned the
    // first 50 results and the UI could never show more.
    const apiUrlStr = `${apiUrl}/api/v1/linkedin/search?account_id=${encodeURIComponent(unipileAccountId)}&limit=50` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    const response = await fetch(apiUrlStr, {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            "X-API-KEY": apiKey,
        },
        body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        if (response.status === 403 && data.type === "errors/feature_not_subscribed") {
            return {
                items: [],
                paging: { total_count: 0 },
                error: "Sales Navigator subscription required",
                message: "This LinkedIn account does not have an active Sales Navigator subscription. Please upgrade or switch to Classic search.",
                needsUpgrade: true,
            };
        }
        if (response.status === 400) {
            const detail = data.detail || "Unknown validation error";
            // The detail lists every search variant Unipile knows (Classic and Sales Navigator), so it always
            // mentions "Classic - People": that says nothing about the subscription. A real missing subscription
            // is the 403 above.
            log.warn({ detail: String(detail).slice(0, 1500), filters: Object.keys(searchParams || {}) }, "[SEARCH] Sales Navigator rejected the filters");
            return {
                items: [],
                paging: { total_count: 0 },
                error: "Invalid search parameters",
                message: "LinkedIn did not accept this combination of filters. Remove the filter you added last and try again.",
                details: detail,
            };
        }
        return {
            items: [],
            paging: { total_count: 0 },
            error: data.message || data.detail || `Sales Navigator API error: ${response.status}`,
        };
    }
    log.info({ count: data.items?.length || 0 }, "[SEARCH] Sales Navigator search completed");
    return {
        items: Array.isArray(data.items) ? data.items : [],
        paging: data.paging || { total_count: 0 },
        // null when this was the last page
        cursor: data.cursor || data.paging?.next_cursor || null,
    };
}
