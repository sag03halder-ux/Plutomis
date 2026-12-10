import { query } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { LEAD_STATUS } from "@plutomis/shared-constants";
export const CRON_WITHDRAW_STALE_JOB = "cron:withdraw-stale";
export async function runCronWithdrawStaleJob(db, actionQueue, log, options) {
    log?.info("Running cron:withdraw-stale");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_WITHDRAW_STALE] DRY RUN MODE - no changes will be made");
    }
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_WITHDRAW_MAX_WAITING_BACKLOG", 5);
    if (waiting >= maxBacklog) {
        log?.warn({ waiting, maxBacklog }, "Skipping cron:withdraw-stale — automation backlog at cap");
        return { success: true, skipped_backlog: true, withdrawn: 0, dry_run: dryRun };
    }
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (accounts.length === 0) {
        return { success: true, message: "No active accounts", withdrawn: 0, dry_run: dryRun };
    }
    const results = {
        total_withdrawn: 0,
        total_skipped: 0,
        accounts_processed: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    const todayUTC = new Date().toISOString().split("T")[0];
    const DAILY_WITHDRAW_LIMIT = 100;
    for (const account of accounts) {
        let dailyMetrics = {};
        try {
            const raw = account.daily_metrics;
            dailyMetrics = typeof raw === "string" ? JSON.parse(raw) : raw || {};
        }
        catch {
            dailyMetrics = {};
        }
        const todayMetrics = dailyMetrics[todayUTC] || {};
        const withdrawnToday = todayMetrics.connections_withdrawn || 0;
        if (withdrawnToday >= DAILY_WITHDRAW_LIMIT) {
            results.total_skipped += 1;
            continue;
        }
        // v1 parity: filter campaigns by account via linkedin_account_id OR JSON_CONTAINS(linkedin_account_ids, ?)
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?)) LIMIT 50`, ["active", account.id, JSON.stringify(account.id)]);
        if (!accountCampaigns.length) {
            log?.info(`[CRON_WITHDRAW_STALE] No campaigns for account ${account.id}`);
            continue;
        }
        let nextLead = null;
        let nextCampaign = null;
        for (const campaign of accountCampaigns) {
            const campaignAny = campaign;
            if (!campaignAny.enable_withdraw_request)
                continue;
            if (!isWithinWorkingHours(campaign))
                continue;
            const withdrawDelayDays = campaignAny.withdraw_delay_days || 7;
            const cutoffDate = new Date();
            cutoffDate.setDate(cutoffDate.getDate() - withdrawDelayDays);
            // Only THIS campaign's leads, already past the delay, that actually have an invitation to withdraw, oldest
            // first. The query used to take any of the account's pending leads (so campaign B, with withdrawing
            // switched off, lost its invitations after campaign A's delay: LinkedIn then blocks re-inviting for
            // weeks), with no order, so one lead without an invitation id sat first and blocked every withdrawal.
            const staleLeads = await query(`SELECT * FROM leads
        WHERE assigned_account_id = ? AND status = ?
          AND invitation_id IS NOT NULL
          AND COALESCE(sent_date, updated_at) < ?
          AND (campaign_id = ? OR (campaign_id IS NULL AND lead_sheet_id <=> ?))
        ORDER BY COALESCE(sent_date, updated_at) ASC, id ASC
        LIMIT 20`, [account.id, LEAD_STATUS.CONNECTION_SENT, cutoffDate, campaign.id, campaignAny.lead_sheet_id ?? null]);
            for (const lead of staleLeads) {
                nextLead = lead;
                nextCampaign = campaign;
                break;
            }
            if (nextLead)
                break;
        }
        if (!nextLead || !nextCampaign) {
            continue;
        }
        if (!nextLead.invitation_id) {
            results.total_skipped += 1;
            continue;
        }
        if (dryRun) {
            results.details.push({
                lead_id: nextLead.id,
                lead_name: nextLead.name,
                campaign_id: nextCampaign.id,
                action: "would_enqueue_withdraw_connection",
            });
            results.accounts_processed += 1;
            results.total_withdrawn += 1;
            continue;
        }
        try {
            await actionQueue.add("action:withdraw-connection", {
                lead_id: nextLead.id,
                invitation_id: nextLead.invitation_id,
                account_id: account.id,
                campaign_id: nextCampaign.id,
                workspace_id: nextCampaign.workspace_id,
            }, { jobId: `withdraw-conn-${nextLead.id}-${Date.now()}`, removeOnComplete: true });
            results.accounts_processed += 1;
            results.total_withdrawn += 1;
            results.details.push({
                lead_id: nextLead.id,
                lead_name: nextLead.name,
                campaign_id: nextCampaign.id,
                action: "enqueued_withdraw_connection",
            });
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: nextLead.id, error: err.message }, "[CRON_WITHDRAW_STALE] Failed to enqueue");
            log?.error(err.stack);
            results.errors++;
        }
    }
    log?.info(results, "cron:withdraw-stale completed");
    return { success: true, ...results };
}
