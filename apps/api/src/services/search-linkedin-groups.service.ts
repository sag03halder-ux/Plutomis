import { getUnipileConfig } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
export async function searchLinkedInGroups(input, log) {
    const { keywords, account_id, cursor_id } = input;
    const { apiKey, apiUrl } = getUnipileConfig();
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    const searchUrl = new URL(`${apiUrl}/api/v1/linkedin/search`);
    searchUrl.searchParams.set("account_id", unipileAccountId);
    searchUrl.searchParams.set("limit", "25");
    const payload = {
        api: "classic",
        category: "groups",
        keywords,
    };
    if (cursor_id) {
        payload.cursor_id = cursor_id;
    }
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
    log.info({ count: data.items?.length || 0 }, "[SEARCH] LinkedIn groups search completed");
    return {
        success: true,
        groups: Array.isArray(data.items) ? data.items : [],
        paging: data.paging || {},
    };
}
