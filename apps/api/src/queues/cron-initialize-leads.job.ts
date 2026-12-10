import { query, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { effectiveDaily, getDailyMetric } from "../lib/daily-metrics.js";
import { parseJsonStringArray } from "../lib/db-parsers.js";
import { incrementCampaignMetric } from "../services/increment-campaign-metric.service.js";
import { getInitialStatus, getInitialProcessStep, supportsMultiAccount, } from "@plutomis/shared-constants";
export const CRON_INITIALIZE_LEADS_JOB = "cron:initialize-leads";
// v1 parity — old-dates rotation handled by cron:cleanup-metrics (cronCleanupMetricsJob).
const ACCOUNT_DAILY_METRICS_RETENTION_DAYS = 90;
/**
 * Leads of an incoming invitations sheet are people who invited the account: accepting them sends no connection request, views no profile through
 * the profile-view cron and is paced by cron:accept-invitations itself (one per account every 15 minutes, working hours only). So they are set up
 * without the account's daily connection budget (`leads_initialized`) and do not use it up: on 2026-11-16 an outreach campaign had used all 14 of
 * the day and 104 invitations waited for days. Owner's decision, 2026-11-16. At most this many are set up per run.
 */
export const INCOMING_INVITATIONS_INIT_BATCH = 50;
export function usesConnectionBudget(sheetType: string): boolean {
    return String(sheetType || "").toLowerCase() !== "incoming_invitations";
}
export async function runCronInitializeLeadsJob(db, actionQueue, log, options) {
    log?.info("Running cron:initialize-leads");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_INIT] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_INIT_MAX_WAITING_BACKLOG", 10);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:initialize-leads — automation backlog at cap");
            return {
                success: true,
                skipped_backlog: true,
                total_initialized: 0,
                dry_run: dryRun,
            };
        }
    }
    const activeCampaigns = await query(`SELECT * FROM campaigns WHERE status = ?`, ["active"]);
    if (!activeCampaigns.length) {
        return { success: true, message: "No active campaigns", total_initialized: 0, dry_run: dryRun };
    }
    const results = {
        total_initialized: 0,
        campaigns_processed: 0,
        accounts_skipped: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const campaign of activeCampaigns) {
        if (!isWithinWorkingHours(campaign)) {
            log?.info({ campaign_id: campaign.id, campaign_name: campaign.name }, "[CRON_INIT] Campaign outside working hours, skipping");
            continue;
        }
        if (!campaign.lead_sheet_id) {
            log?.info({ campaign_id: campaign.id }, "[CRON_INIT] Campaign has no lead_sheet_id, skipping");
            continue;
        }
        // Parse linkedin_account_ids from campaign (JSON array)
        // The column comes back from MariaDB as a JSON-encoded string, so it has to be parsed.
        let accountIds = parseJsonStringArray(campaign.linkedin_account_ids)
            .filter((id) => typeof id === "string" && id.length > 0);
        // Fallback: use single linkedin_account_id
        if (accountIds.length === 0 && campaign.linkedin_account_id) {
            accountIds = [campaign.linkedin_account_id];
        }
        if (accountIds.length === 0) {
            log?.info({ campaign_id: campaign.id }, "[CRON_INIT] Campaign has no linkedin_account_ids, skipping");
            continue;
        }
        // Get lead sheet for type info
        const [leadSheet] = await query(`SELECT type, source_type, linkedin_account_id, linkedin_account_ids FROM lead_sheets WHERE id = ? LIMIT 1`, [campaign.lead_sheet_id]);
        if (!leadSheet) {
            log?.warn({ lead_sheet_id: campaign.lead_sheet_id }, "[CRON_INIT] Lead sheet not found");
            continue;
        }
        const sheetType = leadSheet.type || leadSheet.source_type || "LINKEDIN_SEARCH";
        const initialStatus = getInitialStatus(sheetType);
        const initialProcessStep = getInitialProcessStep(sheetType);
        const canUseMultiAccount = supportsMultiAccount(sheetType);
        const budgeted = usesConnectionBudget(sheetType);
        // a Daily ICP lead that is already a connection of the account (a champion who changed jobs) starts at the follow-up: no profile
        // view and no connection request to someone you are already connected to (2026-11-19). "Connected" means connected to the sheet's
        // own account, whose connections list found them (daily-leads.service reads that account): only a lead given to that account starts
        // at the follow-up. Given to another account of the campaign (round robin, or a campaign without the sheet's account), it starts like
        // any other lead, and its connection_status is cleared so the re-view job does not take it for an accepted lead.
        const sheetRow: any = leadSheet;
        const sheetAccountId: string | null = sheetRow.linkedin_account_id || parseJsonStringArray(sheetRow.linkedin_account_ids)[0] || null;
        const connectedDaily = (lead: any) => sheetType === "icp_daily" && lead.connection_status === "connected";
        const startOf = (lead: any, accountId: string) => connectedDaily(lead) && sheetAccountId && accountId === sheetAccountId
            ? { status: "accepted", step: "follow_up_message", acceptedDate: new Date() as Date | null, clearConnection: 0 }
            : { status: initialStatus, step: initialProcessStep, acceptedDate: null as Date | null, clearConnection: connectedDaily(lead) ? 1 : 0 };
        log?.info({ campaign_id: campaign.id, sheet_type: sheetType, multi_account: canUseMultiAccount }, "[CRON_INIT] Processing campaign");
        // Get active accounts and their daily limits
        const activeAccounts = [];
        const todayUTC = new Date().toISOString().split("T")[0];
        const accountMetricIncrements = {};
        for (const accountId of accountIds) {
            const [account] = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [accountId]);
            if (!account) {
                log?.info({ account_id: accountId }, "[CRON_INIT] Account not found");
                results.accounts_skipped++;
                continue;
            }
            if (account.status !== "active") {
                log?.info({ account_id: accountId, status: account.status }, "[CRON_INIT] Account not active, skipping");
                results.accounts_skipped++;
                continue;
            }
            const dailyLimit = effectiveDaily(account, "connection", log);
            const dailyMetrics = account.daily_metrics;
            const initializedToday = getDailyMetric(dailyMetrics ?? undefined, "leads_initialized");
            // invitations are not connection requests: their own batch, never the connection budget (see usesConnectionBudget)
            const remaining = budgeted ? Math.max(0, dailyLimit - initializedToday) : INCOMING_INVITATIONS_INIT_BATCH;
            activeAccounts.push({
                id: accountId,
                account_name: account.account_name || accountId,
                daily_limit: dailyLimit,
                remaining,
            });
            accountMetricIncrements[accountId] = 0;
            log?.info({ account_id: accountId, account_name: account.account_name, initialized_today: initializedToday, daily_limit: dailyLimit, uses_connection_budget: budgeted }, "[CRON_INIT] Account capacity");
        }
        if (activeAccounts.length === 0) {
            log?.info({ campaign_id: campaign.id }, "[CRON_INIT] No active accounts for campaign");
            continue;
        }
        // Calculate leads per account
        let leadsPerAccount;
        if (canUseMultiAccount && activeAccounts.length > 1) {
            const totalCapacity = activeAccounts.reduce((sum, a) => sum + a.remaining, 0);
            leadsPerAccount = Math.floor(totalCapacity / activeAccounts.length);
        }
        else {
            leadsPerAccount = activeAccounts[0].remaining || 10;
        }
        const totalCapacity = leadsPerAccount * activeAccounts.length + 10;
        const pendingLeads = await query(`SELECT * FROM leads WHERE lead_sheet_id = ? AND status = ? LIMIT ?`, [campaign.lead_sheet_id, "pending", totalCapacity]);
        if (pendingLeads.length === 0) {
            log?.info({ campaign_id: campaign.id }, "[CRON_INIT] No pending leads for campaign");
            continue;
        }
        results.campaigns_processed++;
        if (!canUseMultiAccount || activeAccounts.length === 1) {
            // Single-account assignment
            const account = activeAccounts[0];
            const limit = Math.min(account.remaining, pendingLeads.length);
            for (let i = 0; i < limit; i++) {
                const lead = pendingLeads[i];
                if (dryRun) {
                    results.details.push({
                        campaign: campaign.name,
                        account: account.account_name,
                        lead_id: lead.id,
                        action: "would_initialize",
                    });
                    results.total_initialized++;
                    continue;
                }
                try {
                    const now = new Date();
                    // still pending at the moment of the write: a lead ignored (or picked by another tick) since the SELECT is left as it is
                    const start = startOf(lead, account.id);
                    const res: any = await execute(`UPDATE leads SET assigned_account_id = ?, assigned_at = ?, status = ?, process_step = ?, scheduled_for = ?, campaign_id = ?, updated_at = ?, accepted_date = COALESCE(accepted_date, ?), connection_status = IF(? = 1, NULL, connection_status) WHERE id = ? AND status = ?`, [account.id, now, start.status, start.step, now, campaign.id, now, start.acceptedDate, start.clearConnection, lead.id, "pending"]);
                    if (res && res.affectedRows === 0) {
                        log?.info({ lead_id: lead.id }, "[CRON_INIT] Lead is no longer pending (ignored or taken meanwhile), not initialized");
                        continue;
                    }
                    results.total_initialized++;
                    accountMetricIncrements[account.id] = (accountMetricIncrements[account.id] || 0) + 1;
                    results.details.push({
                        campaign: campaign.name,
                        account: account.account_name,
                        lead_id: lead.id,
                        action: "initialized",
                    });
                }
                catch (error) {
                    log?.error({ lead_id: lead.id, error: error.message }, "[CRON_INIT] Failed to initialize lead");
                }
            }
        }
        else {
            // Multi-account round-robin
            const assignedCounts = {};
            for (const a of activeAccounts) {
                assignedCounts[a.id] = 0;
            }
            let accountIndex = 0;
            for (const lead of pendingLeads) {
                // Find next account with remaining capacity
                let attempts = 0;
                let accountId = activeAccounts[accountIndex].id;
                let accountLimit = activeAccounts[accountIndex].remaining;
                // a connected Daily ICP lead goes to the account it is connected to (the sheet's), while that one has room
                const own = connectedDaily(lead) && sheetAccountId ? activeAccounts.find((a) => a.id === sheetAccountId) : undefined;
                if (own && (assignedCounts as Record<string, number>)[own.id] < own.remaining) {
                    accountId = own.id;
                    accountLimit = own.remaining;
                }
                while (attempts < activeAccounts.length && assignedCounts[accountId] >= accountLimit) {
                    accountIndex = (accountIndex + 1) % activeAccounts.length;
                    accountId = activeAccounts[accountIndex].id;
                    accountLimit = activeAccounts[accountIndex].remaining;
                    attempts++;
                }
                if (assignedCounts[accountId] >= accountLimit) {
                    // All accounts reached their daily limit
                    break;
                }
                if (dryRun) {
                    results.details.push({
                        campaign: campaign.name,
                        account_id: accountId,
                        lead_id: lead.id,
                        action: "would_initialize",
                    });
                    results.total_initialized++;
                    assignedCounts[accountId]++;
                    continue;
                }
                try {
                    const now = new Date();
                    // still pending at the moment of the write: a lead ignored (or picked by another tick) since the SELECT is left as it is
                    const start = startOf(lead, accountId);
                    const res: any = await execute(`UPDATE leads SET assigned_account_id = ?, assigned_at = ?, status = ?, process_step = ?, scheduled_for = ?, campaign_id = ?, updated_at = ?, accepted_date = COALESCE(accepted_date, ?), connection_status = IF(? = 1, NULL, connection_status) WHERE id = ? AND status = ?`, [accountId, now, start.status, start.step, now, campaign.id, now, start.acceptedDate, start.clearConnection, lead.id, "pending"]);
                    if (res && res.affectedRows === 0) {
                        log?.info({ lead_id: lead.id }, "[CRON_INIT] Lead is no longer pending (ignored or taken meanwhile), not initialized");
                        continue;
                    }
                    results.total_initialized++;
                    assignedCounts[accountId]++;
                    accountMetricIncrements[accountId] = (accountMetricIncrements[accountId] || 0) + 1;
                }
                catch (error) {
                    log?.error({ lead_id: lead.id, error: error.message }, "[CRON_INIT] Failed to initialize lead");
                }
                accountIndex = (accountIndex + 1) % activeAccounts.length;
            }
            for (const a of activeAccounts) {
                results.details.push({
                    campaign: campaign.name,
                    account: a.account_name,
                    account_id: a.id,
                    leads_assigned: assignedCounts[a.id] || 0,
                    type: "multi_account",
                });
            }
        }
        // Persist leads_initialized metrics — atomic, runs N times in parallel without
        // losing increments. The trim-old-dates rotation is deferred to a separate
        // housekeeping job (out of scope here).
        // invitations set up outside the budget are not counted in it either
        if (!dryRun && budgeted) {
            for (const [accountId, incrementBy] of Object.entries(accountMetricIncrements)) {
                if (!incrementBy || incrementBy <= 0)
                    continue;
                try {
                    // Single-source tick — campaign_metrics.daily_metrics[i].leads_initialized +
                    // account JSON counter. campaign_id is not always available here
                    // (multi-account sheets), so pass the resolved one.
                    await incrementCampaignMetric(
                        undefined,
                        {
                            campaign_id: campaign.id,
                            metric_name: "leads_initialized",
                            account_id: accountId,
                            increment_by: incrementBy,
                        },
                        log,
                    );
                    log?.info({ account_id: accountId, increment: incrementBy }, "[CRON_INIT] Updated leads_initialized metric");
                }
                catch (error) {
                    log?.error({ account_id: accountId, error: error.message }, "[CRON_INIT] Failed to persist leads_initialized metric");
                }
            }
        }
    }
    log?.info(results, "cron:initialize-leads completed");
    return { success: true, ...results };
}
