import { query, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { incrementCampaignMetric } from "../services/increment-campaign-metric.service.js";
import { recordLeadStage } from "../services/funnel/stage-events.js";
export const CRON_PROCESS_INCOMING_INVITATIONS_JOB = "cron:process-incoming-invitations";
export async function runCronProcessIncomingInvitationsJob(db, log) {
    log.info("Running cron:process-incoming-invitations");
    const allAccounts = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (status = ?)`, ["active"]);
    if (allAccounts.length === 0) {
        return { success: true, message: "No active accounts", processed: 0 };
    }
    const { apiKey, apiUrl } = getUnipileConfig();
    const results = {
        total_auto_accepted: 0,
        accounts_processed: 0,
        details: [],
    };
    for (const account of allAccounts) {
        const unipileAccountId = account.account_id;
        if (!unipileAccountId)
            continue;
        try {
            let cursor = null;
            let hasMore = true;
            const allInvitations = [];
            while (hasMore) {
                const url = new URL(`${apiUrl}/api/v1/users/invite/received`);
                url.searchParams.set("account_id", unipileAccountId);
                url.searchParams.set("limit", "100");
                if (cursor)
                    url.searchParams.set("cursor", cursor);
                const response = await fetch(url.toString(), {
                    method: "GET",
                    headers: { accept: "application/json", "X-API-KEY": apiKey },
                });
                if (!response.ok)
                    break;
                const data = await response.json();
                const items = Array.isArray(data.items) ? data.items : [];
                allInvitations.push(...items);
                cursor = data.cursor || null;
                hasMore = !!cursor && items.length > 0;
            }
            for (const invite of allInvitations) {
                const inviter = (invite.inviter || {});
                const profileId = String(inviter.inviter_id || inviter.inviter_public_id || invite.id || "");
                if (!profileId)
                    continue;
                const existingLeads = await query(`SELECT * FROM leads WHERE profile_id = ? AND status = ? LIMIT 1`, [profileId, "commented"]);
                if (existingLeads.length === 0)
                    continue;
                const lead = existingLeads[0];
                let leadSheet;
                if (lead.lead_sheet_id) {
                    const [sheet] = await query(`SELECT * FROM lead_sheets WHERE id = ? LIMIT 1`, [lead.lead_sheet_id]);
                    leadSheet = sheet;
                }
                if (leadSheet?.source_type === "scheduled_post_campaigns") {
                    continue;
                }
                const acceptResponse = await fetch(`${apiUrl}/api/v1/users/invite/received/${invite.id}`, {
                    method: "POST",
                    headers: {
                        accept: "application/json",
                        "content-type": "application/json",
                        "X-API-KEY": apiKey,
                    },
                    body: JSON.stringify({
                        provider: "LINKEDIN",
                        account_id: unipileAccountId,
                        shared_secret: invite.shared_secret || "",
                        action: "accept",
                    }),
                });
                if (!acceptResponse.ok) {
                    const errText = await acceptResponse.text();
                    log.warn({ profile_id: profileId, error: errText }, "[CRON_PROCESS_INCOMING] Failed to accept");
                    continue;
                }
                await execute(`UPDATE leads SET status = ?, connection_status = ?, process_step = ?, accepted_date = ?, scheduled_for = ? WHERE id = ?`, ["accepted", "connected", "follow_up_message", new Date(), new Date(), lead.id]);
                await recordLeadStage({ leadId: lead.id, stage: "accepted", stepRef: "incoming" }, log);
                // v1 parity: increment campaign accepted metric
                if (lead.campaign_id) {
                    await incrementCampaignMetric(db, { campaign_id: lead.campaign_id, metric_name: "accepted" }, log).catch((err) => log.warn({ err, campaign_id: lead.campaign_id }, "[CRON_PROCESS_INCOMING] Failed to increment accepted metric"));
                }
                results.total_auto_accepted++;
                results.details.push({
                    lead_id: lead.id,
                    lead_name: lead.name,
                    profile_id: profileId,
                    action: "auto_accepted",
                });
                log.info({ lead_id: lead.id, profile_id: profileId }, "[CRON_PROCESS_INCOMING] Auto-accepted invitation");
            }
            results.accounts_processed++;
        }
        catch (err) {
            const error = err;
            log.error({ account_id: account.id, error: error.message }, "[CRON_PROCESS_INCOMING] Failed");
        }
    }
    return { success: true, ...results };
}
