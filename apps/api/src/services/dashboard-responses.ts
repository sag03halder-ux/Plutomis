import { query } from "@plutomis/db";
import { countWarmLeads, WARM_WINDOW_DAYS, warmLeadsSql } from "../lib/warm-leads.js";
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const GRID_HOURS = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
const HOUR_LABEL = {
    6: "6am",
    7: "7am",
    8: "8am",
    9: "9am",
    10: "10am",
    11: "11am",
    12: "12pm",
    13: "1pm",
    14: "2pm",
    15: "3pm",
    16: "4pm",
    17: "5pm",
    18: "6pm",
    19: "7pm",
    20: "8pm",
};
function formatChartDate(dateStr) {
    const d = new Date(`${dateStr}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
function resolveRange(timeRange = "7d") {
    const now = new Date();
    let start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    if (timeRange === "24h")
        start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    else if (timeRange === "30d")
        start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    else if (timeRange === "all")
        start = new Date("2020-01-01T00:00:00Z");
    return {
        start,
        end: now,
        startStr: start.toISOString().slice(0, 10),
        endStr: now.toISOString().slice(0, 10),
    };
}
function emptyBucket() {
    return { profileViews: 0, invitesSent: 0, accepted: 0, messagesSent: 0, inMails: 0, replies: 0 };
}
function addToBucket(bucket, row) {
    bucket.profileViews += row.profile_views ?? 0;
    bucket.invitesSent += row.invites_sent ?? 0;
    bucket.accepted += row.accepted ?? 0;
    bucket.messagesSent += row.messages_sent ?? 0;
    bucket.inMails += row.inmails ?? 0;
    bucket.replies += row.replies ?? 0;
}
function buildChartFromBuckets(buckets) {
    const dates = Array.from(buckets.keys()).sort();
    const mapSeries = (key) => dates.map((date) => ({
        // Ship ISO YYYY-MM-DD on the wire so clients can sort chronologically.
        // Display formatting is the client's responsibility.
        name: date,
        value: buckets.get(date)[key],
    }));
    return {
        profileViews: mapSeries("profileViews"),
        invitesSent: mapSeries("invitesSent"),
        accepted: mapSeries("accepted"),
        messagesSent: mapSeries("messagesSent"),
        inMails: mapSeries("inMails"),
        replies: mapSeries("replies"),
    };
}
/**
 * Which leads belong to a campaign. A campaign bound to a lead sheet owns the leads of that sheet
 * (leads imported through a sheet have campaign_id NULL, so filtering on campaign_id would find none);
 * otherwise the leads tagged with the campaign. Same rule the Audience tab uses.
 */
function campaignLeadScope(campaignId, campaign) {
    if (!campaignId)
        return { sql: "", params: [] };
    if (campaign?.lead_sheet_id)
        return { sql: " AND lead_sheet_id = ?", params: [campaign.lead_sheet_id] };
    return { sql: " AND campaign_id = ?", params: [campaignId] };
}
function countRowsByStatus(rows) {
    const counts = {};
    for (const row of rows)
        counts[row.status ?? "pending"] = (counts[row.status ?? "pending"] ?? 0) + 1;
    return counts;
}
async function aggregateAnalyticsFromLeads(_db, workspaceId, options) {
    const { start } = resolveRange(options.timeRange);
    let leadRows = [];
    let campaignRows = [];
    if (options.campaignId) {
        campaignRows = await query("SELECT * FROM campaigns WHERE workspace_id = ? AND id = ?", [workspaceId, options.campaignId]);
        const scope = campaignLeadScope(options.campaignId, campaignRows[0]);
        leadRows = await query(`SELECT * FROM leads WHERE workspace_id = ?${scope.sql}`, [workspaceId, ...scope.params]);
    }
    else {
        leadRows = await query("SELECT * FROM leads WHERE workspace_id = ?", [workspaceId]);
        campaignRows = await query("SELECT * FROM campaigns WHERE workspace_id = ?", [workspaceId]);
    }
    const buckets = new Map();
    const stats = { ...emptyBucket(), leadsGained: 0, totalInteractions: 0 };
    const addEvent = (dateValue, metric) => {
        if (!dateValue)
            return;
        const date = new Date(dateValue);
        if (Number.isNaN(date.getTime()) || date < start)
            return;
        const day = date.toISOString().slice(0, 10);
        if (!buckets.has(day))
            buckets.set(day, emptyBucket());
        const bucket = buckets.get(day);
        bucket[metric] += 1;
        stats[metric] += 1;
    };
    for (const lead of leadRows) {
        addEvent(lead.profile_viewed_date, "profileViews");
        addEvent(lead.sent_date, "invitesSent");
        if (lead.status === "accepted")
            addEvent(lead.response_date, "accepted");
        if (lead.has_connection_note)
            addEvent(lead.sent_date, "messagesSent");
        if (lead.follow_up_log) {
            try {
                const followUps = JSON.parse(lead.follow_up_log);
                if (Array.isArray(followUps)) {
                    for (const followUp of followUps)
                        addEvent(followUp.date, "messagesSent");
                }
            }
            catch {
                addEvent(lead.last_follow_up_date, "messagesSent");
            }
        }
        else {
            addEvent(lead.last_follow_up_date, "messagesSent");
        }
        addEvent(lead.inmail_sent_date, "inMails");
        if (lead.status === "replied")
            addEvent(lead.response_date, "replies");
    }
    stats.leadsGained = stats.accepted;
    stats.totalInteractions =
        stats.profileViews + stats.invitesSent + stats.messagesSent + stats.inMails + stats.replies;
    return {
        stats,
        chartData: buildChartFromBuckets(buckets),
        totalCampaignLeads: leadRows.length,
        leadStatusCounts: countRowsByStatus(leadRows),
        warmLeads: countWarmLeads(leadRows),
        activeCampaigns: campaignRows.filter((c) => c.status === "active").length,
    };
}
export async function buildLiveAnalytics(_db, workspaceId, options = {}) {
    const { start, end, startStr, endStr } = resolveRange(options.timeRange);
    let campaignRows = [];
    if (options.campaignId) {
        campaignRows = await query("SELECT id, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND id = ?", [workspaceId, options.campaignId]);
    }
    else {
        campaignRows = await query("SELECT id, lead_sheet_id FROM campaigns WHERE workspace_id = ?", [workspaceId]);
    }
    const campaignIds = campaignRows.map((c) => c.id);
    if (!campaignIds.length) {
        return aggregateAnalyticsFromLeads(_db, workspaceId, options);
    }
    const placeholders = campaignIds.map(() => "?").join(",");
    // v1-shape: one campaign_metrics row per campaign with a daily_metrics JSON array.
    const cmRows = await query(
        `SELECT id, campaign_id, daily_metrics FROM campaign_metrics WHERE campaign_id IN (${placeholders})`,
        campaignIds,
    );
    if (!cmRows.length) {
        return aggregateAnalyticsFromLeads(_db, workspaceId, options);
    }
    const buckets = new Map();
    const stats = { ...emptyBucket(), leadsGained: 0, totalInteractions: 0 };
    // Days come as "YYYY-MM-DD"; compare them as strings. (Comparing the string to the Date objects
    // `start` / `end` is always false, so the time range used to filter nothing.)
    let firstDay = null;
    for (const cmRow of cmRows) {
        let arr: any[] = [];
        try {
            const raw = String(cmRow.daily_metrics || "").trim() || "[]";
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) arr = parsed;
        } catch (_) { arr = []; }
        for (const entry of arr) {
            if (!entry?.date) continue;
            const dateStr = String(entry.date).slice(0, 10);
            if (dateStr < startStr || dateStr > endStr) continue;
            if (firstDay === null || dateStr < firstDay) firstDay = dateStr;
            if (!buckets.has(dateStr)) buckets.set(dateStr, emptyBucket());
            const bucket = buckets.get(dateStr);
            // Convert v1-style flat entry into the dashboard-aggregator row shape
            const asRow = {
                date: dateStr,
                profile_views: entry.profile_views || 0,
                invites_sent: entry.invites_sent || 0,
                accepted: entry.accepted || 0,
                messages_sent: entry.messages_sent || 0,
                inmails: entry.inmails || 0,
                replies: entry.replies || 0,
            };
            addToBucket(bucket, asRow);
            addToBucket(stats, asRow);
        }
    }
    // "All time" starts at the first day with data, not at 2020 (which drew years of empty days).
    const fillStartStr = options.timeRange === "all" ? firstDay ?? endStr : startStr;
    let cursor = new Date(`${fillStartStr}T12:00:00Z`);
    const rangeEnd = new Date(`${endStr}T12:00:00Z`);
    while (cursor <= rangeEnd) {
        const key = cursor.toISOString().slice(0, 10);
        if (!buckets.has(key))
            buckets.set(key, emptyBucket());
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    stats.leadsGained = stats.accepted;
    stats.totalInteractions =
        stats.profileViews + stats.invitesSent + stats.messagesSent + stats.inMails + stats.replies;
    let activeCampaigns = [];
    const scope = campaignLeadScope(options.campaignId, campaignRows[0]);
    const statusRows = await query(`SELECT status, COUNT(*) AS n FROM leads WHERE workspace_id = ?${scope.sql} GROUP BY status`, [workspaceId, ...scope.params]);
    const leadStatusCounts = {};
    let totalLeads = 0;
    for (const row of statusRows ?? []) {
        const n = Number(row.n) || 0;
        leadStatusCounts[row.status ?? "pending"] = (leadStatusCounts[row.status ?? "pending"] ?? 0) + n;
        totalLeads += n;
    }
    const warmQuery = warmLeadsSql(scope.sql);
    const [warmRow] = await query(warmQuery.sql, warmQuery.buildParams(workspaceId, scope.params));
    const warmTotal = Number(warmRow?.total) || 0;
    const warmCount = Number(warmRow?.warm) || 0;
    if (options.campaignId) {
        activeCampaigns = await query("SELECT status FROM campaigns WHERE workspace_id = ? AND id = ?", [workspaceId, options.campaignId]);
    }
    else {
        activeCampaigns = await query("SELECT status FROM campaigns WHERE workspace_id = ?", [workspaceId]);
    }
    return {
        stats,
        chartData: buildChartFromBuckets(buckets),
        totalCampaignLeads: totalLeads,
        leadStatusCounts,
        warmLeads: { warm: warmCount, cooled: Math.max(0, warmTotal - warmCount), windowDays: WARM_WINDOW_DAYS },
        activeCampaigns: activeCampaigns.filter((c) => c.status === "active").length,
    };
}
export function formatMLInsightsDashboard(raw) {
    return {
        topSegments: raw.top_segments.map((s) => ({
            name: s.segment,
            segment: s.segment,
            conversionRate: Math.round(s.conversion_rate * 100),
            count: s.sample_size,
        })),
        winningPatterns: raw.winning_patterns.map((p) => ({
            pattern: p.pattern,
            successRate: Math.round((p.success_rate ?? 0) * 100),
            usageCount: p.usage_count ?? 0,
        })),
        predictedSuccessRate: Math.round((raw.predicted_success_rate ?? 0) * 100),
        atRiskCampaignsCount: raw.at_risk_campaigns?.length ?? 0,
    };
}
export async function buildOptimalTimingDashboard(_db, workspaceId, campaignId) {
    let allLeads = [];
    if (campaignId) {
        allLeads = await query("SELECT * FROM leads WHERE workspace_id = ? AND campaign_id = ?", [workspaceId, campaignId]);
    }
    else {
        allLeads = await query("SELECT * FROM leads WHERE workspace_id = ?", [workspaceId]);
    }
    const slotMap = new Map();
    const tzCounts = new Map();
    const slotKey = (dayIndex, hour) => `${dayIndex}-${hour}`;
    for (const lead of allLeads) {
        const tz = inferTimezoneFromLocation(lead.location);
        tzCounts.set(tz, (tzCounts.get(tz) || 0) + 1);
        const sentAt = lead.sent_date || lead.last_action_at || lead.updated_at;
        if (sentAt) {
            const key = slotKey(new Date(sentAt).getUTCDay(), new Date(sentAt).getUTCHours());
            const slot = slotMap.get(key) || { sent: 0, replied: 0 };
            slot.sent += 1;
            slotMap.set(key, slot);
        }
        if (lead.status === "replied" && lead.response_date) {
            const key = slotKey(new Date(lead.response_date).getUTCDay(), new Date(lead.response_date).getUTCHours());
            const slot = slotMap.get(key) || { sent: 0, replied: 0 };
            slot.replied += 1;
            slot.sent += 1;
            slotMap.set(key, slot);
        }
    }
    const gridData = [];
    let totalSent = 0;
    let totalReplied = 0;
    for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
        for (const hour of GRID_HOURS) {
            const stats = slotMap.get(slotKey(dayIndex, hour)) || { sent: 0, replied: 0 };
            totalSent += stats.sent;
            totalReplied += stats.replied;
            const responseRate = stats.sent > 0 ? Math.round((stats.replied / stats.sent) * 100) : 0;
            gridData.push({
                day: DAY_SHORT[dayIndex],
                hour: HOUR_LABEL[hour] ?? `${hour}`,
                responseRate,
            });
        }
    }
    const ranked = gridData
        .filter((s) => s.responseRate > 0)
        .sort((a, b) => b.responseRate - a.responseRate);
    const optimalSlots = ranked.slice(0, 5).map((slot) => ({
        day: slot.day,
        hour: slot.hour,
        responseRate: slot.responseRate,
    }));
    const timezone = Array.from(tzCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "UTC";
    const averageResponseRate = totalSent > 0 ? Math.round((totalReplied / totalSent) * 100) : 0;
    return {
        gridData,
        optimalSlots,
        averageResponseRate,
        timezone,
        totalLeads: allLeads.length,
    };
}
function inferTimezoneFromLocation(location) {
    const l = (location || "").toLowerCase();
    if (!l)
        return "UTC";
    if (l.includes("new york") || l.includes("toronto") || l.includes("miami"))
        return "America/New_York";
    if (l.includes("chicago") || l.includes("dallas"))
        return "America/Chicago";
    if (l.includes("denver"))
        return "America/Denver";
    if (l.includes("los angeles") || l.includes("san francisco") || l.includes("seattle")) {
        return "America/Los_Angeles";
    }
    if (l.includes("london"))
        return "Europe/London";
    if (l.includes("berlin") || l.includes("paris"))
        return "Europe/Berlin";
    if (l.includes("singapore"))
        return "Asia/Singapore";
    if (l.includes("tokyo"))
        return "Asia/Tokyo";
    if (l.includes("india") || l.includes("mumbai") || l.includes("bangalore"))
        return "Asia/Kolkata";
    return "UTC";
}
export async function enrichChurnLeadsForDashboard(_db, alerts) {
    if (!alerts.length)
        return [];
    const leadIds = alerts.map((a) => a.lead_id);
    const placeholders = leadIds.map(() => "?").join(",");
    const leadRows = await query(`SELECT * FROM leads WHERE id IN (${placeholders})`, leadIds);
    const byId = new Map(leadRows.map((l) => [l.id, l]));
    return alerts.map((alert) => {
        const lead = byId.get(alert.lead_id);
        const name = lead?.full_name?.trim() ||
            [lead?.first_name, lead?.last_name].filter(Boolean).join(" ").trim() ||
            "Unknown Lead";
        return {
            id: alert.lead_id,
            name,
            company: lead?.company || lead?.currentCompany || "",
            avatar: lead?.profilePictureUrl || lead?.profilePicture || null,
            daysSinceContact: alert.days_since_contact,
            riskLevel: alert.risk_level,
            reason: alert.recommended_action?.replace(/_/g, " ") || "",
            campaignId: alert.campaign_id,
            churnScore: alert.churn_score,
        };
    });
}
export async function loadWinningPatterns(_db, workspaceId) {
    const rows = await query("SELECT pattern_name, success_rate, sample_size FROM sequence_patterns WHERE workspace_id = ? ORDER BY success_rate DESC LIMIT 10", [workspaceId]);
    return rows.map((p) => ({
        pattern: p.patternName,
        success_rate: p.successRate ?? 0,
        usage_count: p.sampleSize ?? 0,
    }));
}
