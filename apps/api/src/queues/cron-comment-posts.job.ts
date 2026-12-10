import { query, queryOne, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { commentOnPost } from "../services/comment-on-post.service.js";
export const CRON_COMMENT_POSTS_JOB = "cron:comment-posts";
export const ACTION_COMMENT = "action:comment";
export async function runCronCommentPostsJob(db, actionQueue, log, options) {
    log?.info("Running cron:comment-posts");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_COMMENT_POSTS] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_COMMENT_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:comment-posts — automation backlog at cap");
            return { success: true, skipped_backlog: true, commented: 0, dry_run: dryRun };
        }
    }
    // Fetch leads at the post_comment step. Only leads of an ACTIVE campaign on an ACTIVE LinkedIn account, never ignored ones: the query used to
    // take any 50 leads at this step across every workspace and check the campaign and account afterwards, so 50 leads of paused campaigns (or
    // removed accounts) would have blocked every other workspace. Two plain lookups instead of a JOIN (the tables differ in collation).
    const activeCampaignIds = (await query(`SELECT id FROM campaigns WHERE status = ?`, ["active"])).map((c: any) => c.id);
    const activeAccountIds = (await query(`SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND status = ?`, ["active"])).map((a: any) => a.id);
    const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");
    const leadsToComment: any[] = activeCampaignIds.length && activeAccountIds.length
        ? await query(`SELECT * FROM leads WHERE process_step = 'post_comment' AND (status IS NULL OR status <> ?) AND campaign_id IN (${marks(activeCampaignIds.length)}) AND assigned_account_id IN (${marks(activeAccountIds.length)}) ORDER BY updated_at ASC, id ASC LIMIT 50`, ["ignored", ...activeCampaignIds, ...activeAccountIds])
        : [];
    if (leadsToComment.length === 0) {
        log?.info("[CRON_COMMENT_POSTS] No leads at post_comment step");
        return { success: true, commented: 0, skipped: "no_leads" };
    }
    log?.info(`[CRON_COMMENT_POSTS] Found ${leadsToComment.length} leads to comment for`);
    const results = {
        commented: 0,
        enqueued: 0,
        skipped: 0,
        failed: 0,
        details: [],
    };
    for (const lead of leadsToComment) {
        // Skip leads without assigned account
        if (!lead.assigned_account_id) {
            log?.info(`[CRON_COMMENT_POSTS] Skipping lead ${lead.id} — no assigned account`);
            results.skipped++;
            continue;
        }
        // Verify account is active
        let accountActive = false;
        let accountLinkedInId = null;
        try {
            const account = await queryOne(`SELECT id, account_id, status FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [lead.assigned_account_id]);
            if (account && account.status === "active") {
                accountActive = true;
                accountLinkedInId = account.account_id;
            }
        }
        catch (e) {
            log?.warn(`[CRON_COMMENT_POSTS] Account lookup failed for ${lead.assigned_account_id}: ${e.message}`);
        }
        if (!accountActive) {
            log?.info(`[CRON_COMMENT_POSTS] Skipping — account ${lead.assigned_account_id} not active`);
            results.skipped++;
            continue;
        }
        // Get campaign to check working hours and get comment text
        if (!lead.campaign_id) {
            log?.info(`[CRON_COMMENT_POSTS] Lead ${lead.id} has no campaign_id`);
            results.skipped++;
            continue;
        }
        let campaign = null;
        try {
            campaign = await queryOne(`SELECT id, status, linkedin_account_id, workspace_id, name, auto_comment_text, ai_comment_prompt, enable_ai_comment_reply, working_hours, schedule_timezone FROM campaigns WHERE id = ? LIMIT 1`, [lead.campaign_id]);
        }
        catch (e) {
            log?.warn(`[CRON_COMMENT_POSTS] Campaign lookup failed for ${lead.campaign_id}: ${e.message}`);
            results.skipped++;
            continue;
        }
        if (!campaign) {
            log?.info(`[CRON_COMMENT_POSTS] Campaign ${lead.campaign_id} not found`);
            results.skipped++;
            continue;
        }
        if (campaign.status !== "active") {
            log?.info(`[CRON_COMMENT_POSTS] Skipping — campaign ${campaign.id} is not active (${campaign.status})`);
            results.skipped++;
            continue;
        }
        if (!isWithinWorkingHours(campaign)) {
            log?.info(`[CRON_COMMENT_POSTS] Skipping — outside working hours for campaign ${campaign.id}`);
            results.skipped++;
            continue;
        }
        // Get the post URL from lead_sheet
        if (!lead.lead_sheet_id) {
            log?.info(`[CRON_COMMENT_POSTS] Lead ${lead.id} has no lead_sheet_id`);
            results.skipped++;
            continue;
        }
        let postUrl = null;
        try {
            const leadSheet = await queryOne(`SELECT id, source_post_id FROM lead_sheets WHERE id = ? LIMIT 1`, [lead.lead_sheet_id]);
            postUrl = leadSheet?.source_post_id ?? null;
        }
        catch (e) {
            log?.warn(`[CRON_COMMENT_POSTS] LeadSheet lookup failed for ${lead.lead_sheet_id}: ${e.message}`);
            results.skipped++;
            continue;
        }
        if (!postUrl) {
            log?.info(`[CRON_COMMENT_POSTS] LeadSheet ${lead.lead_sheet_id} has no source_post_id`);
            results.skipped++;
            continue;
        }
        // Get comment text — prefer auto_comment_text, fallback to default
        const commentText = typeof campaign.auto_comment_text === "string" && campaign.auto_comment_text.trim()
            ? campaign.auto_comment_text.trim()
            : null;
        if (!commentText) {
            log?.info(`[CRON_COMMENT_POSTS] Campaign ${campaign.id} has no auto_comment_text — skipping lead ${lead.id}`);
            results.skipped++;
            continue;
        }
        // Enqueue action:comment job to automation queue
        if (actionQueue) {
            const jobData = {
                lead_id: lead.id,
                post_url: postUrl,
                account_id: accountLinkedInId ?? lead.assigned_account_id,
                text: commentText,
                campaign_id: campaign.id,
                workspace_id: campaign.workspace_id ?? undefined,
            };
            if (!dryRun) {
                await actionQueue.add(ACTION_COMMENT, jobData, {
                    jobId: `comment-${lead.id}-${Date.now()}`,
                    removeOnComplete: true,
                });
                log?.info(`[CRON_COMMENT_POSTS] Enqueued action:comment for lead ${lead.id} (post: ${postUrl})`);
            }
            else {
                log?.info(`[CRON_COMMENT_POSTS] DRY RUN: would enqueue comment for lead ${lead.id}`);
            }
        }
        else {
            // No automation queue — call commentOnPost directly (fallback)
            if (!dryRun) {
                const result = await commentOnPost(db, {
                    post_url: postUrl,
                    account_id: accountLinkedInId ?? lead.assigned_account_id,
                    text: commentText,
                    lead_id: lead.id,
                }, log);
                if (result.success) {
                    // Update lead status
                    await execute(`UPDATE leads SET status = 'commented', process_step = 'profile_view', updated_at = ? WHERE id = ?`, [new Date(), lead.id]);
                    results.commented++;
                }
                else {
                    log?.error(`[CRON_COMMENT_POSTS] Failed to comment for lead ${lead.id}: ${result.error}`);
                    results.failed++;
                }
            }
        }
        results.enqueued++;
        results.details.push({
            lead_id: lead.id,
            post_url: postUrl,
            action: dryRun ? "dry_run" : (actionQueue ? "enqueued" : "commented"),
        });
    }
    log?.info(results, "cron:comment-posts completed");
    return { success: true, ...results, dry_run: dryRun };
}
