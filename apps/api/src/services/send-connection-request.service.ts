import { queryOne, execute } from "@plutomis/db";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { effectiveDaily, getDailyMetric } from "../lib/daily-metrics.js";
import { sendLinkedInInvite } from "../lib/unipile.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { ACTION_SEND_INMAIL } from "../queues/action-constants.js";

/**
 * v1 parity (sendConnectionRequest/index.js:80-104): when Unipile rejects the
 * invite because the target is not in the sender's network / closed profile,
 * v1 silently routed the lead to the InMail pipeline instead. v2 was throwing,
 * which left the lead stuck in `connection_request` forever.
 */
function isClosedProfileError(invite) {
    const body = invite?.body;
    const errType = body?.type || body?.error_type || "";
    const detail = body?.detail || body?.message || "";
    return (
        errType.includes("not_authorized") ||
        errType.includes("not_allowed") ||
        detail.includes("not in your network") ||
        detail.includes("closed profile") ||
        detail.includes("not open")
    );
}
import { ignoredLeadSkip, isIgnoredLead } from "../lib/lead-ignore.js";
import { recordLeadStage } from "./funnel/stage-events.js";
import { LinkedInServiceError, plainLinkedInMessage } from "../lib/provider-errors.js";
/**
 * A queued request is only a PLAN made some time ago by the cron. Before anything goes to LinkedIn the worker looks at the world
 * again: the lead must still be waiting for its connection request (not sent by an earlier duplicate, accepted, replied, ignored or
 * moved on), the campaign must still be active (not paused or deleted since) and the account must still be active and still the
 * lead's account. Anything else is a stale job: it is dropped with a log line and nothing is sent. Returns the reason, or null.
 */
export function staleConnectionJobReason(lead: any, campaign: any, accountRow: any, input: any): string | null {
    if (lead.status !== "profile_viewed" || lead.process_step !== PROCESS_STEP.CONNECTION_REQUEST)
        return "lead_not_waiting_for_connection_request";
    if (input.campaign_id || lead.campaign_id) {
        if (!campaign)
            return "campaign_not_found";
        if (campaign.status !== "active")
            return "campaign_not_active";
    }
    if (!accountRow)
        return "account_not_found";
    if (accountRow.status !== "active")
        return "account_not_active";
    if (lead.assigned_account_id && lead.assigned_account_id !== accountRow.id)
        return "lead_assigned_to_another_account";
    return null;
}
export async function sendConnectionRequest(_db: any, input: any, log: any, opts: { fromQueue?: boolean } = {}) {
    const { lead_id, profile_id, account_id, message } = input;
    const lead = await queryOne("SELECT * FROM leads WHERE id = ?", [lead_id]);
    if (!lead) {
        return { success: false, error: "Lead not found", lead_id };
    }
    if (isIgnoredLead(lead))
        return ignoredLeadSkip(lead_id);
    const campaign = await queryOne("SELECT id, name, status FROM campaigns WHERE id = ?", [input.campaign_id ?? lead.campaign_id]);
    // Resolve caller's account_id (DB UUID or Unipile ID) and look up the row once.
    const { unipileAccountId, row: accountRow } = await resolveUnipileAccountId(account_id);
    if (opts.fromQueue) {
        const stale = staleConnectionJobReason(lead, campaign, accountRow, input);
        if (stale) {
            log.info({ lead_id, campaign_id: input.campaign_id ?? lead.campaign_id ?? null, reason: stale }, "[SEND_CONNECTION] Stale queued job dropped, nothing sent");
            return { success: false, skipped: true, skip_reason: "stale_job", stale_reason: stale, lead_id };
        }
    }
    if (accountRow) {
        const parsedMetrics = accountRow.daily_metrics
            ? JSON.parse(accountRow.daily_metrics)
            : {};
        const limit = effectiveDaily(accountRow, "connection", log);
        if (getDailyMetric(parsedMetrics, "connections_sent") >= limit) {
            return {
                success: false,
                skipped: true,
                skip_reason: "daily_connection_limit",
                lead_id,
            };
        }
    }
    const invite = await sendLinkedInInvite({ profile_id, account_id: unipileAccountId, message });
    if (!invite.ok) {
        // GAP-1 FIX: Closed-profile fallback → enqueue an InMail instead of throwing.
        // v1 cronSendConnectionRequests handled this by routing to cronSendInMails.
        if (isClosedProfileError(invite)) {
            await execute(
                // No marker column: leads.last_error does not exist, and leads.error_message is
                // rendered as an error in the lead panel, which a routed lead is not.
                "UPDATE leads SET status = ?, process_step = ?, updated_at = ? WHERE id = ?",
                [
                    LEAD_STATUS.CONNECTION_SENT,
                    PROCESS_STEP.WAIT_ACCEPTANCE,
                    new Date(),
                    lead_id,
                ],
            );
            const campaignRow = await queryOne(
                "SELECT id, workspace_id, enable_inmail, inmail_subject, inmail_body, message_template FROM campaigns WHERE id = ? LIMIT 1",
                [lead?.campaign_id],
            );
            if (campaignRow?.enable_inmail && (campaignRow.inmail_body || campaignRow.message_template)) {
                // Hand off to the InMail pipeline. We need the action queue to do that;
                // if it's not available (cron context), we just mark the lead as inmail-eligible
                // and let cron-send-inmails pick it up on its next run.
                const actionQueue = globalThis.__actionSendInmailQueue;
                if (actionQueue) {
                    await actionQueue.add(
                        ACTION_SEND_INMAIL,
                        {
                            profile_id,
                            account_id: account_id,
                            message: campaignRow.inmail_body || campaignRow.message_template || "",
                            subject: campaignRow.inmail_subject || "",
                            lead_id,
                            campaign_id: campaignRow.id,
                        },
                        { jobId: `inmail-fallback-${lead_id}-${Date.now()}`, removeOnComplete: true },
                    );
                    log.info({ lead_id, campaign_id: campaignRow.id }, "Closed-profile fallback → enqueued InMail action");
                }
                else {
                    await execute(
                        "UPDATE leads SET inbox_type = ?, updated_at = ? WHERE id = ?",
                        ["inmail_queued", new Date(), lead_id],
                    );
                    log.info({ lead_id, campaign_id: campaignRow.id }, "Closed-profile fallback → marked for InMail cron pickup");
                }
            }
            return {
                success: false,
                skipped: true,
                skip_reason: "closed_profile_routed_to_inmail",
                lead_id,
            };
        }

        const body = invite.body;
        const errType = body?.type;
        if (invite.status === 422 && errType === "errors/already_connected") {
            // accepted_date matters: the follow-up timing is measured from it, and without one the follow-up cron
            // skipped these leads forever (already-connected contacts never got a follow-up).
            await execute("UPDATE leads SET status = ?, process_step = ?, connection_status = ?, accepted_date = COALESCE(accepted_date, ?), updated_at = ? WHERE id = ?", [LEAD_STATUS.ACCEPTED, PROCESS_STEP.FOLLOW_UP_MESSAGE, "connected", new Date(), new Date(), lead_id]);
            if (!lead.accepted_date) await recordLeadStage({ leadId: lead_id, stage: "accepted", stepRef: "discovered" }, log);
            return {
                success: false,
                skipped: true,
                skip_reason: "already_connected",
                lead_id,
            };
        }
        if (invite.status === 422 && errType === "errors/already_invited_recently") {
            await execute("UPDATE leads SET status = ?, process_step = ?, updated_at = ? WHERE id = ?", [LEAD_STATUS.CONNECTION_SENT, PROCESS_STEP.WAIT_ACCEPTANCE, new Date(), lead_id]);
            return {
                success: false,
                skipped: true,
                skip_reason: "already_invited",
                lead_id,
            };
        }
        if (invite.status === 400 && errType === "errors/missing_parameters") {
            await execute("UPDATE leads SET status = ?, updated_at = ? WHERE id = ?", [LEAD_STATUS.BOUNCED, new Date(), lead_id]);
            return {
                success: false,
                skipped: true,
                skip_reason: "email_required",
                lead_id,
            };
        }
        // Errors that will never succeed for THIS lead (person not found, recently withdrawn, invalid recipient):
        // mark the lead failed with the reason. They used to throw like a network blip, so the lead stayed at
        // "profile_viewed", the cron picked it first again every 5 minutes (3 attempts each, ~36 invite attempts an
        // hour against LinkedIn) and every other lead on the account starved behind it.
        const permanentTypes = ["errors/invalid_recipient", "errors/resource_not_found", "errors/cannot_resend_yet", "errors/invalid_profile"];
        if (invite.status === 404 || permanentTypes.includes(String(errType))) {
            const reason = String(body?.detail || body?.title || errType || plainLinkedInMessage(invite.status)).slice(0, 250);
            await execute("UPDATE leads SET status = ?, error_message = ?, updated_at = ? WHERE id = ?", [LEAD_STATUS.FAILED ?? "failed", reason, new Date(), lead_id]);
            return {
                success: false,
                skipped: true,
                skip_reason: "invite_not_possible",
                error: reason,
                lead_id,
            };
        }
        // Possibly temporary (rate limit, 5xx, account problem): send the lead to the back of the queue so one bad
        // lead cannot hold up the rest, then let the job fail and retry as before.
        await execute("UPDATE leads SET updated_at = ? WHERE id = ?", [new Date(), lead_id]);
        throw new LinkedInServiceError(invite.status, JSON.stringify(body));
    }
    const now = new Date();
    // FIXED: Extract invitation_id from response (matching v1 behavior)
    const inviteData = invite.data;
    const invitationId = inviteData?.invitation_id || inviteData?.id || null;
    // FIXED: Flip has_connection_note to true when a note was sent (matching v1 behavior).
    // v1 sendConnectionRequest/index.js set has_connection_note: Boolean(message && message.trim().length > 0).
    // Without this, leads.has_connection_note stays false forever, breaking chat-webhook (skips auto-reply),
    // dashboard-responses (omits the note-sent metric), and backfill-campaign-metrics (undercounts).
    const hasConnectionNote = Boolean(message && String(message).trim().length > 0);
    // FIXED: Update lead with invitation_id + has_connection_note (matching v1 behavior)
    await execute(
        // sent_date was never written, so every "computed from the leads" analytics fallback and rebuild saw no sends.
        "UPDATE leads SET status = ?, process_step = ?, updated_at = ?, invitation_id = ?, has_connection_note = ?, sent_date = ? WHERE id = ?",
        [LEAD_STATUS.CONNECTION_SENT, PROCESS_STEP.WAIT_ACCEPTANCE, now, invitationId, hasConnectionNote ? 1 : 0, now, lead_id],
    );
    await recordLeadStage({ leadId: lead_id, stage: "request_sent", occurredAt: now, stepRef: hasConnectionNote ? "note" : "none" }, log);
    if (accountRow) {
        // Single-source tick — matches v1's per-event metric pattern.
        // Helper writes linkedin_accounts.daily_metrics + campaign_metrics.daily_metrics[i].invites_sent
        // + campaigns.sent_count in one atomic call (per ACCOUNT_METRIC routing).
        await incrementCampaignMetric(_db, {
            campaign_id: lead?.campaign_id ?? campaign?.id ?? undefined,
            metric_name: "invites_sent",  // routes to connections_sent via ACCOUNT_METRIC
            account_id: accountRow.id,
        }, log);
    }
    // [removed legacy duplicate incrementCampaignMetric call — it was double-bumping
    //  campaign_metrics.invites_sent because the unified call above already writes there]
    log.info({ lead_id, campaign_id: campaign?.id, invitation_id: invitationId }, "Connection request sent");
    return { success: true, lead_id, result: invite.data };
}
