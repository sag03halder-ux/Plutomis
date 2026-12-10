import { query, queryOne } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { applyCronDelay } from "../lib/cronDelayUtils.js";
import { effectiveDaily, effectiveFeedDailyLimit, getDailyMetric, todayUtc, } from "../lib/daily-metrics.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { ACTION_FEED_AUTO_ACCOUNT, } from "./action-constants.js";
import { runFeedAutoAccountAction, } from "../services/feed-auto-account.service.js";
import { recordFeedActivity } from "../services/feed-activity.service.js";
export const CRON_FEED_AUTOMATION_JOB = "cron:feed-automation";
/**
 * Pure dispatcher — for each active feed_automation_settings record,
 * enqueue one `action:feed-auto-account` job into the dedicated queue.
 * The actual feed-scrape, AI-comment, like, and lead-create work happens
 * in the action-feed-auto worker (concurrency=100).
 *
 * With `inline: true`, runs the action service synchronously per settings
 * and aggregates V1-shape results for the manual `/feed/run-automation` route.
 */
export async function runCronFeedAutomationJob(db, actionQueue, log, options) {
    log?.info({ options }, "Running cron:feed-automation (dispatcher mode)");
    const dryRun = options?.dryRun ?? false;
    const inline = options?.inline ?? false;
    const workspaceId = options?.workspace_id ?? null;
    if (dryRun) {
        log?.info("[CRON_FEED_AUTOMATION] DRY RUN MODE - no changes will be made");
    }
    await applyCronDelay((msg) => log?.info(msg));
    if (actionQueue && !inline) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_FEED_AUTO_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:feed-automation — automation backlog at cap");
            return { success: true, skipped_backlog: true, dispatched: 0, dry_run: dryRun };
        }
    }
    let allActiveSettings = await query(workspaceId
        ? `SELECT * FROM feed_automation_settings WHERE is_active = ? AND workspace_id = ?`
        : `SELECT * FROM feed_automation_settings WHERE is_active = ?`, workspaceId ? [true, workspaceId] : [true]);
    // Content Automation "run until": a scheduled run skips workspaces whose end
    // date has passed (a manual inline run is deliberate and is not filtered).
    // Defensive: if migration 31 has not been applied, behave exactly as before.
    if (!inline && allActiveSettings.length > 0) {
        try {
            const ended = await query(`SELECT workspace_id FROM content_automation_settings WHERE run_until IS NOT NULL AND run_until < UTC_DATE()`, []);
            if (ended.length > 0) {
                const endedIds = new Set(ended.map((r) => r.workspace_id));
                const before = allActiveSettings.length;
                allActiveSettings = allActiveSettings.filter((s) => !endedIds.has(s.workspace_id));
                if (allActiveSettings.length < before) {
                    log?.info({ skipped: before - allActiveSettings.length }, "[CRON_FEED_AUTOMATION] Skipping workspaces past their Content Automation end date");
                }
            }
        }
        catch (err) {
            log?.warn({ err: String(err) }, "[CRON_FEED_AUTOMATION] run_until check unavailable, running unfiltered");
        }
    }
    if (allActiveSettings.length === 0) {
        if (inline) {
            return {
                success: true,
                processed: 0,
                results: [],
                summary: { total_accounts: 0, successful: 0, skipped: 0, failed: 0 },
                message: "No active feed automation settings",
            };
        }
        return { success: true, message: "No active feed automation settings", dispatched: 0, dry_run: dryRun };
    }
    // Inline mode: run synchronously per settings, aggregate V1-shape output
    if (inline) {
        const results = [];
        for (const settings of allActiveSettings) {
            try {
                const result = await runFeedAutoAccountAction(db, { settings_id: settings.id, workspace_id: settings.workspace_id }, log);
                results.push(result);
            }
            catch (err) {
                log?.error({ settings_id: settings.id, err: err.message }, "[CRON_FEED_AUTOMATION] Inline action threw");
                results.push({
                    success: false,
                    error: err.message,
                    settings_id: settings.id,
                    account_id: settings.linkedin_account_id ?? undefined,
                });
            }
        }
        const successCount = results.filter((r) => r.success && !r.skipped).length;
        const skippedCount = results.filter((r) => r.skipped).length;
        const failedCount = results.filter((r) => !r.success).length;
        log?.info({ total: allActiveSettings.length, successCount, skippedCount, failedCount }, "[CRON_FEED_AUTOMATION] Inline run complete");
        return {
            success: true,
            processed: allActiveSettings.length,
            results,
            summary: {
                total_accounts: allActiveSettings.length,
                successful: successCount,
                skipped: skippedCount,
                failed: failedCount,
            },
            message: `Processed ${allActiveSettings.length} accounts: ${successCount} successful, ${skippedCount} skipped, ${failedCount} failed`,
        };
    }
    // Dispatcher mode: enqueue one job per settings
    const results = {
        dispatched: 0,
        skipped: 0,
        failed: 0,
        details: [],
        dry_run: dryRun,
    };
    const today = todayUtc();
    for (const settings of allActiveSettings) {
        try {
            const accountId = settings.linkedin_account_id;
            if (!accountId) {
                results.skipped++;
                results.details.push({ settings_id: settings.id, error: "No linkedin_account_id" });
                continue;
            }
            const linkedInAccount = await queryOne(settings.workspace_id
                ? `SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1`
                : `SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, settings.workspace_id ? [accountId, settings.workspace_id] : [accountId]);
            // The Engagement page shows why nothing posted: each pre-check skip below is logged (best-effort, folded when repeated).
            const noteSkip = (reason) => dryRun ? undefined : recordFeedActivity({ id: settings.id, workspace_id: settings.workspace_id, linkedin_account_id: accountId }, { outcome: "skipped", reason_code: reason }, log);
            if (!linkedInAccount || linkedInAccount.status !== "active") {
                await noteSkip("account_not_active");
                results.skipped++;
                results.details.push({ settings_id: settings.id, error: "Account not active" });
                continue;
            }
            // Outside working hours nothing is dispatched (the service checks again before it posts)
            if (!isWithinWorkingHours(settings)) {
                await noteSkip("outside_working_hours");
                results.skipped++;
                results.details.push({ settings_id: settings.id, reason: "outside_working_hours" });
                continue;
            }
            // Pre-check per-settings daily limit (cheap, saves dispatching a job that will be skipped)
            const dailyLimit = effectiveFeedDailyLimit(settings, log);
            let currentInteractions = settings.interactions_today || 0;
            const lastRunDate = settings.last_run_date;
            if (lastRunDate) {
                const lastRunDateStr = typeof lastRunDate === "string" ? lastRunDate : lastRunDate.toISOString();
                const lastRunDateOnly = lastRunDateStr.split("T")[0];
                if (lastRunDateOnly !== today) {
                    currentInteractions = 0;
                }
            }
            if (currentInteractions >= dailyLimit) {
                await noteSkip("daily_limit_reached");
                results.skipped++;
                results.details.push({ settings_id: settings.id, reason: "daily_limit_reached" });
                continue;
            }
            // Pre-check account-level daily cap (V1 parity: lines 349-368)
            const accountCap = effectiveDaily(linkedInAccount, "message", log);
            const engagementToday = getDailyMetric(linkedInAccount.daily_metrics, "messages_sent") +
                getDailyMetric(linkedInAccount.daily_metrics, "feed_comments");
            if (engagementToday >= accountCap) {
                await noteSkip("account_daily_limit_reached");
                results.skipped++;
                results.details.push({ settings_id: settings.id, reason: "account_daily_limit_reached", engagementToday, accountCap });
                continue;
            }
            if (dryRun) {
                results.dispatched++;
                results.details.push({
                    settings_id: settings.id,
                    account_name: linkedInAccount.account_name,
                    action: "would_dispatch",
                });
                continue;
            }
            if (!actionQueue) {
                log?.warn("[CRON_FEED_AUTOMATION] actionQueue missing, cannot dispatch");
                continue;
            }
            await actionQueue.add(ACTION_FEED_AUTO_ACCOUNT, { settings_id: settings.id, workspace_id: settings.workspace_id }, {
                jobId: `feed-auto-${settings.id}-${Date.now()}`,
                removeOnComplete: true,
            });
            results.dispatched++;
            results.details.push({
                settings_id: settings.id,
                account_name: linkedInAccount.account_name,
                action: "dispatched",
            });
        }
        catch (error) {
            const err = error;
            log?.error({ settings_id: settings.id, error: err.message }, "[CRON_FEED_AUTOMATION] Failed to dispatch");
            results.failed++;
            results.details.push({ settings_id: settings.id, error: err.message });
        }
    }
    log?.info(results, "cron:feed-automation completed");
    return { success: true, ...results };
}
