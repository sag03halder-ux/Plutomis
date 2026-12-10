import { query } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { campaignLeadScope, warnIfStarved } from "../lib/campaign-lead-scope.js";
import { effectiveDaily, getDailyMetric } from "../lib/daily-metrics.js";
import { ACTION_SEND_INMAIL } from "./action-constants.js";
import { buildInmailCandidateQuery } from "../lib/inmail-candidates.js";
export const CRON_SEND_INMAILS_JOB = "cron:send-inmails";
/**
 * Pure dispatcher — finds eligible (account × lead × campaign) combinations,
 * checks daily limits, and enqueues one `action:send-inmail` per match into
 * the dedicated `action-send-inmail` queue. The actual Unipile call happens
 * in the action-send-inmail worker.
 */
export async function runCronSendInMailsJob(db, actionQueue, log, options) {
    log?.info("Running cron:send-inmails (dispatcher mode)");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_INMAIL] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_INMAIL_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:send-inmails — automation backlog at cap");
            return { success: true, skipped_backlog: true, total_dispatched: 0, dry_run: dryRun };
        }
    }
    const activeAccounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (activeAccounts.length === 0) {
        return { success: true, message: "No active accounts", dispatched: 0, dry_run: dryRun };
    }
    const results = {
        total_dispatched: 0,
        total_skipped: 0,
        accounts_processed: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const account of activeAccounts) {
        const dailyLimit = effectiveDaily(account, "inmail", log);
        const inmailsSentToday = getDailyMetric(account.daily_metrics, "inmails_sent");
        if (inmailsSentToday >= dailyLimit) {
            log?.info({ account_id: account.id, account_name: account.account_name, inmails_sent: inmailsSentToday, daily_limit: dailyLimit }, `[CRON_INMAIL] Skipping account ${account.account_name} — Daily InMail limit reached`);
            results.total_skipped++;
            continue;
        }
        // GAP-2 FIX: pre-flight credit check. v1 ran `getInMailCredits` before
        // dispatch and skipped if remaining = 0. v2 would just keep firing — every
        // dispatch hit Unipile with 422 and burned daily worker capacity. We use the
        // last persisted balance (refreshed by GET /api/v1/linkedin/inmail-credits);
        // a fresh refresh is the user's responsibility (Accounts page → refresh).
        const lastBalance = typeof account.inmail_balance === "number"
            ? account.inmail_balance
            : (account.inmail_balance ? Number(account.inmail_balance) : null);
        if (lastBalance !== null && lastBalance <= 0) {
            log?.info({ account_id: account.id, account_name: account.account_name, inmail_balance: lastBalance }, `[CRON_INMAIL] Skipping account ${account.account_name} — InMail credits exhausted (balance=${lastBalance})`);
            results.total_skipped++;
            continue;
        }
        const accountCampaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND enable_inmail = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(linkedin_account_ids, ?))`, ["active", true, account.id, JSON.stringify(account.id)]);
        if (!accountCampaigns.length) {
            log?.info(`[CRON_INMAIL] No InMail-enabled campaigns for account ${account.account_name}`);
            continue;
        }
        // v1 parity: v1 cronSendInMails/index.js strictly enforces 1 lead per account per run
        // (line 246: "Strictly enforce 1 lead per account per run"). v2 had used
        // `ready.slice(0, capacity)` which could send up to N per run — v1 deviation.
        const inScope = accountCampaigns.filter((campaign) => {
            if (!isWithinWorkingHours(campaign)) {
                log?.info({ campaign_id: campaign.id }, "[CRON_INMAIL] Campaign outside working hours");
                return false;
            }
            if (!(campaign.inmail_body || campaign.message_template)) {
                log?.info({ campaign_id: campaign.id }, "[CRON_INMAIL] No InMail body configured");
                return false;
            }
            return true;
        });
        // Only leads of the account's in-hours InMail campaigns (never ignored ones) take one of the 20 places, oldest first across those
        // campaigns: see lib/campaign-lead-scope.ts. The query used to be per account with the campaign check after the LIMIT.
        const scope = campaignLeadScope(accountCampaigns, inScope);
        if (scope.empty) {
            log?.info(`[CRON_INMAIL] No ready leads for account ${account.account_name}`);
            continue;
        }
        let nextLead = null;
        let nextCampaign = null;
        const { sql: candidateSql, params: candidateParams } = buildInmailCandidateQuery(account.id, scope);
        const candidates = await query(candidateSql, candidateParams);
        for (const lead of candidates) {
            // v1 parity: v1 cron only considered leads with is_open_profile=true and no
            // prior inmail_sent_date. The v2 `isInmailType` check was dead code (the
            // `inmail_sent_date IS NULL` filter immediately after already excludes them).
            const campaign = scope.campaignOf(lead);
            if (!campaign || !lead.profile_id)
                continue;
            nextLead = lead;
            nextCampaign = campaign;
            break;
        }
        warnIfStarved(log, "CRON_INMAIL", account.id, candidates.length, nextLead ? 1 : 0);
        if (!nextLead || !nextCampaign) {
            log?.info(`[CRON_INMAIL] No ready leads for account ${account.account_name}`);
            continue;
        }
        // v1 parity: pick exactly 1 lead per account per run, ignoring remaining capacity.
        const toEnqueue = [{
            lead: nextLead,
            body: nextCampaign.inmail_body || nextCampaign.message_template || "",
            subject: nextCampaign.inmail_subject || "",
            campaignId: nextCampaign.id,
            workspaceId: nextCampaign.workspace_id ?? null,
        }];
        for (const item of toEnqueue) {
            if (dryRun) {
                results.total_dispatched++;
                results.details.push({
                    lead_id: item.lead.id,
                    lead_name: item.lead.name,
                    campaign_id: item.campaignId,
                    action: "would_dispatch_inmail",
                });
                continue;
            }
            if (!actionQueue) {
                log?.warn("[CRON_INMAIL] actionQueue missing, cannot dispatch");
                continue;
            }
            try {
                await actionQueue.add(ACTION_SEND_INMAIL, {
                    profile_id: item.lead.profile_id,
                    // BUG FIX: pass DB UUID (`account.id`), not the Unipile account ID
                    // (`account.account_id`). `send-inmail.service.ts` does
                    // `SELECT ... FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)` and the Unipile
                    // ID never matches a UUID row — the action silently failed with
                    // "LinkedIn account not found" on every dispatch. Unipile's own
                    // account ID is loaded inside the service via `accountRow.account_id`.
                    account_id: account.id,
                    message: item.body,
                    subject: item.subject || undefined,
                    lead_id: item.lead.id,
                    campaign_id: item.campaignId,
                }, { jobId: `inmail-${item.lead.id}-${Date.now()}`, removeOnComplete: true });
                results.total_dispatched++;
                results.details.push({
                    lead_id: item.lead.id,
                    lead_name: item.lead.name,
                    campaign_id: item.campaignId,
                    action: "dispatched_inmail",
                });
            }
            catch (error) {
                const err = error;
                log?.error({ lead_id: item.lead.id, error: err.message }, "[CRON_INMAIL] Failed to dispatch");
            }
        }
        results.accounts_processed++;
    }
    log?.info(results, "cron:send-inmails completed");
    return { success: true, ...results };
}
