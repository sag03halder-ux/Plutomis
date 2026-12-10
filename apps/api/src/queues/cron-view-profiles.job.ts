import { query } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { campaignLeadScope, warnIfStarved } from "../lib/campaign-lead-scope.js";
import { effectiveDaily, getDailyMetric } from "../lib/daily-metrics.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { applyCronDelay } from "../lib/cron-delay.js";
export const CRON_VIEW_PROFILES_JOB = "cron:view-profiles";
export const ACTION_VIEW_PROFILE = "action:view-profile";
export async function runCronViewProfilesJob(db, actionQueue, log) {
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_VIEW_MAX_WAITING_BACKLOG", 5);
    if (waiting >= maxBacklog) {
        log.warn({ waiting, maxBacklog }, "Skipping cron:view-profiles — automation backlog");
        return {
            success: true,
            skipped_backlog: true,
            view_profile_waiting: waiting,
            total_viewed: 0,
        };
    }
    await applyCronDelay((msg) => log?.info(msg));
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (!accounts.length) {
        return { success: true, message: "No active accounts", total_viewed: 0 };
    }
    const now = new Date();
    const results = {
        total_viewed: 0,
        total_skipped: 0,
        accounts_processed: 0,
        details: [],
    };
    for (const account of accounts) {
        const dailyLimit = effectiveDaily(account, "connection", log);
        const viewedToday = getDailyMetric(account.daily_metrics, "profiles_viewed");
        if (viewedToday >= dailyLimit) {
            results.total_skipped += 1;
            log.info({ account_id: account.id, account_name: account.account_name, viewedToday, dailyLimit }, "[CRON_VIEW] Daily profile-view limit reached for account");
            continue;
        }
        // v1 parity: get campaigns where linkedin_account_ids contains account OR linkedin_account_id = account
        const relevantCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?))`, ["active", account.id, JSON.stringify(account.id)]);
        if (!relevantCampaigns.length)
            continue;
        // Only leads of the account's active, in-hours campaigns (never ignored ones) take one of the 20 places, oldest due first across those
        // campaigns: see lib/campaign-lead-scope.ts (the filter used to run after the LIMIT, so another campaign's leads could fill every place).
        const scope = campaignLeadScope(relevantCampaigns, relevantCampaigns.filter((campaign) => isWithinWorkingHours(campaign)));
        if (scope.empty)
            continue;
        let nextLead = null;
        let nextCampaign = null;
        const ready = await query(`SELECT * FROM leads WHERE assigned_account_id = ? AND status = ? AND process_step = ? AND scheduled_for <= ? AND ${scope.sql} ORDER BY scheduled_for ASC, id ASC LIMIT 20`, [account.id, LEAD_STATUS.INITIALIZED, PROCESS_STEP.PROFILE_VIEW, now, ...scope.params]);
        for (const lead of ready) {
            const campaign = scope.campaignOf(lead);
            if (campaign) {
                nextLead = lead;
                nextCampaign = campaign;
                break;
            }
        }
        warnIfStarved(log, "CRON_VIEW", account.id, ready.length, nextLead ? 1 : 0);
        if (!nextLead || !nextCampaign)
            continue;
        const profileId = nextLead.profile_id;
        if (!profileId) {
            log.warn({ leadId: nextLead.id }, "Lead missing profile_id");
            results.total_skipped += 1;
            continue;
        }
        await actionQueue.add(ACTION_VIEW_PROFILE, {
            lead_id: nextLead.id,
            profile_id: profileId,
            account_id: account.account_id ?? account.account_name,
            campaign_id: nextCampaign.id,
            workspace_id: nextCampaign.workspace_id,
        }, { jobId: `view-profile-${nextLead.id}-${Date.now()}`, removeOnComplete: true });
        results.accounts_processed += 1;
        results.total_viewed += 1;
        results.details.push({
            lead_id: nextLead.id,
            campaign_id: nextCampaign.id,
            account: account.account_name,
            action: "enqueued_view_profile",
        });
    }
    log.info(results, "cron:view-profiles completed");
    return { success: true, ...results };
}
