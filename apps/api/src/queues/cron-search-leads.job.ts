/**
 * Every 2 minutes: index the leads that were created or changed since the last pass (and drop the ones that are gone),
 * so a lead imported now is searchable within a few minutes instead of after the nightly reconcile. See
 * services/search-leads.service.ts for how the watermark works.
 */
import { runIncrementalLeadIndex } from "../services/search-leads.service.js";

export const CRON_SEARCH_LEADS_JOB = "cron:search-leads";

export async function runCronSearchLeadsJob(log?: any) {
    try {
        return await runIncrementalLeadIndex(log);
    } catch (err: any) {
        // A missing table (migration 42 not applied yet) or a lock timeout must not break the worker: the next pass retries.
        log?.error?.({ err: String(err?.message ?? err) }, "[SEARCH] incremental lead index failed");
        return { error: String(err?.message ?? err) };
    }
}
