import { query } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { LEAD_STATUS } from "@plutomis/shared-constants";
export const CRON_REACT_POSTS_JOB = "cron:react-posts";
export async function runCronReactPostsJob(db, actionQueue, log, options) {
    log?.info("Running cron:react-posts");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_REACT_POSTS] DRY RUN MODE - no changes will be made");
    }
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_REACT_MAX_WAITING_BACKLOG", 5);
    if (waiting >= maxBacklog) {
        log?.warn({ waiting, maxBacklog }, "Skipping cron:react-posts — automation backlog at cap");
        return { success: true, skipped_backlog: true, total_reactions: 0, dry_run: dryRun };
    }
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (accounts.length === 0) {
        return { success: true, message: "No active accounts", reacted: 0, dry_run: dryRun };
    }
    const now = new Date();
    const results = {
        total_reactions: 0,
        total_skipped: 0,
        accounts_processed: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const account of accounts) {
        // v1 parity: filter campaigns by account via linkedin_account_id OR JSON_CONTAINS(linkedin_account_ids, ?)
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?)) LIMIT 50`, ["active", account.id, JSON.stringify(account.id)]);
        if (!accountCampaigns.length) {
            log?.info(`[CRON_REACT_POSTS] No campaigns for account ${account.id}`);
            continue;
        }
        let mostOverdueLead = null;
        let mostOverdueCampaign = null;
        let mostOverdueMs = -Infinity;
        for (const campaign of accountCampaigns) {
            const campaignAny = campaign;
            if (!campaignAny.enable_react_to_post) {
                log?.info({ campaign_id: campaign.id, name: campaign.name }, "[CRON_REACT_DEBUG] enable_react_to_post disabled");
                continue;
            }
            if (!isWithinWorkingHours(campaign)) {
                log?.info({ campaign_id: campaign.id, name: campaign.name }, "[CRON_REACT_DEBUG] outside working hours");
                continue;
            }
            const reactDelayDays = campaignAny.react_delay_days || 0;
            const reactDelayHours = campaignAny.react_delay_hours || 0;
            const delayMs = (reactDelayDays * 24 + reactDelayHours) * 60 * 60 * 1000;
            const eligibleLeads = await query(`SELECT * FROM leads WHERE assigned_account_id = ? AND status = ? AND (lead_sheet_id = ? OR campaign_id = ?) AND post_reacted = 0 ORDER BY accepted_date ASC, id ASC LIMIT 50`, [account.id, LEAD_STATUS.ACCEPTED, campaign.lead_sheet_id, campaign.id]);
            log?.info({ campaign_id: campaign.id, eligible_count: eligibleLeads.length, react_delay_days: reactDelayDays }, "[CRON_REACT_DEBUG] queried eligible leads");
            for (const lead of eligibleLeads) {
                // v1: post_reacted = false or IS NULL
                const isReacted = lead.post_reacted === true || lead.post_reacted === 1 || lead.post_reacted === "true" || lead.post_reacted === "1";
                if (isReacted)
                    continue;
                if (!lead.accepted_date) {
                    log?.info({ lead_id: lead.id }, "[CRON_REACT_DEBUG] lead missing accepted_date");
                    continue;
                }
                const baseTime = new Date(lead.accepted_date).getTime();
                const elapsedMs = now.getTime() - baseTime;
                if (elapsedMs >= delayMs) {
                    const overdueMs = elapsedMs - delayMs;
                    if (overdueMs > mostOverdueMs) {
                        mostOverdueMs = overdueMs;
                        mostOverdueLead = lead;
                        mostOverdueCampaign = campaign;
                        log?.info({ lead_id: lead.id, overdue_ms: overdueMs, campaign_id: campaign.id }, "[CRON_REACT_DEBUG] resolved lead");
                    }
                }
                else {
                    log?.info({ lead_id: lead.id, elapsed_ms: elapsedMs, delay_ms: delayMs }, "[CRON_REACT_DEBUG] lead not yet overdue");
                }
            }
        }
        if (!mostOverdueLead || !mostOverdueCampaign) {
            continue;
        }
        const profileId = mostOverdueLead.profile_id;
        if (!profileId) {
            results.total_skipped += 1;
            continue;
        }
        if (dryRun) {
            results.details.push({
                lead_id: mostOverdueLead.id,
                lead_name: mostOverdueLead.name,
                campaign_id: mostOverdueCampaign.id,
                action: "would_enqueue_react_to_post",
            });
            results.accounts_processed += 1;
            results.total_reactions += 1;
            continue;
        }
        try {
            await actionQueue.add("action:react-to-post", {
                lead_id: mostOverdueLead.id,
                profile_id: profileId,
                account_id: account.id,
                campaign_id: mostOverdueCampaign.id,
                workspace_id: mostOverdueCampaign.workspace_id,
            }, { jobId: `react-to-post-${mostOverdueLead.id}-${Date.now()}`, removeOnComplete: true });
            results.accounts_processed += 1;
            results.total_reactions += 1;
            results.details.push({
                lead_id: mostOverdueLead.id,
                lead_name: mostOverdueLead.name,
                campaign_id: mostOverdueCampaign.id,
                action: "enqueued_react_to_post",
            });
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: mostOverdueLead.id, error: err.message }, "[CRON_REACT_POSTS] Failed to enqueue");
            log?.error(err.stack);
            results.errors++;
        }
    }
    log?.info(results, "cron:react-posts completed");
    return { success: true, ...results };
}
