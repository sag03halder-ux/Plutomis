import { query } from "@plutomis/db";
import { campaignMetricsCutoffDay } from "../lib/metrics-retention.js";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { ACTION_CLEANUP_METRICS } from "./action-constants.js";
export const CRON_CLEANUP_METRICS_JOB = "cron:cleanup-metrics";
/**
 * Pure dispatcher — finds all metric IDs older than the retention window (lib/metrics-retention.ts), batches
 * them in groups of 100, and enqueues one `action:cleanup-metrics` job
 * per batch. The actual DELETE happens in the action-cleanup worker.
 */
export async function runCronCleanupMetricsJob(db, actionQueue, log, options) {
    log?.info("Running cron:cleanup-metrics (dispatcher mode)");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_CLEANUP_METRICS] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_CLEANUP_MAX_WAITING_BACKLOG", 10);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:cleanup-metrics — automation backlog at cap");
            return { success: true, skipped_backlog: true, dispatched: 0, dry_run: dryRun };
        }
    }
    // v1-style campaign_metrics: 1 row per campaign with JSON array.
    // "Old metrics" = campaign_metrics rows whose daily_metrics array contains
    // entries older than the retention window (lib/metrics-retention.ts). We trim those in-place
    // (don't delete the row).
    const cutoffStr = campaignMetricsCutoffDay();
    const candidates = await query("SELECT id, daily_metrics FROM campaign_metrics");
    const staleIds: string[] = [];
    for (const row of candidates) {
        try {
            const raw = String(row.daily_metrics || "").trim() || "[]";
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) continue;
            const hasOld = arr.some((e) => e?.date && e.date < cutoffStr);
            if (hasOld) staleIds.push(row.id);
        } catch (_) {
            // ignore parse errors
        }
    }
    if (staleIds.length === 0) {
        return { success: true, message: "No old metric entries to clean", dispatched: 0, dry_run: dryRun };
    }
    const BATCH_SIZE = 100;
    const batches = [];
    for (let i = 0; i < staleIds.length; i += BATCH_SIZE) {
        batches.push(staleIds.slice(i, i + BATCH_SIZE));
    }
    log?.info({ total_ids: staleIds.length, batches: batches.length }, "[CLEANUP_METRICS] Dispatching batches");
    const results = {
        total_ids: staleIds.length,
        batches_dispatched: 0,
        dry_run: dryRun,
    };
    if (dryRun) {
        return { success: true, ...results };
    }
    if (!actionQueue) {
        log?.warn("[CRON_CLEANUP_METRICS] actionQueue missing, cannot dispatch");
        return { success: true, ...results, skipped: batches.length };
    }
    for (const batch of batches) {
        await actionQueue.add(ACTION_CLEANUP_METRICS, { metric_ids: batch }, { jobId: `cleanup-metrics-${batch[0]}`, removeOnComplete: true });
        results.batches_dispatched++;
    }
    log?.info(results, "[CLEANUP_METRICS] cron:cleanup-metrics completed");
    return { success: true, ...results };
}
