import { query, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { effectiveDaily, getDailyMetric } from "../lib/daily-metrics.js";
import { campaignLeadScope, warnIfStarved } from "../lib/campaign-lead-scope.js";
import { viewProfile } from "../services/view-profile.service.js";
import { LEAD_STATUS } from "@plutomis/shared-constants";
export const CRON_VIEW_CONNECTED_PROFILES_JOB = "cron:view-connected-profiles";
export async function runCronViewConnectedProfilesJob(db, actionQueue, log, options) {
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_VIEW_CONNECTED] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_VIEW_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:view-connected-profiles — backlog at cap");
            return {
                success: true,
                skipped_backlog: true,
                total_viewed: 0,
                view_profile_waiting: waiting,
                dry_run: dryRun,
            };
        }
    }
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (accounts.length === 0) {
        return { success: true, message: "No active accounts", viewed: 0, dry_run: dryRun };
    }
    const results = {
        total_viewed: 0,
        total_skipped: 0,
        accounts_processed: 0,
        view_profile_waiting_at_start: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const account of accounts) {
        log?.info(`[CRON_VIEW_CONNECTED] Processing account: ${account.account_name}`);
        // Re-views have their own daily counter under the account's daily limit (weekly / 7), separate from first views.
        const acc: any = account;
        if (getDailyMetric(acc.daily_metrics, "profiles_reviewed") >= effectiveDaily(acc, "connection", log)) {
            log?.info({ account_id: acc.id }, "[CRON_VIEW_CONNECTED] Daily re-view limit reached for account");
            results.total_skipped++;
            continue;
        }
        // v1: get campaigns filtered by linkedin_account_ids OR linkedin_account_id
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?))`, ["active", account.id, JSON.stringify(account.id)]);
        if (!accountCampaigns.length) {
            log?.info(`[CRON_VIEW_CONNECTED] No active campaigns for account ${account.account_name}`);
            continue;
        }
        const inHours = accountCampaigns.filter((campaign) => {
            if (isWithinWorkingHours(campaign))
                return true;
            log?.info({ campaign_id: campaign.id }, "[CRON_VIEW_CONNECTED] Campaign outside working hours");
            return false;
        });
        // Only leads of the account's active, in-hours campaigns (never ignored ones) take one of the 20 places: see lib/campaign-lead-scope.ts.
        // Before, the 20 were read per account with no order and no campaign filter: 1,597 accepted leads of old campaigns held every place on
        // 2026-11-12, and a lead that did resolve was paired with whichever campaign the loop was on, not its own.
        const scope = campaignLeadScope(accountCampaigns, inHours);
        if (scope.empty)
            continue;
        let nextLead = null;
        let nextCampaign = null;
        // Only leads that ACCEPTED are re-viewed here (the re-view picks up what LinkedIn shows a connection, such as contact emails).
        // A lead that has not accepted yet (new, waiting for its first profile view, viewed and waiting for its request, or request
        // sent and pending) is never taken: this job used to also take every lead with no connection_status ("v1 stuck leads"), which
        // grabbed brand-new leads before cron:view-profiles, viewed them as post-connection views (their step never moved to the
        // connection request) and spent the account's daily view budget, so on 2026-11-07 only 7 of the 14 leads set up that day got a
        // connection request.
        // Accepted = connection_status 'connected' (every writer sets it with status 'accepted'; the re-view then flips it to 'viewed',
        // which is what ends the loop). The second form covers an older row that was marked accepted without a connection_status: the
        // re-view stamps 'viewed' on it too. Leads already 'viewed' after acceptance are done and are not taken again.
        const allLeads = await query(`SELECT id, profile_id, name, status, assigned_account_id, connection_status, first_name, current_company, lead_sheet_id, campaign_id
         FROM leads WHERE assigned_account_id = ? AND (status IS NULL OR status <> ?)
           AND (connection_status = ? OR (connection_status IS NULL AND status = ?)) AND ${scope.sql}
         ORDER BY COALESCE(accepted_date, updated_at) ASC, id ASC LIMIT 20`, [account.id, "ignored", "connected", LEAD_STATUS.ACCEPTED, ...scope.params]);
        for (const lead of allLeads) {
            const campaign = scope.campaignOf(lead);
            if (!campaign || !lead.profile_id)
                continue;
            nextLead = lead;
            nextCampaign = campaign;
            break;
        }
        warnIfStarved(log, "CRON_VIEW_CONNECTED", account.id, allLeads.length, nextLead ? 1 : 0);
        if (!nextLead || !nextCampaign) {
            log?.info(`[CRON_VIEW_CONNECTED] No ready leads for account ${account.account_name}`);
            continue;
        }
        const profileId = nextLead.profile_id;
        if (!profileId) {
            results.total_skipped++;
            continue;
        }
        log?.info({ lead_id: nextLead.id, lead_name: nextLead.name, campaign_id: nextCampaign.id }, `[CRON_VIEW_CONNECTED] Re-viewing profile: ${nextLead.name}`);
        if (dryRun) {
            results.total_viewed++;
            results.accounts_processed++;
            results.details.push({
                lead_id: nextLead.id,
                lead_name: nextLead.name,
                campaign_id: nextCampaign.id,
                action: "would_review_profile",
            });
            continue;
        }
        try {
            // Prefer the Unipile-hosted account_id over the DB UUID. If missing,
            // skip the lead rather than silently sending the DB UUID (would 404).
            const unipileAccountId = account.account_id;
            if (!unipileAccountId) {
                log.warn({ account_id: account.id }, "[CRON_VIEW_CONNECTED_PROFILES] LinkedIn account has no Unipile account_id — skipping lead");
                continue;
            }
            const result = await viewProfile(db, {
                lead_id: nextLead.id,
                profile_id: profileId,
                account_id: unipileAccountId,
                campaign_id: nextCampaign.id,
                post_connection_view: true,
                workspace_id: nextCampaign.workspace_id ?? undefined,
            }, log);
            if (result.success) {
                results.total_viewed++;
                results.accounts_processed++;
                results.details.push({
                    lead_id: nextLead.id,
                    lead_name: nextLead.name,
                    campaign_id: nextCampaign.id,
                    action: "profile_reviewed",
                });
            }
            else if (result.skipped) {
                results.total_skipped++;
                results.details.push({
                    lead_id: nextLead.id,
                    lead_name: nextLead.name,
                    reason: result.skip_reason || "skipped",
                    skipped: true,
                });
            }
            else {
                throw new Error(result.error || "View profile failed");
            }
        }
        catch (error) {
            const err = error;
            const isTimeout = /timeout|ETIMEDOUT|ECONNRESET/i.test(err.message);
            // v1: defer lead on error (lines 276-285)
            if (!isTimeout) {
                const deferMinutes = parseInt(process.env.CRON_VIEW_DISPATCH_BACKOFF_MINUTES || "60", 10);
                const until = new Date(Date.now() + deferMinutes * 60 * 1000).toISOString();
                try {
                    await execute(`UPDATE leads SET scheduled_for = ?, updated_at = ? WHERE id = ?`, [until, new Date(), nextLead.id]);
                    log?.warn({ lead_id: nextLead.id, until }, "[CRON_VIEW_CONNECTED] Deferred lead after error");
                }
                catch {
                    /* ignore defer failure */
                }
            }
            if (isTimeout) {
                results.total_skipped++;
                results.details.push({
                    lead_id: nextLead.id,
                    reason: "sync_timeout_30s",
                    error: err.message,
                });
            }
            else {
                log?.error({ lead_id: nextLead.id, error: err.message }, "[CRON_VIEW_CONNECTED] View profile error");
                throw err; // v1 rethrows non-timeout errors
            }
        }
    }
    log?.info(results, "cron:view-connected-profiles completed");
    return { success: true, ...results };
}
