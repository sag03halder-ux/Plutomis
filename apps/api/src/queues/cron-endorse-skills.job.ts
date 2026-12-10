import { query, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { LEAD_STATUS } from "@plutomis/shared-constants";
export const CRON_ENDORSE_SKILLS_JOB = "cron:endorse-skills";
export async function runCronEndorseSkillsJob(db, actionQueue, log, options) {
    log?.info("Running cron:endorse-skills");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_ENDORSE_SKILLS] DRY RUN MODE - no changes will be made");
    }
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_ENDORSE_MAX_WAITING_BACKLOG", 5);
    if (waiting >= maxBacklog) {
        log?.warn({ waiting, maxBacklog }, "Skipping cron:endorse-skills — automation backlog at cap");
        return { success: true, skipped_backlog: true, total_endorsed: 0, dry_run: dryRun };
    }
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (accounts.length === 0) {
        return { success: true, message: "No active accounts", endorsed: 0, dry_run: dryRun };
    }
    const now = new Date();
    const results = {
        total_endorsed: 0,
        total_skipped: 0,
        accounts_processed: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const account of accounts) {
        // v1 parity: get campaigns where linkedin_account_ids contains account OR linkedin_account_id = account
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR (linkedin_account_ids LIKE ? AND linkedin_account_ids LIKE ?)) LIMIT 50`, ["active", account.id, `%${account.id}%`, `%${account.id}%`]);
        if (!accountCampaigns.length)
            continue;
        let mostOverdueLead = null;
        let mostOverdueCampaign = null;
        let mostOverdueMs = -Infinity;
        for (const campaign of accountCampaigns) {
            const campaignAny = campaign;
            // Skip if endorse not enabled
            if (!campaignAny.enable_endorse_skill)
                continue;
            // Skip if outside working hours (v1 parity)
            if (!isWithinWorkingHours(campaign))
                continue;
            const endorseDelayDays = campaignAny.endorse_delay_days || 0;
            const endorseDelayHours = campaignAny.endorse_delay_hours || 0;
            const delayMs = (endorseDelayDays * 24 + endorseDelayHours) * 60 * 60 * 1000;
            // v1 parity: filter leads by lead_sheet_id = campaign.lead_sheet_id
            const leadSheetId = campaign.lead_sheet_id;
            if (!leadSheetId)
                continue;
            const eligibleLeads = await query(`SELECT * FROM leads WHERE lead_sheet_id = ? AND assigned_account_id = ? AND status = ? AND post_reacted = 1 AND skill_endorsed = 0 ORDER BY accepted_date ASC, id ASC LIMIT 50`, [leadSheetId, account.id, LEAD_STATUS.ACCEPTED]);
            for (const lead of eligibleLeads) {
                if (!lead.accepted_date)
                    continue;
                const baseTime = new Date(lead.accepted_date).getTime();
                const elapsedMs = now.getTime() - baseTime;
                if (elapsedMs >= delayMs) {
                    const overdueMs = elapsedMs - delayMs;
                    if (overdueMs > mostOverdueMs) {
                        mostOverdueMs = overdueMs;
                        mostOverdueLead = lead;
                        mostOverdueCampaign = campaign;
                    }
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
                action: "would_enqueue_endorse_skill",
            });
            results.accounts_processed += 1;
            results.total_endorsed += 1;
            continue;
        }
        try {
            await actionQueue.add("action:endorse-skill", {
                lead_id: mostOverdueLead.id,
                profile_id: profileId,
                account_id: account.account_id,
                campaign_id: mostOverdueCampaign.id,
                workspace_id: mostOverdueCampaign.workspace_id,
            }, { jobId: `endorse-skill-${mostOverdueLead.id}-${Date.now()}`, removeOnComplete: true });
            results.accounts_processed += 1;
            results.total_endorsed += 1;
            results.details.push({
                lead_id: mostOverdueLead.id,
                lead_name: mostOverdueLead.name,
                campaign_id: mostOverdueCampaign.id,
                action: "enqueued_endorse_skill",
            });
            // v1 parity: mark skill_endorsed on lead after enqueuing (v1 did this after function completed)
            try {
                await execute(`UPDATE leads SET skill_endorsed = 1, scheduled_for = ? WHERE id = ?`, [new Date(), mostOverdueLead.id]);
            }
            catch (updateError) {
                const err = updateError;
                log?.warn({ lead_id: mostOverdueLead.id, error: err.message }, "[CRON_ENDORSE] Failed to update skill_endorsed flag");
            }
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: mostOverdueLead.id, error: err.message }, "[CRON_ENDORSE_SKILLS] Failed to enqueue");
            log?.error(err.stack);
            results.errors++;
        }
    }
    log?.info(results, "cron:endorse-skills completed");
    return { success: true, ...results };
}
