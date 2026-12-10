import { query, queryOne } from "@plutomis/db";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { ACTION_MONITOR_COMMENTS_ACCOUNT } from "./action-constants.js";
export const CRON_MONITOR_POST_COMMENTS_JOB = "cron:monitor-post-comments";
/**
 * Pure dispatcher — for each (account × campaign × lead_sheet × scheduled_post)
 * combination that has a published post, enqueue one
 * `action:monitor-comments-account` job into the dedicated queue. The
 * actual Unipile fetch + Groq reply + lead creation happens in the worker.
 */
export async function runCronMonitorPostCommentsJob(db, log, options) {
    log.info("Running cron:monitor-post-comments (dispatcher mode)");
    const dryRun = options?.dryRun ?? false;
    const actionQueue = options?.actionQueue ?? null;
    if (dryRun) {
        log.info("[CRON_MONITOR_COMMENTS] DRY RUN MODE - no changes will be made");
    }
    const activeAccounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (activeAccounts.length === 0) {
        return { success: true, message: "No active accounts", dispatched: 0 };
    }
    let totalDispatched = 0;
    let totalSkipped = 0;
    const details = [];
    for (const account of activeAccounts) {
        const activeCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?)) LIMIT 50`, ["active", account.id, JSON.stringify(account.id)]);
        if (activeCampaigns.length === 0) {
            log.info({ account_id: account.id }, "[CRON_MONITOR_COMMENTS] No active campaigns for account");
            continue;
        }
        for (const campaign of activeCampaigns) {
            const leadSheetId = campaign.lead_sheet_id;
            if (!leadSheetId)
                continue;
            const leadSheet = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? LIMIT 1`, [leadSheetId]);
            if (!leadSheet)
                continue;
            const sourcePostId = leadSheet.source_post_id;
            if (!sourcePostId)
                continue;
            const scheduledPost = await queryOne(`SELECT * FROM scheduled_posts WHERE id = ? LIMIT 1`, [sourcePostId]);
            if (!scheduledPost)
                continue;
            const unipilePostId = scheduledPost.unipile_post_id;
            if (!unipilePostId) {
                log.info({ campaign_id: campaign.id, post_id: sourcePostId }, "Post not published yet, skipping");
                continue;
            }
            if (!isWithinWorkingHours(campaign)) {
                continue;
            }
            // Prefer the Unipile-hosted account_id over the DB UUID. If the row has no
            // Unipile id, fail loudly instead of silently sending the DB UUID (which
            // would 404 on Unipile).
            const unipileAccountId = account.account_id;
            if (!unipileAccountId) {
                log.warn({ account_id: account.id }, "[CRON_MONITOR_POST_COMMENTS] LinkedIn account has no Unipile account_id — skipping");
                continue;
            }
            const enableAiReply = campaign.enable_ai_comment_reply;
            const aiPrompt = campaign.ai_comment_prompt;
            const autoReplyText = campaign.auto_reply_text;
            const secondReplyText = campaign.second_reply_text;
            const secondReplyDelayDays = campaign.second_reply_delay_days;
            if (dryRun) {
                totalDispatched++;
                details.push({ campaign_id: campaign.id, post_id: unipilePostId, action: "would_dispatch" });
                continue;
            }
            if (!actionQueue) {
                log.warn("[CRON_MONITOR_COMMENTS] actionQueue missing, cannot dispatch");
                totalSkipped++;
                continue;
            }
            try {
                await actionQueue.add(ACTION_MONITOR_COMMENTS_ACCOUNT, {
                    account_id: account.id,
                    campaign_id: campaign.id,
                    lead_sheet_id: leadSheetId,
                    unipile_post_id: unipilePostId,
                    post_text: scheduledPost.text,
                    unipile_account_id: unipileAccountId,
                    workspace_id: campaign.workspace_id,
                    enable_ai_comment_reply: Boolean(enableAiReply),
                    ai_comment_prompt: aiPrompt,
                    auto_reply_text: autoReplyText,
                    second_reply_text: secondReplyText,
                    second_reply_delay_days: secondReplyDelayDays,
                }, {
                    jobId: `monitor-comments-${campaign.id}-${unipilePostId}-${Date.now()}`,
                    removeOnComplete: true,
                });
                totalDispatched++;
                details.push({ campaign_id: campaign.id, post_id: unipilePostId, action: "dispatched" });
            }
            catch (error) {
                const err = error;
                log.error({ campaign_id: campaign.id, error: err.message }, "[CRON_MONITOR_COMMENTS] Failed to dispatch");
                totalSkipped++;
            }
        }
    }
    log.info({ dispatched: totalDispatched, skipped: totalSkipped }, "cron:monitor-post-comments completed");
    return {
        success: true,
        dispatched: totalDispatched,
        skipped: totalSkipped,
        details,
    };
}
