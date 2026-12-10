import { query } from "@plutomis/db";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { campaignLeadScope } from "../lib/campaign-lead-scope.js";
import { effectiveDaily, getDailyMetric, } from "../lib/daily-metrics.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { personalizeLeadMessage } from "../lib/queue-schema.js";
import { ACTION_SEND_FOLLOW_UP } from "./action-constants.js";
import { applyCronDelay } from "../lib/cron-delay.js";
import { isSopStep } from "../lib/sop-follow-up.js";
import { leadContext, senderContext } from "../lib/sender-context.js";
import { isDeckLinkUnavailable } from "../lib/deck-link.js";
import { deckLinkResolver } from "../services/funding-raise/deck-link.service.js";
import { expireStaleReviews, leadsWaitingForRetry, NOT_HELD_SQL } from "../services/follow-ups/review.service.js";
import { hasAttachments } from "../lib/message-attachments.js";
import { activeHolds, holdStep, HoldSummaries, precheckAttachments } from "../services/message-attachments.service.js";
export const CRON_HANDLE_ACCEPTED_JOB = "cron:handle-accepted";
export { ACTION_SEND_FOLLOW_UP };
function parseFollowUps(raw) {
    if (Array.isArray(raw))
        return raw;
    if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        }
        catch {
            return [];
        }
    }
    return [];
}
function parseSentIndexes(raw) {
    if (Array.isArray(raw))
        return raw.filter((n) => typeof n === "number");
    if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        }
        catch {
            return [];
        }
    }
    return [];
}
function evaluateLeadForFollowUp(lead, followUpMessages, now) {
    if (lead.status === LEAD_STATUS.REPLIED)
        return null;
    const sentIndexes = parseSentIndexes(lead.sentFollowUpIndexes);
    let nextIndex = -1;
    let nextFollowUp = null;
    for (let i = 0; i < followUpMessages.length; i++) {
        if (!sentIndexes.includes(i) && followUpMessages[i]?.enabled !== false) {
            nextIndex = i;
            nextFollowUp = followUpMessages[i] ?? null;
            break;
        }
    }
    if (nextIndex === -1 || !nextFollowUp)
        return null;
    const days = nextFollowUp.delay !== undefined ? nextFollowUp.delay : 5;
    const hours = nextFollowUp.delay_hours || 0;
    const delayMs = days * 24 * 60 * 60 * 1000 + hours * 60 * 60 * 1000;
    const baseDate = lead.lastFollowUpDate || lead.responseDate || lead.acceptedDate;
    if (!baseDate)
        return null;
    const baseTime = baseDate.getTime();
    const nowTime = now.getTime();
    if (nowTime - baseTime < delayMs)
        return null;
    return {
        nextIndex,
        nextFollowUp,
        baseTime,
        overdueMs: nowTime - (baseTime + delayMs),
    };
}
export async function runCronHandleAcceptedJob(db, actionQueue, log, options) {
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_HANDLE_ACCEPTED] DRY RUN MODE - no changes will be made");
    }
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_ACCEPTED_MAX_WAITING_BACKLOG", 5);
    if (waiting >= maxBacklog) {
        log?.warn({ waiting, maxBacklog }, "Skipping cron:handle-accepted — automation backlog at cap");
        return { success: true, skipped_backlog: true, total_followups_sent: 0, dry_run: dryRun };
    }
    await applyCronDelay((msg) => log?.info(msg));
    // AI follow-ups nobody reviewed within 3 days are skipped and marked (never sent)
    if (!dryRun)
        await expireStaleReviews();
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    const now = new Date();
    const results = {
        total_followups_sent: 0,
        total_skipped: 0,
        accounts_processed: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    // steps held for their attachments in this pass: one summary notice per campaign and reason, sent at the end when the count is complete
    const heldSummaries = new HoldSummaries();
    for (const account of accounts) {
        const msgLimit = effectiveDaily(account, "message", log);
        if (getDailyMetric(account.daily_metrics, "messages_sent") >= msgLimit) {
            results.total_skipped += 1;
            continue;
        }
        // v1 parity: get campaigns where linkedin_account_ids contains account OR linkedin_account_id = account
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?))`, ["active", account.id, JSON.stringify(account.id)]);
        if (!accountCampaigns.length)
            continue;
        const ready = [];
        for (const campaign of accountCampaigns) {
            if (!isWithinWorkingHours(campaign))
                continue;
            const followUpMessages = parseFollowUps(campaign.follow_up_messages);
            if (!followUpMessages.length)
                continue;
            // Only THIS campaign's leads (never ignored ones) take one of the 50 places: see lib/campaign-lead-scope.ts. The query used to be per
            // account with the campaign check after the LIMIT, so on 2026-11-12 1,622 accepted leads of old campaigns held all 50 places of one
            // account and its active campaign sent no follow-up.
            const scope = campaignLeadScope(accountCampaigns, [campaign]);
            const candidateSql = (held) => `SELECT * FROM leads WHERE assigned_account_id = ? AND status IN (?, ?) AND process_step = ? AND ${scope.sql} ${held ? NOT_HELD_SQL("leads") : ""} ORDER BY COALESCE(last_follow_up_date, accepted_date, created_at) ASC, id ASC LIMIT 50`;
            const candidateParams = [account.id, LEAD_STATUS.ACCEPTED, LEAD_STATUS.MESSAGED, PROCESS_STEP.FOLLOW_UP_MESSAGE, ...scope.params];
            let candidates;
            try {
                // a lead whose AI text waits for review (or was skipped) is not a candidate: it would be picked first every cycle and starve the others
                candidates = await query(candidateSql(true), [...candidateParams, "linkedin"]);
            }
            catch (err) {
                if (err?.code !== "ER_NO_SUCH_TABLE")
                    throw err;
                // migration 103 not applied: the original query
                candidates = await query(candidateSql(false), candidateParams);
            }
            const waiting = await leadsWaitingForRetry(campaign.id, "linkedin", candidates.map((l) => l.id));
            // steps held for their attachments are left alone for the cool-off, so they do not starve the other leads of the account
            const attachmentHolds = await activeHolds("linkedin", candidates.map((l: any) => l.id));
            for (const lead of candidates) {
                if (waiting.has(lead.id))
                    continue;
                // the query already holds only this campaign's leads; the check stays so a lead is never sent another campaign's follow-ups
                if (scope.campaignOf(lead) !== campaign)
                    continue;
                const evaluated = evaluateLeadForFollowUp({
                    status: lead.status,
                    sentFollowUpIndexes: lead.sent_follow_up_indexes,
                    lastFollowUpDate: lead.last_follow_up_date,
                    responseDate: lead.response_date,
                    acceptedDate: lead.accepted_date,
                }, followUpMessages, now);
                if (evaluated && hasAttachments(evaluated.nextFollowUp.file_attachments)) {
                    // A step with attachments is only offered when its files can be used NOW (rows and limits; no bytes are read here, the sender reads and
                    // checks them again). Otherwise it stays due, is held for a cool-off, and the campaign owner is told once.
                    if (attachmentHolds.has(`${(lead as any).id}:${evaluated.nextIndex}`))
                        continue;
                    const pre = await precheckAttachments((campaign as any).workspace_id, evaluated.nextFollowUp.file_attachments, "linkedin");
                    if (!pre.ok) {
                        if (!dryRun) {
                            await holdStep({ workspaceId: (campaign as any).workspace_id, channel: "linkedin", campaignId: (campaign as any).id, leadId: (lead as any).id, stepIndex: evaluated.nextIndex, code: pre.code, detail: pre.detail ?? null });
                            heldSummaries.add({ workspaceId: (campaign as any).workspace_id, campaignId: (campaign as any).id, userId: (campaign as any).user_id ?? null, channel: "linkedin", code: pre.code });
                        }
                        continue;
                    }
                }
                if (evaluated) {
                    ready.push({
                        lead,
                        campaign,
                        nextIndex: evaluated.nextIndex,
                        nextFollowUp: evaluated.nextFollowUp,
                        overdueMs: evaluated.overdueMs,
                    });
                }
            }
        }
        if (!ready.length)
            continue;
        ready.sort((a, b) => b.overdueMs - a.overdueMs);
        // lead and sender built from the real columns: handing over the raw row (and no account) made {{company}} and every {{Sender ...}} token empty.
        // A step that uses {{deck_link}} for a workspace with no deck (or when the lead's link cannot be made) is HELD: nothing is enqueued for that lead, its step
        // stays due (the next tick tries again, as it does for a SOP step that is waiting) and the next lead of this account is looked at instead.
        let pick: any = null;
        let message = "";
        let pickResolver: any = null;
        for (const candidate of ready as any[]) {
            // a dry run makes no link (it would write a row): a stand-in keeps the text readable
            const deckLink: any = dryRun ? async () => "http://localhost/deck/dry-run" : deckLinkResolver(candidate.campaign.workspace_id, candidate.lead.id, log);
            try {
                message = await personalizeLeadMessage({
                    template: candidate.nextFollowUp.message || "",
                    lead: leadContext(candidate.lead),
                    account: senderContext(account),
                    deckLink,
                    log,
                });
                pick = candidate;
                pickResolver = deckLink;
                break;
            }
            catch (err: any) {
                if (!isDeckLinkUnavailable(err))
                    throw err;
                log?.warn({ lead_id: candidate.lead.id, campaign_id: candidate.campaign.id, reason: err.reason }, "[CRON_HANDLE_ACCEPTED] Follow-up held: the pitch deck link is not available");
                (results.details as any[]).push({ lead_id: candidate.lead.id, campaign_id: candidate.campaign.id, followup_index: candidate.nextIndex + 1, action: "held_deck_link", reason: err.reason });
            }
        }
        if (!pick)
            continue;
        // the workspace is at its active link cap: this lead got the one shared workspace link (info logged by the resolver)
        if (pickResolver?.shared)
            (results.details as any[]).push({ lead_id: pick.lead.id, campaign_id: pick.campaign.id, followup_index: pick.nextIndex + 1, action: "deck_link_shared" });
        if (dryRun) {
            results.details.push({
                lead_id: pick.lead.id,
                campaign_id: pick.campaign.id,
                followup_index: pick.nextIndex + 1,
                action: "would_enqueue_send_follow_up",
            });
            results.total_followups_sent++;
            continue;
        }
        try {
            await actionQueue.add(ACTION_SEND_FOLLOW_UP, {
                lead_id: pick.lead.id,
                account_id: account.account_id,
                message,
                message_index: pick.nextIndex,
                campaign_id: pick.campaign.id,
                workspace_id: pick.campaign.workspace_id,
                // "Xupy follow-ups": the sender writes this lead's text at send time; `message` stays the step's own template (the fallback)
                ...(isSopStep(pick.nextFollowUp) ? { sop_mode: true } : {}),
            }, {
                jobId: `follow-up-${pick.lead.id}-${pick.nextIndex}-${Date.now()}`,
                removeOnComplete: true,
            });
            results.accounts_processed += 1;
            results.total_followups_sent += 1;
            results.details.push({
                lead_id: pick.lead.id,
                campaign_id: pick.campaign.id,
                followup_index: pick.nextIndex + 1,
                action: "enqueued_send_follow_up",
            });
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: pick.lead.id, error: err.message }, "[CRON_HANDLE_ACCEPTED] Failed to enqueue follow-up");
            log?.error(err.stack);
            results.errors++;
        }
    }
    if (!dryRun)
        await heldSummaries.flush(log);
    log?.info(results, "cron:handle-accepted completed");
    return { success: true, ...results };
}
