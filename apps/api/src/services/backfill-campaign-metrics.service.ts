import { query, queryOne, execute } from "@plutomis/db";
import { CAMPAIGN_METRICS_RETENTION_DAYS } from "../lib/metrics-retention.js";
/** Paginated query helper — fetches ALL leads for a campaign in batches */
async function queryAllLeadsForCampaign(campaignId) {
    const BATCH = 5000;
    const allLeads = [];
    let offset = 0;
    while (true) {
        const batch = await query(`SELECT id, profile_viewed_date, sent_date, has_connection_note, response_date, status, follow_up_log, last_follow_up_date, inmail_sent_date FROM leads WHERE campaign_id = ? LIMIT ? OFFSET ?`, [campaignId, BATCH, offset]);
        allLeads.push(...batch);
        if (batch.length < BATCH)
            break;
        offset += BATCH;
    }
    return allLeads;
}
/** Extracts YYYY-MM-DD date string from a Date object, returning null if invalid */
function toDateString(date) {
    if (!date)
        return null;
    try {
        return date.toISOString().slice(0, 10);
    }
    catch {
        return null;
    }
}
export async function backfillCampaignMetrics(_db, campaignId) {
    console.log("[BACKFILL] Starting backfill process...");
    // Fetch campaigns
    let campaignsList;
    if (campaignId) {
        console.log(`[BACKFILL] Targeting single campaign: ${campaignId}`);
        const campaign = await queryOne(`SELECT id, workspace_id FROM campaigns WHERE id = ? LIMIT 1`, [campaignId]);
        campaignsList = campaign ? [campaign] : [];
    }
    else {
        console.log("[BACKFILL] Targeting all campaigns...");
        campaignsList = await query(`SELECT id, workspace_id FROM campaigns`);
    }
    console.log(`[BACKFILL] Found ${campaignsList.length} campaign(s) to process.`);
    let totalProcessed = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    for (const campaign of campaignsList) {
        console.log(`[BACKFILL] Processing campaign: ${campaign.id} (workspace: ${campaign.workspace_id})`);
        // Paginated fetch — avoids memory issues on large campaigns
        const campaignLeads = await queryAllLeadsForCampaign(campaign.id);
        console.log(`[BACKFILL] Found ${campaignLeads.length} leads for campaign ${campaign.id}`);
        const dailyMetrics = {};
        for (const lead of campaignLeads) {
            // ── Profile views ─────────────────────────────────────────────────
            const profileViewDate = toDateString(lead.profile_viewed_date);
            if (profileViewDate) {
                if (!dailyMetrics[profileViewDate]) {
                    dailyMetrics[profileViewDate] = {
                        viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                        messagesSent: 0, inmails: 0, repliesReceived: 0,
                    };
                }
                dailyMetrics[profileViewDate].viewsCount++;
            }
            const inmailDate = toDateString(lead.inmail_sent_date);
            if (inmailDate) {
                if (!dailyMetrics[inmailDate]) {
                    dailyMetrics[inmailDate] = {
                        viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                        messagesSent: 0, inmails: 0, repliesReceived: 0,
                    };
                }
                dailyMetrics[inmailDate].inmails++;
            }
            // ── Connection invites sent ───────────────────────────────────────
            const sentDate = toDateString(lead.sent_date);
            if (sentDate) {
                if (!dailyMetrics[sentDate]) {
                    dailyMetrics[sentDate] = {
                        viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                        messagesSent: 0, inmails: 0, repliesReceived: 0,
                    };
                }
                dailyMetrics[sentDate].connectionsSent++;
                // If connection had a note, count as message
                if (lead.has_connection_note) {
                    dailyMetrics[sentDate].messagesSent++;
                }
            }
            // ── Accepted connections ─────────────────────────────────────────
            if (lead.response_date && lead.status === "accepted") {
                const date = toDateString(lead.response_date);
                if (date) {
                    if (!dailyMetrics[date]) {
                        dailyMetrics[date] = {
                            viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                            messagesSent: 0, inmails: 0, repliesReceived: 0,
                        };
                    }
                    dailyMetrics[date].connectionsAccepted++;
                }
            }
            // ── Follow-up messages ──────────────────────────────────────────
            if (lead.follow_up_log || lead.last_follow_up_date) {
                try {
                    let followUpLog = lead.follow_up_log;
                    if (typeof followUpLog === "string") {
                        followUpLog = JSON.parse(followUpLog);
                    }
                    if (Array.isArray(followUpLog)) {
                        for (const followUp of followUpLog) {
                            if (followUp.date) {
                                const date = toDateString(new Date(followUp.date));
                                if (date) {
                                    if (!dailyMetrics[date]) {
                                        dailyMetrics[date] = {
                                            viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                                            messagesSent: 0, inmails: 0, repliesReceived: 0,
                                        };
                                    }
                                    dailyMetrics[date].messagesSent++;
                                }
                            }
                        }
                    }
                    else if (lead.last_follow_up_date) {
                        const date = toDateString(lead.last_follow_up_date);
                        if (date) {
                            if (!dailyMetrics[date]) {
                                dailyMetrics[date] = {
                                    viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                                    messagesSent: 0, inmails: 0, repliesReceived: 0,
                                };
                            }
                            dailyMetrics[date].messagesSent++;
                        }
                    }
                }
                catch (err) {
                    console.error(`[BACKFILL] Failed to parse follow_up_log for lead ${lead.id}:`, err);
                }
            }
            // ── Replies ─────────────────────────────────────────────────────
            if (lead.status === "replied" && lead.response_date) {
                const date = toDateString(lead.response_date);
                if (date) {
                    if (!dailyMetrics[date]) {
                        dailyMetrics[date] = {
                            viewsCount: 0, connectionsSent: 0, connectionsAccepted: 0,
                            messagesSent: 0, inmails: 0, repliesReceived: 0,
                        };
                    }
                    dailyMetrics[date].repliesReceived++;
                }
            }
        }
        // ── Upsert daily metrics — v1 shape: JSON array per campaign_metrics row ────
        // Load existing JSON array (if any), merge the freshly-built dailyMetrics
        // by date, sort newest-first, trim to 90 entries, then UPSERT.
        const existingCm = await queryOne(
            "SELECT id, daily_metrics FROM campaign_metrics WHERE campaign_id = ? LIMIT 1",
            [campaign.id],
        );
        const cmId = existingCm?.id ?? null;
        let array: any[] = [];
        if (existingCm?.daily_metrics) {
            try {
                const raw = String(existingCm.daily_metrics).trim() || "[]";
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) array = parsed;
            } catch (_) {
                array = [];
            }
        }
        // Merge by date — additive across calls
        const merged = new Map<string, any>();
        for (const entry of array) {
            if (entry?.date) merged.set(entry.date, { ...entry });
        }
        for (const [dateStr, m] of Object.entries(dailyMetrics)) {
            const k = dateStr.slice(0, 10);
            const prev = merged.get(k) || {
                date: k, profile_views: 0, invites_sent: 0, accepted: 0,
                messages_sent: 0, inmails: 0, replies: 0,
            };
            prev.profile_views += m.viewsCount;
            prev.invites_sent += m.connectionsSent;
            prev.accepted += m.connectionsAccepted;
            prev.messages_sent += m.messagesSent;
            prev.inmails += m.inmails;
            prev.replies += m.repliesReceived;
            merged.set(k, prev);
        }
        const mergedArray = Array.from(merged.values())
            .sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0))
            .slice(0, CAMPAIGN_METRICS_RETENTION_DAYS);
        const dailyMetricsJson = JSON.stringify(mergedArray);

        if (cmId) {
            await execute(
                "UPDATE campaign_metrics SET daily_metrics = ?, last_updated = ? WHERE id = ?",
                [dailyMetricsJson, new Date(), cmId],
            );
            totalUpdated++;
        } else {
            await execute(
                "INSERT INTO campaign_metrics (id, campaign_id, workspace_id, daily_metrics, last_updated, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                [require("crypto").randomUUID(), campaign.id, campaign.workspace_id, dailyMetricsJson, new Date(), new Date()],
            );
            totalCreated++;
        }
        await execute(`UPDATE campaigns SET profile_views_count = ?, sent_count = ?, accepted_count = ?, messages_sent_count = ?, inmails_sent_count = ?, replies_received_count = ?, updated_at = ? WHERE id = ?`, [
            Object.values(dailyMetrics).reduce((sum, metrics) => sum + metrics.viewsCount, 0),
            Object.values(dailyMetrics).reduce((sum, metrics) => sum + metrics.connectionsSent, 0),
            Object.values(dailyMetrics).reduce((sum, metrics) => sum + metrics.connectionsAccepted, 0),
            Object.values(dailyMetrics).reduce((sum, metrics) => sum + metrics.messagesSent, 0),
            Object.values(dailyMetrics).reduce((sum, metrics) => sum + metrics.inmails, 0),
            Object.values(dailyMetrics).reduce((sum, metrics) => sum + metrics.repliesReceived, 0),
            new Date(),
            campaign.id,
        ]);
        totalProcessed++;
    }
    console.log(`[BACKFILL] ✅ Backfill complete. Processed ${totalProcessed} campaign(s), created ${totalCreated} metric record(s), updated ${totalUpdated} record(s).`);
    return {
        success: true,
        campaignsProcessed: totalProcessed,
        metricsCreated: totalCreated,
        metricsUpdated: totalUpdated,
    };
}
