import { query, queryOne, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { acceptInvitation } from "../services/accept-invitation.service.js";
import { upstreamStatus } from "../lib/provider-errors.js";
export const CRON_ACCEPT_INVITATIONS_JOB = "cron:accept-invitations";
/** The connection service's answer when the invitation is no longer there (withdrawn by the sender, expired, or already handled on LinkedIn). */
export function invitationGone(err: any): boolean {
    const status = upstreamStatus(err);
    return status === 404 || status === 410;
}
export async function runCronAcceptInvitationsJob(db, actionQueue, log, options) {
    log?.info("Running cron:accept-invitations");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_ACCEPT_INVITATIONS] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_ACCEPT_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:accept-invitations — automation backlog at cap");
            return { success: true, skipped_backlog: true, processed: 0, dry_run: dryRun };
        }
    }
    const allCampaigns = await query(`SELECT * FROM campaigns WHERE status = ?`, ["active"]);
    if (allCampaigns.length === 0) {
        return { success: true, message: "No active campaigns", processed: 0, dry_run: dryRun };
    }
    const results = {
        total_accepted: 0,
        accounts_processed: 0,
        skipped_no_leads: 0,
        skipped_account_inactive: 0,
        skipped_no_lead_sheet: 0,
        skipped_outside_hours: 0,
        skipped_accept_disabled: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    const accountLeadMap = new Map();
    for (const campaign of allCampaigns) {
        // accept_incoming_requests is TINYINT(1) — mysql2 returns 0/1; treat truthy as enabled (v1 parity: only process when opt-in)
        const acceptIncoming = campaign.accept_incoming_requests;
        const acceptEnabled = acceptIncoming === 1 ||
            acceptIncoming === "1" ||
            acceptIncoming === "true";
        if (!acceptEnabled) {
            results.skipped_accept_disabled++;
            continue;
        }
        if (!isWithinWorkingHours(campaign)) {
            results.skipped_outside_hours++;
            continue;
        }
        if (!campaign.lead_sheet_id) {
            results.skipped_no_lead_sheet++;
            continue;
        }
        // Resolve account IDs — parity with cron-initialize-leads: prefer linkedin_account_ids JSON, fall back to single
        let accountIds = [];
        const rawIds = campaign.linkedin_account_ids;
        if (rawIds) {
            try {
                const parsed = typeof rawIds === "string" ? JSON.parse(rawIds) : rawIds;
                if (Array.isArray(parsed)) {
                    accountIds = parsed.filter((id) => typeof id === "string" && id.length > 0);
                }
            }
            catch {
                // malformed JSON — fall through to single-account fallback
            }
        }
        if (accountIds.length === 0 && campaign.linkedin_account_id) {
            accountIds = [campaign.linkedin_account_id];
        }
        if (accountIds.length === 0) {
            results.skipped_account_inactive++;
            continue;
        }
        // Pick the first active account for this campaign
        let activeAccount = null;
        for (const accountId of accountIds) {
            const account = await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [accountId]);
            if (account && account.status === "active") {
                activeAccount = account;
                break;
            }
        }
        if (!activeAccount) {
            results.skipped_account_inactive++;
            continue;
        }
        const invitationLeads = await query(`SELECT * FROM leads WHERE lead_sheet_id = ? AND process_step = ? ORDER BY updated_at ASC LIMIT 1`, [campaign.lead_sheet_id, "accept_invitation"]);
        if (invitationLeads.length === 0) {
            results.skipped_no_leads++;
            continue;
        }
        const lead = invitationLeads[0];
        // Dedup by account — one accept per account per cron tick (v1 parity)
        if (!accountLeadMap.has(activeAccount.id)) {
            accountLeadMap.set(activeAccount.id, { lead, campaign, account: activeAccount });
        }
    }
    log?.info({ unique_accounts: accountLeadMap.size }, "[CRON_ACCEPT_INV] Processing unique accounts");
    for (const [accountId, data] of accountLeadMap) {
        const { lead, campaign, account } = data;
        try {
            if (lead.status === "accepted" && lead.connection_status === "connected") {
                if (lead.process_step !== "follow_up_message") {
                    if (dryRun) {
                        results.details.push({ lead_id: lead.id, action: "would_update_step_to_follow_up_message" });
                    }
                    else {
                        await execute(`UPDATE leads SET process_step = ?, scheduled_for = ? WHERE id = ?`, ["follow_up_message", new Date(), lead.id]);
                    }
                    results.details.push({ lead_id: lead.id, action: "already_accepted_updated_step" });
                }
                else {
                    results.details.push({ lead_id: lead.id, action: "already_accepted_skipped" });
                }
                continue;
            }
            if (dryRun) {
                results.details.push({
                    lead_id: lead.id,
                    lead_name: lead.name,
                    campaign_name: campaign.name,
                    action: "would_accept_invitation",
                });
                results.total_accepted++;
                continue;
            }
            const acceptResult = await acceptInvitation(db, {
                lead_id: lead.id,
                action: "accept",
                campaign_id: campaign.id,
            }, log);
            if (acceptResult.success) {
                results.total_accepted++;
                results.details.push({
                    lead_id: lead.id,
                    lead_name: lead.name,
                    campaign_name: campaign.name,
                    action: "accepted",
                });
            }
            else {
                results.details.push({
                    lead_id: lead.id,
                    error: acceptResult.error,
                    action: "failed",
                });
            }
        }
        catch (error) {
            const err = error;
            log?.error({ account_id: accountId, error: err.message }, "[CRON_ACCEPT_INV] Failed");
            // One lead that cannot be accepted must not hold the queue: every tick takes the lead touched longest ago, so a failing one goes to the back.
            // An invitation that is gone is stopped with a note; any other error is tried again later.
            if (!dryRun) {
                try {
                    if (invitationGone(err)) {
                        await execute(`UPDATE leads SET status = 'failed', process_step = 'failed', error_message = ?, updated_at = ? WHERE id = ? AND process_step = 'accept_invitation'`, ["Invitation no longer available (withdrawn, expired or already handled on LinkedIn)", new Date(), lead.id]);
                    }
                    else {
                        await execute(`UPDATE leads SET updated_at = ? WHERE id = ? AND process_step = 'accept_invitation'`, [new Date(), lead.id]);
                    }
                }
                catch (writeErr) {
                    log?.warn({ lead_id: lead.id, error: (writeErr as any)?.message }, "[CRON_ACCEPT_INV] Could not move the failed lead back in the queue");
                }
            }
            log?.error(err.stack);
            results.errors++;
            results.details.push({
                account_id: accountId,
                error: err.message,
                action: "failed",
            });
        }
    }
    results.accounts_processed = accountLeadMap.size;
    return {
        success: true,
        ...results,
    };
}
