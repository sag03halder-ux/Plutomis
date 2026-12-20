import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
export async function withdrawConnectionRequest(_db, input, log) {
    const { invitation_id, account_id, lead_id, appwrite_account_id } = input;
    let linkedinAccountDocId = appwrite_account_id || null;
    // `lead` is read again below for the campaign metric, so it lives at function scope.
    // The owning account is leads.assigned_account_id — leads has no linkedin_account_id column.
    let lead = null;
    if (lead_id) {
        lead = await queryOne("SELECT id, assigned_account_id, campaign_id FROM leads WHERE id = ?", [lead_id]);
        if (!linkedinAccountDocId && lead?.assigned_account_id) {
            linkedinAccountDocId = lead.assigned_account_id;
        }
    }
    const todayUTC = new Date().toISOString().split("T")[0];
    if (linkedinAccountDocId) {
        const linkedInAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [linkedinAccountDocId]);
        if (linkedInAccount) {
            let dailyMetrics = {};
            try {
                const dmRaw = linkedInAccount.daily_metrics;
                dailyMetrics = typeof dmRaw === "string"
                    ? JSON.parse(dmRaw)
                    : dmRaw || {};
            }
            catch {
                dailyMetrics = {};
            }
            const todayMetric = dailyMetrics[todayUTC] || {};
            const withdrawnToday = todayMetric.connections_withdrawn || 0;
            const DAILY_WITHDRAW_LIMIT = 100;
            if (withdrawnToday >= DAILY_WITHDRAW_LIMIT) {
                log.info({ withdrawnToday, limit: DAILY_WITHDRAW_LIMIT }, "[WITHDRAW] Daily limit reached");
                return {
                    success: false,
                    skipped: true,
                    skip_reason: "daily_withdraw_limit",
                    limit: DAILY_WITHDRAW_LIMIT,
                    current: withdrawnToday,
                };
            }
        }
    }
    const { apiKey, apiUrl } = getUnipileConfig();
    const { unipileAccountId } = await resolveUnipileAccountId(account_id);
    const response = await fetch(`${apiUrl}/api/v1/users/invite/sent/${invitation_id}?account_id=${unipileAccountId}`, {
        method: "DELETE",
        headers: { accept: "application/json", "X-API-KEY": apiKey },
    });
    if (!response.ok) {
        const errorText = await response.text();
        throw new LinkedInServiceError(response.status, errorText);
    }
    const result = await response.json();
    if (lead_id) {
        await execute("UPDATE leads SET status = ? WHERE id = ?", ["withdrawn", lead_id]);
    }
    if (linkedinAccountDocId) {
        try {
            // Single-source tick via the unified helper. Account-side atomic JSON
            // counter (linkedin_accounts.daily_metrics.connections_withdrawn). The
            // campaign_id is optional — withdraw doesn't always know it.
            await incrementCampaignMetric(_db, {
                // The lead's own campaign is authoritative: cron:withdraw-stale picks stale
                // leads per account, not per campaign, so input.campaign_id can belong to a
                // different campaign on the same account.
                campaign_id: lead?.campaign_id ?? input.campaign_id ?? undefined,
                metric_name: "connections_withdrawn",
                account_id: linkedinAccountDocId,
            }, log);
        }
        catch (metricErr) {
            log.warn({ error: metricErr.message }, "[WITHDRAW] Failed to update metrics");
        }
    }
    return { success: true, message: "Connection request withdrawn", result };
}
