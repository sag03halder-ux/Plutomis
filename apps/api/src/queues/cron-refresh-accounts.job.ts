import { query } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { ACTION_REFRESH_ACCOUNT } from "./action-constants.js";
export const CRON_REFRESH_ACCOUNTS_JOB = "cron:refresh-accounts";
/**
 * Pure dispatcher — for each active LinkedIn account, enqueue one
 * `action:refresh-account` job into the dedicated queue. The actual
 * Unipile `/api/v1/users/me` call happens in the action worker.
 */
export async function runCronRefreshAccountsJob(db, actionQueue, log, options) {
    log?.info("Running cron:refresh-accounts (dispatcher mode)");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_REFRESH_ACCOUNTS] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_REFRESH_MAX_WAITING_BACKLOG", 10);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:refresh-accounts — automation backlog at cap");
            return { success: true, skipped_backlog: true, dispatched: 0, dry_run: dryRun };
        }
    }
    const activeAccounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (activeAccounts.length === 0) {
        return { success: true, message: "No active LinkedIn accounts to refresh", dispatched: 0, dry_run: dryRun };
    }
    const results = {
        total_accounts: activeAccounts.length,
        dispatched: 0,
        skipped: 0,
        failed: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const account of activeAccounts) {
        if (!account.account_id) {
            results.skipped++;
            results.details.push({
                account_id: account.id,
                reason: "no_account_id",
            });
            continue;
        }
        if (dryRun) {
            results.dispatched++;
            results.details.push({
                account_id: account.id,
                unipile_account_id: account.account_id,
                action: "would_dispatch",
            });
            continue;
        }
        if (!actionQueue) {
            log?.warn("[CRON_REFRESH_ACCOUNTS] actionQueue missing, cannot dispatch");
            results.failed++;
            continue;
        }
        try {
            await actionQueue.add(ACTION_REFRESH_ACCOUNT, { account_id: account.id, unipile_account_id: account.account_id }, {
                jobId: `refresh-account-${account.id}-${Date.now()}`,
                removeOnComplete: true,
            });
            results.dispatched++;
            results.details.push({
                account_id: account.id,
                unipile_account_id: account.account_id,
                action: "dispatched",
            });
        }
        catch (error) {
            const err = error;
            log?.error({ account_id: account.id, error: err.message }, "[CRON_REFRESH_ACCOUNTS] Failed to dispatch");
            results.failed++;
        }
    }
    log?.info(results, "cron:refresh-accounts completed");
    return { success: true, ...results };
}
