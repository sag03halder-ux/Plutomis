import { query, queryOne, execute } from "@plutomis/db";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { isIgnoredLead } from "../lib/lead-ignore.js";
import { recordLeadStage } from "./funnel/stage-events.js";
export async function handleRelationWebhook(_db: any, payload: any, log: any) {
    if (payload.event !== "new_relation") {
        return { message: "Event ignored" };
    }
    const profileId = payload.user_provider_id;
    if (!profileId) {
        throw new Error("user_provider_id is required");
    }
    // The same LinkedIn person can be a lead in several workspaces (and under several accounts of one workspace). The event says
    // WHICH account received the new connection, so only that account's leads are accepted: the account gives the workspace, and
    // the lead must be assigned to that account. Without a known account nothing is written (it used to take any lead with this
    // profile_id, in any workspace).
    const accountRef = payload.account_id;
    const account: any = accountRef
        ? await queryOne("SELECT id, workspace_id FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1", [String(accountRef), String(accountRef)])
        : null;
    if (!account?.workspace_id) {
        log.warn({ hasAccount: Boolean(accountRef) }, "[RELATION_WEBHOOK] new_relation for an unknown or missing account, nothing written");
        return { message: "Unknown account" };
    }
    const leads = await query("SELECT * FROM leads WHERE workspace_id = ? AND assigned_account_id = ? AND profile_id = ? ORDER BY id ASC", [account.workspace_id, account.id, profileId]);
    if (leads.length === 0) {
        log.info({ accountId: account.id }, "No lead of this account for new_relation");
        return { message: "No lead found" };
    }
    let updated = 0;
    for (const lead of leads) {
        if (await markLeadAcceptedFromRelation(_db, lead, log))
            updated++;
    }
    return { message: updated > 0 ? "Relation webhook processed successfully" : "Lead is ignored", updated };
}
/** The per-lead part of a new_relation. Returns false when the lead was left alone (ignored). */
async function markLeadAcceptedFromRelation(_db: any, lead: any, log: any) {
    // The user said to leave this lead alone: an accepted invite must not put it back into the sequence.
    if (isIgnoredLead(lead)) {
        log.info({ leadId: lead.id }, "Lead is ignored, new_relation not applied");
        return false;
    }
    const now = new Date();
    // V1 parity: whenever the new_relation webhook fires (which means a
    // connection has been accepted on LinkedIn), ALWAYS set the four fields
    // together — status=accepted, accepted_date, connection_status=connected,
    // process_step=follow_up_message. Don't gate on the current status:
    // chat-webhook may have already flipped status to accepted, but if it
    // forgot to set connection_status (V1 always did both), the lead drops
    // out of cron-view-connected-profiles's filter. Idempotent — re-running
    // with the same values is safe.
    const alreadyAccepted = lead.status === LEAD_STATUS.ACCEPTED;
    await execute(`UPDATE leads SET status = ?, accepted_date = ?, connection_status = ?, process_step = ?, scheduled_for = ?, updated_at = ? WHERE id = ?`, [
        LEAD_STATUS.ACCEPTED,
        alreadyAccepted && lead.accepted_date ? lead.accepted_date : now,
        "connected",
        PROCESS_STEP.FOLLOW_UP_MESSAGE,
        now,
        now,
        lead.id,
    ]);
    log.info({ leadId: lead.id, alreadyAccepted }, "Lead marked accepted from new_relation");
    await recordLeadStage({ leadId: lead.id, stage: "accepted", occurredAt: alreadyAccepted && lead.accepted_date ? new Date(lead.accepted_date) : now, stepRef: "requested" }, log);
    // v1 parity: increment campaign `accepted` metric + accepted_count.
    // Resolve campaign defensively: incoming-invitation leads are imported
    // with campaign_id=null, so fall back to lead_sheet → active campaign.
    let campaignId = lead.campaign_id;
    if (!campaignId && lead.lead_sheet_id) {
        const matched = await queryOne("SELECT id FROM campaigns WHERE lead_sheet_id = ? AND status = 'active' LIMIT 1", [lead.lead_sheet_id]);
        campaignId = matched?.id ?? null;
    }
    if (campaignId) {
        try {
            // Only increment metric on the FIRST time we mark accepted (don't double-count
            // if a previous webhook or accept-invitation already did it).
            if (!alreadyAccepted) {
                await incrementCampaignMetric(_db, {
                    campaign_id: campaignId,
                    metric_name: "accepted",
                    increment_by: 1,
                }, log);
                // NOT a second `accepted_count + 1` here: incrementCampaignMetric already bumps
                // campaigns.accepted_count, so a direct update counted every acceptance twice.
                log.info({ campaignId }, "[RELATION_WEBHOOK] Incremented accepted metric for campaign");
            }
            else {
                log.info({ campaignId }, "[RELATION_WEBHOOK] Lead already accepted — skipped metric increment to avoid double-count");
            }
        }
        catch (metricError) {
            log.warn({ err: metricError.message, campaignId }, "[RELATION_WEBHOOK] Failed to increment accepted metric");
        }
    }
    else {
        log.info({ leadId: lead.id }, "[RELATION_WEBHOOK] No campaign resolved — skipped metric increment");
    }
    let resolvedCampaignId = lead.campaign_id;
    if (!resolvedCampaignId && lead.lead_sheet_id) {
        const matched = await queryOne("SELECT id FROM campaigns WHERE lead_sheet_id = ? AND status = 'active' LIMIT 1", [lead.lead_sheet_id]);
        resolvedCampaignId = matched?.id ?? null;
    }
    if (resolvedCampaignId) {
        log.info({ campaignId: resolvedCampaignId }, "Connection accepted for campaign lead");
    }
    return true;
}
