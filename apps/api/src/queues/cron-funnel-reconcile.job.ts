/**
 * Every 10 minutes: derive the funnel events the live hooks did not write (leads changed since the cursor, a rotating sweep of
 * all leads, bookings, won deals, the bot's qualified mark) and log how many a hooked stage was missing (drift). Idempotent and
 * resumable: see services/funnel/reconcile.service.ts.
 */
import { runFunnelReconcile } from "../services/funnel/reconcile.service.js";

export const CRON_FUNNEL_RECONCILE_JOB = "cron:funnel-reconcile";

export async function runCronFunnelReconcileJob(log?: any) {
    try {
        return await runFunnelReconcile(log);
    } catch (err: any) {
        // a missing table (migration 51 not applied yet) or a lock timeout must not break the worker: the next pass retries
        log?.error?.({ err: String(err?.message ?? err) }, "[FUNNEL] reconcile failed");
        return { error: String(err?.message ?? err) };
    }
}
