import { query } from "@plutomis/db";
import { PROCESS_STEP, requiresConnectionCheck, getLeadSheetType } from "@plutomis/shared-constants";
import { campaignLeadScope, warnIfStarved } from "../lib/campaign-lead-scope.js";
import { effectiveDaily, getDailyMetric, } from "../lib/daily-metrics.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { personalizeLeadMessage } from "../lib/queue-schema.js";
import { checkConnection } from "../services/check-connection.service.js";
import { ACTION_SEND_CONNECTION } from "./action-constants.js";
import { applyCronDelay } from "../lib/cron-delay.js";
import { leadContext, senderContext } from "../lib/sender-context.js";
import { isDeckLinkUnavailable } from "../lib/deck-link.js";
import { deckLinkResolver } from "../services/funding-raise/deck-link.service.js";
export const CRON_SEND_CONNECTIONS_JOB = "cron:send-connections";
export { ACTION_SEND_CONNECTION };
/** `send-connection-<lead>-<step>-<lead version>`: the same lead in the same state always gets the same id. */
export function connectionJobId(leadId: string, step: string, updatedAt: unknown): string {
    const t = updatedAt ? new Date(updatedAt as any).getTime() : 0;
    return `send-connection-${leadId}-${step}-${Number.isFinite(t) ? t : 0}`;
}
export async function runCronSendConnectionsJob(db, actionQueue, log) {
    const waiting = await getQueueWaitingCount(actionQueue);
    const maxBacklog = parseMaxWaitingBacklog("CRON_CONNECT_MAX_WAITING_BACKLOG", 5);
    if (waiting >= maxBacklog) {
        return { success: true, skipped_backlog: true, total_sent: 0 };
    }
    await applyCronDelay((msg) => log?.info(msg));
    const accounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    const results = {
        total_sent: 0,
        total_already_connected: 0,
        total_skipped: 0,
        accounts_processed: 0,
        details: [],
    };
    const now = new Date();
    for (const account of accounts) {
        const limit = effectiveDaily(account, "connection", log);
        const connectionsSentToday = getDailyMetric(account.daily_metrics, "connections_sent");
        if (connectionsSentToday >= limit) {
            results.total_skipped += 1;
            log.info({ account_id: account.id, account_name: account.account_name, connections_sent: connectionsSentToday, limit }, "[CRON_CONNECT] Daily connection limit reached for account");
            continue;
        }
        // v1 parity: get campaigns where linkedin_account_ids contains account OR linkedin_account_id = account
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?))`, ["active", account.id, JSON.stringify(account.id)]);
        if (!accountCampaigns.length)
            continue;
        const inHours = accountCampaigns.filter((campaign) => {
            if (isWithinWorkingHours(campaign))
                return true;
            log.info({ campaign_id: campaign.id, name: campaign.name }, "[CRON_CONNECT_DEBUG] outside working hours");
            return false;
        });
        // Only leads of this account's active, in-hours campaigns (never ignored ones) can take one of the 20 places: see lib/campaign-lead-scope.ts.
        // The filter used to run after the LIMIT, so 100 leads of a paused campaign held all 20 places and the active campaign sent nothing.
        const scope = campaignLeadScope(accountCampaigns, inHours);
        if (scope.empty)
            continue;
        // The account's ready leads across its in-hours campaigns, oldest first, one at a time: the first lead that can be sent is the one that goes
        // out. Only a lead HELD for {{deck_link}} (see below) hands over to the next one in the same tick, so a held note never starves the account's
        // other leads; every other outcome ends the account's turn.
        async function* readyLeads() {
            const ready = await query(`SELECT id, assigned_account_id, status, process_step, updated_at, scheduled_for, lead_sheet_id, campaign_id, profile_id, first_name, last_name, name, current_company, headline, occupation, location, time_at_current_company FROM leads WHERE assigned_account_id = ? AND status = ? AND process_step = ? AND ${scope.sql} ORDER BY updated_at ASC, id ASC LIMIT 20`, [account.id, "profile_viewed", PROCESS_STEP.CONNECTION_REQUEST, ...scope.params]);
            log.info({ account_id: account.id, ready_count: ready.length }, "[CRON_CONNECT_DEBUG] queried ready leads");
            let usable = 0;
            for (const lead of ready) {
                const campaign = scope.campaignOf(lead);
                if (!campaign) {
                    log.info({ lead_id: lead.id, lead_sheet_id: lead.lead_sheet_id, campaign_id: lead.campaign_id }, "[CRON_CONNECT_DEBUG] lead did NOT resolve");
                    continue;
                }
                usable += 1;
                yield { lead, campaign };
            }
            warnIfStarved(log, "CRON_CONNECT", account.id, ready.length, usable);
        }
        for await (const candidate of readyLeads()) {
            const nextLead: any = candidate.lead;
            const nextCampaign: any = candidate.campaign;
            const profileId = nextLead.profile_id;
            if (!profileId) {
                results.total_skipped += 1;
                break;
            }
            // v1 parity: only check connection for certain lead sheet types
            let needsConnectionCheck = false;
            if (nextLead.lead_sheet_id) {
                const [sheet] = await query(`SELECT type, source_type FROM lead_sheets WHERE id = ? LIMIT 1`, [nextLead.lead_sheet_id]);
                if (sheet) {
                    const sheetType = getLeadSheetType(sheet);
                    needsConnectionCheck = requiresConnectionCheck(sheetType);
                }
            }
            if (needsConnectionCheck) {
                const check = await checkConnection({
                    profile_id: profileId,
                    account_id: account.account_id,
                    lead_id: nextLead.id,
                });
                if (check.is_connected) {
                    results.total_already_connected += 1;
                    results.details.push({ lead_id: nextLead.id, action: "already_connected" });
                    break;
                }
            }
            // {{deck_link}} in a note for a workspace with no deck (or when the lead's link cannot be made): the request is HELD, nothing is enqueued, the
            // lead stays in the queue (its status is untouched) and the account's NEXT ready lead is tried in this same tick. A note is never sent with the
            // raw variable in it. When the workspace is at the link cap a shared workspace link is used instead (deck_link_shared), see deck.service.ts.
            const deckLink = deckLinkResolver(nextCampaign.workspace_id, nextLead.id, log);
            let message;
            try {
                message = await personalizeLeadMessage({
                    template: nextCampaign.message_template || "",
                    lead: leadContext(nextLead),
                    account: senderContext(account),
                    deckLink,
                    log,
                });
            }
            catch (err: any) {
                if (!isDeckLinkUnavailable(err))
                    throw err;
                log.warn({ lead_id: nextLead.id, campaign_id: nextCampaign.id, reason: err.reason }, "[CRON_CONNECT] Connection request held: the pitch deck link is not available");
                results.total_skipped += 1;
                (results.details as any[]).push({ lead_id: nextLead.id, action: "held_deck_link", reason: err.reason });
                continue;
            }
            if (deckLink.shared)
                (results.details as any[]).push({ lead_id: nextLead.id, action: "deck_link_shared" });
            // One job per lead, step and lead version: the id is built from what the cron saw (the lead's `updated_at` moves whenever the
            // lead changes or is sent to the back of the queue after a temporary failure), so two ticks that see the same lead make the
            // SAME id and BullMQ keeps only one. It used to be `Date.now()`, which made every tick's job unique and let a slow
            // queue send the same invite twice. The worker re-checks the lead, campaign and account before it sends (stale jobs are dropped).
            const jobId = connectionJobId(nextLead.id, PROCESS_STEP.CONNECTION_REQUEST, nextLead.updated_at);
            // a failed job with this id is kept by BullMQ for debugging and would block the add: clear it so a retry of the same lead state can queue
            const previous: any = await (actionQueue as any).getJob?.(jobId);
            if (previous && (await previous.isFailed?.()))
                await previous.remove();
            await actionQueue.add(ACTION_SEND_CONNECTION, {
                lead_id: nextLead.id,
                profile_id: profileId,
                account_id: account.account_id,
                campaign_id: nextCampaign.id,
                message,
            }, {
                jobId,
                removeOnComplete: true,
            });
            results.accounts_processed += 1;
            results.total_sent += 1;
            results.details.push({
                lead_id: nextLead.id,
                action: "enqueued_send_connection",
            });
            break;
        }
    }
    log.info(results, "cron:send-connections completed");
    return { success: true, ...results };
}
