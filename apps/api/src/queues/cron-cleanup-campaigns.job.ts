import { query } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { ACTION_CLEANUP_CAMPAIGN } from "./action-constants.js";
export const CRON_CLEANUP_CAMPAIGNS_JOB = "cron:cleanup-campaigns";
/**
 * Pure dispatcher — finds all campaigns with a non-null linkedin_account_id,
 * and enqueues one `action:cleanup-campaign` job per campaign. The worker
 * checks if the account still exists and pauses the campaign if not.
 */
export async function runCronCleanupCampaignsJob(db, actionQueue, log, options) {
    log?.info("Running cron:cleanup-campaigns (dispatcher mode)");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_CLEANUP_CAMPAIGNS] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_CLEANUP_CAMPS_MAX_WAITING_BACKLOG", 10);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:cleanup-campaigns — automation backlog at cap");
            return { success: true, skipped_backlog: true, dispatched: 0, dry_run: dryRun };
        }
    }
    const campaignsWithAccounts = await query(`SELECT id, name, linkedin_account_id FROM campaigns WHERE linkedin_account_id IS NOT NULL`);
    log?.info({ count: campaignsWithAccounts.length }, "[CLEANUP_CAMPAIGNS] Found campaigns to check");
    const results = {
        total_checked: campaignsWithAccounts.length,
        dispatched: 0,
        dry_run: dryRun,
    };
    if (dryRun) {
        return { success: true, ...results };
    }
    if (!actionQueue) {
        log?.warn("[CRON_CLEANUP_CAMPAIGNS] actionQueue missing, cannot dispatch");
        return { success: true, ...results, skipped: campaignsWithAccounts.length };
    }
    for (const campaign of campaignsWithAccounts) {
        if (!campaign.linkedin_account_id)
            continue;
        await actionQueue.add(ACTION_CLEANUP_CAMPAIGN, { campaign_id: campaign.id, linkedin_account_id: campaign.linkedin_account_id }, { jobId: `cleanup-campaign-${campaign.id}`, removeOnComplete: true });
        results.dispatched++;
    }
    log?.info(results, "[CLEANUP_CAMPAIGNS] cron:cleanup-campaigns completed");
    return { success: true, ...results };
}
