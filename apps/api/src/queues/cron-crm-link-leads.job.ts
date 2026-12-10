/**
 * Every 3 minutes: link the leads that have no person yet (new imports, changed rows, and a rotating sweep over the rest),
 * so the CRM Outreach view and the people list stay complete without anyone running the backfill. See
 * services/crm/link-leads.service.ts.
 */
import { runIncrementalLeadLinking } from "../services/crm/link-leads.service.js";

export const CRON_CRM_LINK_LEADS_JOB = "cron:crm-link-leads";

export async function runCronCrmLinkLeadsJob(log?: any) {
    try {
        return await runIncrementalLeadLinking(log);
    } catch (err: any) {
        // A missing table (migration 42 not applied yet) or a lock timeout must not break the worker: the next pass retries.
        log?.error?.({ err: String(err?.message ?? err) }, "[CRM_LINK] incremental lead linking failed");
        return { error: String(err?.message ?? err) };
    }
}
