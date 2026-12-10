import { query, execute } from "@plutomis/db";
import { createLeadToCampaignResolver } from "../lib/campaign-resolver.js";
import { effectiveDaily } from "../lib/daily-metrics.js";
import { coerceMlDailyQuota, getMlTrackerForWorkspaceDay, mlTrackerDayKey, parseMlBacklogCap, parseMlQueueDelayMs, parseMlQueueMaxPerRun, sleep, upsertMlTrackerProcessed, } from "../lib/ml-processing-tracker.js";
import { toCampaignRows, toLeadRow } from "../lib/queue-schema.js";
/**
 * V2 port of Appwrite `cronProcessMLQueue` — orchestrates ML profile analysis
 * by enqueueing jobs on the profile-analysis BullMQ queue.
 */
export async function runProcessMlQueueJob(db, profileAnalysisQueue, log) {
    const waiting = await profileAnalysisQueue.getWaitingCount();
    const backlogCap = parseMlBacklogCap();
    if (waiting >= backlogCap) {
        log.warn({ waiting, backlogCap }, "Skipping ML dispatch — profile-analysis backlog at cap");
        return {
            success: true,
            skipped_backlog: true,
            total_queued: 0,
            lead_ids_queued: [],
        };
    }
    const activeCampaignsRaw = await query(`SELECT * FROM campaigns WHERE status = ? LIMIT 100`, ["active"]);
    if (!activeCampaignsRaw.length) {
        return { success: true, total_queued: 0, lead_ids_queued: [] };
    }
    // Transform snake_case DB columns → camelCase to match the rest of the resolver/queue layer
    const activeCampaigns = toCampaignRows(activeCampaignsRaw);
    const workspaceDailyQuota = new Map();
    const accountsSeenByWorkspace = new Map();
    for (const campaign of activeCampaigns) {
        const workspaceId = campaign.workspaceId;
        const accountId = campaign.linkedinAccountId;
        if (!workspaceId || !accountId)
            continue;
        if (!accountsSeenByWorkspace.has(workspaceId)) {
            accountsSeenByWorkspace.set(workspaceId, new Set());
        }
        const seen = accountsSeenByWorkspace.get(workspaceId);
        if (seen.has(accountId))
            continue;
        try {
            const account = await query(`SELECT id, weekly_connection_limit, daily_import_limit FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [accountId]);
            const dailyLimit = account[0]
                ? effectiveDaily(account[0], "connection", log)
                : 50;
            seen.add(accountId);
            workspaceDailyQuota.set(workspaceId, (workspaceDailyQuota.get(workspaceId) || 0) + dailyLimit);
        }
        catch (err) {
            log.warn({ accountId, err }, "Could not fetch LinkedIn account daily limit");
        }
    }
    const today = mlTrackerDayKey();
    const workspaceTrackerDoc = new Map();
    let leadsProcessedToday = 0;
    let quotaRemaining = 0;
    for (const workspaceId of workspaceDailyQuota.keys()) {
        const doc = await getMlTrackerForWorkspaceDay(db, workspaceId, today);
        workspaceTrackerDoc.set(workspaceId, doc);
        const quota = coerceMlDailyQuota(workspaceDailyQuota.get(workspaceId));
        const used = doc?.leadsProcessed ?? 0;
        leadsProcessedToday += used;
        quotaRemaining += Math.max(0, quota - used);
    }
    if (quotaRemaining <= 0) {
        return {
            success: false,
            reason: "daily_quota_exceeded",
            quota_used: leadsProcessedToday,
            quota_remaining: 0,
            lead_ids_queued: [],
        };
    }
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    const leadsToProcess = await query(`SELECT * FROM leads WHERE needs_ml_analysis = 1 AND ml_analysis_queued_at <= ? LIMIT ?`, [fiveMinutesAgo, quotaRemaining]);
    const { resolve } = createLeadToCampaignResolver(activeCampaigns);
    const filteredLeads = leadsToProcess
        .map((lead) => {
        const campaign = resolve(toLeadRow(lead));
        return campaign
            ? {
                lead,
                workspaceId: campaign.workspaceId,
                campaignId: campaign.id,
            }
            : null;
    })
        .filter(Boolean);
    if (!filteredLeads.length) {
        return {
            success: true,
            total_queued: 0,
            quota_used: leadsProcessedToday,
            quota_remaining: quotaRemaining,
            lead_ids_queued: [],
        };
    }
    for (const { workspaceId } of filteredLeads) {
        if (workspaceTrackerDoc.has(workspaceId))
            continue;
        const doc = await getMlTrackerForWorkspaceDay(db, workspaceId, today);
        workspaceTrackerDoc.set(workspaceId, doc);
    }
    filteredLeads.sort((a, b) => {
        const timeA = a.lead.mlAnalysisQueuedAt?.getTime() ?? 0;
        const timeB = b.lead.mlAnalysisQueuedAt?.getTime() ?? 0;
        return timeA - timeB;
    });
    const maxPerRun = parseMlQueueMaxPerRun();
    const delayMs = parseMlQueueDelayMs();
    const batch = filteredLeads.slice(0, Math.min(filteredLeads.length, maxPerRun));
    const leadIdsQueued = [];
    const processedDeltaByWorkspace = new Map();
    const now = new Date();
    for (let i = 0; i < batch.length; i++) {
        const { lead, workspaceId } = batch[i];
        if (i > 0 && delayMs > 0) {
            await sleep(delayMs);
        }
        try {
            // Resolve account_id from the lead's assigned account so the
            // profile-analysis worker can chain a score-lead job after success.
            const accountId = lead.assigned_account_id ?? undefined;
            await profileAnalysisQueue.add("analyze-lead-profile", {
                lead_id: lead.id,
                workspace_id: workspaceId,
                account_id: accountId,
                force_refresh: false,
            }, {
                jobId: `analyze-lead-${lead.id}-${Date.now()}`,
                removeOnComplete: true,
            });
            await execute(`UPDATE leads SET ml_analysis_queued_at = ?, updated_at = ? WHERE id = ?`, [now, now, lead.id]);
            leadIdsQueued.push(lead.id);
            processedDeltaByWorkspace.set(workspaceId, (processedDeltaByWorkspace.get(workspaceId) || 0) + 1);
        }
        catch (err) {
            log.error({ leadId: lead.id, err }, "Failed to queue analyzeLeadProfile job");
        }
    }
    for (const [workspaceId, delta] of processedDeltaByWorkspace) {
        if (!delta)
            continue;
        const dailyQ = coerceMlDailyQuota(workspaceDailyQuota.get(workspaceId) ?? 0);
        await upsertMlTrackerProcessed(db, workspaceId, today, delta, dailyQ, workspaceTrackerDoc.get(workspaceId) ?? null);
    }
    const quotaRemainingAfter = Math.max(0, quotaRemaining - leadIdsQueued.length);
    log.info({
        queued: leadIdsQueued.length,
        quota_remaining: quotaRemainingAfter,
    }, "process-ml-queue job completed");
    return {
        success: true,
        total_queued: leadIdsQueued.length,
        quota_used: leadsProcessedToday + leadIdsQueued.length,
        quota_remaining: quotaRemainingAfter,
        lead_ids_queued: leadIdsQueued,
    };
}
