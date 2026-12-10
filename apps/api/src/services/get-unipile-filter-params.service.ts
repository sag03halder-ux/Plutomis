import { unipileFetch } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
export async function getUnipileFilterParameters(accountId, type, keywords, log, workspaceId?: string) {
    // Resolve the caller's account_id (may be DB UUID or Unipile ID) so the filter-params
    // endpoint actually returns data for the right account.
    const { unipileAccountId } = await resolveUnipileAccountId(accountId, workspaceId);
    const params = new URLSearchParams({
        account_id: unipileAccountId,
        type,
        limit: "50",
    });
    // Forward the user's search term to Unipile. Live-tested: omitting `keywords`
    // returns the full A-Z list regardless of what the user typed; passing it
    // returns only matches (e.g. `keywords=microsoft` returns 0 — Unipile filters
    // strictly). With the term forwarded, the filter dropdown behaves like an
    // autocomplete instead of dumping the entire taxonomy.
    if (keywords && String(keywords).trim().length > 0) {
        params.set("keywords", String(keywords).trim());
    }
    return await unipileFetch(`/api/v1/linkedin/search/parameters?${params.toString()}`);
}
