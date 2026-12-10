import { query, queryOne } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
export const CRON_RECALCULATE_SCORES_JOB = "cron:recalculate-scores";
export async function runCronRecalculateScoresJob(db, actionQueue, log, options) {
    log?.info("Running cron:recalculate-scores");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_RECALCULATE_SCORES] DRY RUN MODE - no changes will be made");
    }
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_RECALC_MAX_WAITING_BACKLOG", 10);
    if (waiting >= maxBacklog) {
        log?.warn({ waiting, maxBacklog }, "Skipping cron:recalculate-scores — automation backlog at cap");
        return { success: true, skipped_backlog: true, total_enqueued: 0, dry_run: dryRun };
    }
    const twentyFourHoursAgo = new Date();
    twentyFourHoursAgo.setHours(twentyFourHoursAgo.getHours() - 24);
    const results = {
        total_enqueued: 0,
        total_skipped: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    const scoredLeads = await query(`SELECT id, lead_id AS leadId, updated_at AS updatedAt FROM lead_scores WHERE updated_at <= ? LIMIT 100`, [twentyFourHoursAgo]);
    const profileChangedLeads = await query(`SELECT l.id, l.workspace_id AS workspaceId, l.profile_id AS profileId
     FROM leads l
     INNER JOIN lead_scores ls ON ls.lead_id = l.id
     WHERE l.updated_at >= ?
     LIMIT 100`, [twentyFourHoursAgo]);
    const allLeadIds = new Set();
    const leadWorkspaceMap = {};
    const leadProfileMap = {};
    for (const score of scoredLeads) {
        allLeadIds.add(score.leadId);
    }
    for (const lead of profileChangedLeads) {
        if (!allLeadIds.has(lead.id)) {
            allLeadIds.add(lead.id);
        }
        if (lead.workspaceId) {
            leadWorkspaceMap[lead.id] = lead.workspaceId;
        }
        leadProfileMap[lead.id] = lead.profileId;
    }
    if (allLeadIds.size === 0) {
        log?.info("[SCHEDULE_SCORE_RECALC] No leads with outdated scores found");
        return { success: true, total_enqueued: 0, dry_run: dryRun };
    }
    log?.info({ count: allLeadIds.size }, "[SCHEDULE_SCORE_RECALC] Found leads with outdated scores");
    for (const leadId of allLeadIds) {
        try {
            const lead = await queryOne(`SELECT workspace_id AS workspaceId, profile_id AS profileId FROM leads WHERE id = ? LIMIT 1`, [leadId]);
            const workspaceId = leadWorkspaceMap[leadId] || lead?.workspaceId;
            const profileId = leadProfileMap[leadId] || lead?.profileId;
            if (!workspaceId) {
                results.total_skipped++;
                continue;
            }
            if (dryRun) {
                results.details.push({
                    lead_id: leadId,
                    workspace_id: workspaceId,
                    action: "would_enqueue_calculate_lead_score",
                });
                results.total_enqueued++;
                continue;
            }
            await actionQueue.add("action:calculate-lead-score", {
                lead_id: leadId,
                workspace_id: workspaceId,
                account_id: profileId || undefined,
            }, { jobId: `recalc-score-${leadId}-${Date.now()}`, removeOnComplete: true });
            results.total_enqueued++;
            results.details.push({
                lead_id: leadId,
                workspace_id: workspaceId,
                action: "enqueued_calculate_lead_score",
            });
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: leadId, error: err.message }, "[SCHEDULE_SCORE_RECALC] Failed to enqueue");
            log?.error(err.stack);
            results.errors++;
        }
    }
    log?.info({ total_enqueued: results.total_enqueued, errors: results.errors }, "[SCHEDULE_SCORE_RECALC] Completed");
    return { success: true, ...results };
}
