import { getUnipileConfig } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
export async function searchFromUrl(input, log) {
    const { account_id, url, cursor, limit = 50 } = input;
    const { apiKey, apiUrl } = getUnipileConfig();
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    const apiUrlObj = new URL(`${apiUrl}/api/v1/linkedin/search`);
    apiUrlObj.searchParams.set("limit", String(limit));
    apiUrlObj.searchParams.set("account_id", unipileAccountId);
    if (cursor) {
        apiUrlObj.searchParams.set("cursor", cursor);
    }
    const payload = {
        api: "classic",
        category: "people",
        url,
    };
    const response = await fetch(apiUrlObj.toString(), {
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
        throw new LinkedInServiceError(response.status, data?.message ?? "");
    }
    const items = (data.items || []).filter((item) => item.name?.toString().toLowerCase() !== "linkedin member");
    log.info({ count: items.length }, "[SEARCH] URL search completed");
    return {
        success: true,
        items,
        paging: data.paging || {},
        cursor: data.paging?.next_cursor || data.cursor || null,
    };
}
