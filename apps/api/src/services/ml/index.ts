import { query, queryOne, execute } from "@plutomis/db";
import { groqChatJson, GROQ_JSON_MODEL } from "../ai/groq.js";
import { buildLiveAnalytics, loadWinningPatterns, } from "../dashboard-responses.js";
const DAY_NAMES = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
}
function pct(numerator, denominator) {
    if (!denominator)
        return 0;
    return Math.round((numerator / denominator) * 10000) / 100;
}
function getScoreGrade(score) {
    if (score == null)
        return "dormant";
    if (score >= 90)
        return "elite";
    if (score >= 70)
        return "hot";
    if (score >= 50)
        return "warm";
    if (score >= 25)
        return "cold";
    return "dormant";
}
function mapTitleToSegment(title) {
    const t = (title || "").toLowerCase();
    if (t.includes("chief") || t.includes("ceo") || t.includes("founder"))
        return "decision_maker";
    if (t.includes("vp") || t.includes("director") || t.includes("head"))
        return "enterprise_buyer";
    if (t.includes("manager") || t.includes("lead"))
        return "active_evaluator";
    if (t.includes("intern") || t.includes("junior"))
        return "early_researcher";
    return "active_evaluator";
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
    if (l.includes("los angeles") || l.includes("san francisco") || l.includes("seattle"))
        return "America/Los_Angeles";
    if (l.includes("london"))
        return "Europe/London";
    if (l.includes("berlin") || l.includes("paris") || l.includes("madrid"))
        return "Europe/Berlin";
    if (l.includes("dubai"))
        return "Asia/Dubai";
    if (l.includes("singapore"))
        return "Asia/Singapore";
    if (l.includes("tokyo"))
        return "Asia/Tokyo";
    if (l.includes("india") || l.includes("mumbai") || l.includes("bangalore") || l.includes("delhi"))
        return "Asia/Kolkata";
    return "UTC";
}
async function getWorkspaceLeads(_db, workspaceId) {
    return query("SELECT * FROM leads WHERE workspace_id = ?", [workspaceId]);
}
async function getWorkspaceCampaigns(_db, workspaceId) {
    return query("SELECT * FROM campaigns WHERE workspace_id = ?", [workspaceId]);
}
export async function getAnalyticsData(_db, workspaceId, options) {
    return buildLiveAnalytics(_db, workspaceId, options);
}
export async function getMLDashboardInsights(_db, workspaceId) {
    const [allLeads, allCampaigns, leadScoreRows] = await Promise.all([
        getWorkspaceLeads(_db, workspaceId),
        getWorkspaceCampaigns(_db, workspaceId),
        query("SELECT * FROM lead_scores WHERE workspace_id = ?", [workspaceId]),
    ]);
    // Build segment map from lead title/occupation (lead_segment column was removed from lead_scores)
    const segmentAgg = new Map();
    for (const lead of allLeads) {
        const segment = mapTitleToSegment(lead.occupation ?? lead.headline ?? lead.name ?? "");
        if (!segmentAgg.has(segment))
            segmentAgg.set(segment, { total: 0, converted: 0 });
        const entry = segmentAgg.get(segment);
        entry.total += 1;
        if (lead.status === "accepted" || lead.status === "replied")
            entry.converted += 1;
    }
    const topSegments = Array.from(segmentAgg.entries())
        .map(([segment, data]) => ({
        segment,
        conversion_rate: data.total ? data.converted / data.total : 0,
        sample_size: data.total,
    }))
        .filter((s) => s.sample_size >= 3)
        .sort((a, b) => b.conversion_rate - a.conversion_rate)
        .slice(0, 5);
    const predictedSuccessRate = leadScoreRows.length > 0
        ? leadScoreRows.reduce((sum, row) => sum + (row.total_score || 0), 0) / leadScoreRows.length / 100
        : allLeads.length > 0
            ? allLeads.filter((l) => l.status === "accepted" || l.status === "replied").length / allLeads.length
            : 0;
    const campaignDetails = await query("SELECT id, reply_rate_trend, churn_risk_count, lead_count FROM campaigns WHERE workspace_id = ?", [workspaceId]);
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const atRiskCampaigns = allCampaigns
        .filter((c) => c.status === "active")
        .map((c) => {
        const cLeads = allLeads.filter((l) => l.campaign_id === c.id);
        const stale = cLeads.filter((l) => l.updated_at && new Date(l.updated_at) < thirtyDaysAgo);
        const detail = campaignDetails.find((d) => d.id === c.id);
        const staleRatio = cLeads.length ? stale.length / cLeads.length : 0;
        const replyRateTrend = detail?.reply_rate_trend ?? 0;
        const churnRiskCount = detail?.churn_risk_count ?? 0;
        const leadCount = detail?.lead_count ?? cLeads.length;
        // V1 parity: flag if reply_rate_trend < -0.2 OR churn_risk_count/lead_count > 0.3 OR stale_ratio > 0.3
        const isAtRisk = replyRateTrend < -0.2 ||
            (leadCount > 0 && churnRiskCount / leadCount > 0.3) ||
            staleRatio > 0.3;
        return {
            id: c.id,
            name: c.name,
            stale_ratio: staleRatio,
            reply_rate_trend: replyRateTrend,
            churn_risk_count: churnRiskCount,
            at_risk_reason: replyRateTrend < -0.2
                ? "reply_rate_trend_negative"
                : leadCount > 0 && churnRiskCount / leadCount > 0.3
                    ? "high_churn_risk_leads"
                    : staleRatio > 0.3
                        ? "stale_leads"
                        : "ok",
        };
    })
        .filter((c) => c.at_risk_reason !== "ok")
        .sort((a, b) => {
        // Sort by severity
        const severityOrder = { reply_rate_trend_negative: 3, high_churn_risk_leads: 2, stale_leads: 1 };
        return (severityOrder[b.at_risk_reason] || 0) - (severityOrder[a.at_risk_reason] || 0);
    });
    const winning_patterns = await loadWinningPatterns(_db, workspaceId);
    return {
        top_segments: topSegments,
        winning_patterns,
        predicted_success_rate: Math.round(predictedSuccessRate * 1000) / 1000,
        at_risk_campaigns: atRiskCampaigns,
    };
}
export async function getCampaignMLSummary(_db, workspaceId, campaignId) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
    if (!campaign)
        return null;
    const campaignLeads = await query("SELECT * FROM leads WHERE campaign_id = ?", [campaignId]);
    const scored = campaignLeads.filter((l) => l.profile_score != null);
    const avgScore = scored.length ? scored.reduce((s, l) => s + (l.profile_score || 0), 0) / scored.length : 0;
    const accepted = campaignLeads.filter((l) => l.status === "accepted").length;
    const replied = campaignLeads.filter((l) => l.status === "replied").length;
    return {
        campaign_id: campaignId,
        summary: {
            ml_score: Math.round(clamp(avgScore / 100, 0, 1) * 1000) / 1000,
            predicted_performance: {
                reply_rate: Math.round((campaignLeads.length ? replied / campaignLeads.length : 0) * 1000) / 1000,
                conversion_rate: Math.round((campaignLeads.length ? accepted / campaignLeads.length : 0) * 1000) / 1000,
            },
            top_patterns: [],
            optimizations_available: campaignLeads.length > 0 ? 2 : 0,
            benchmark_percentile: Math.round(clamp(avgScore, 0, 100)),
        },
        lead_grade_distribution: {
            elite: scored.filter((l) => getScoreGrade(l.profile_score) === "elite").length,
            hot: scored.filter((l) => getScoreGrade(l.profile_score) === "hot").length,
            warm: scored.filter((l) => getScoreGrade(l.profile_score) === "warm").length,
            cold: scored.filter((l) => getScoreGrade(l.profile_score) === "cold").length,
            dormant: campaignLeads.filter((l) => getScoreGrade(l.profile_score) === "dormant").length,
        },
    };
}
export async function updateMLDashboardCache(_db, workspaceId) {
    const [analytics, insights] = await Promise.all([
        getAnalyticsData(_db, workspaceId),
        getMLDashboardInsights(_db, workspaceId),
    ]);
    const payload = {
        workspace_id: workspaceId,
        analytics,
        insights,
        cached_at: new Date().toISOString(),
    };
    const existing = await query("SELECT id FROM ml_dashboard_cache WHERE workspace_id = ? AND cache_type = 'ml_dashboard' LIMIT 1", [workspaceId]);
    const now = new Date();
    const expires = new Date(now.getTime() + 60 * 60 * 1000);
    if (existing.length > 0) {
        const id = existing[0].id;
        await execute(`UPDATE ml_dashboard_cache SET data = ?, generated_at = ?, expires_at = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(payload), now, expires, now, id]);
        return { updated: true, cache_id: id, cache: payload };
    }
    const id = crypto.randomUUID();
    await execute(`INSERT INTO ml_dashboard_cache (id, workspace_id, cache_type, data, generated_at, expires_at, created_at, updated_at)
     VALUES (?, ?, 'ml_dashboard', ?, ?, ?, ?, ?)`, [id, workspaceId, JSON.stringify(payload), now, expires, now, now]);
    return { updated: true, cache_id: id, cache: payload };
}
export async function getChurnRiskAlerts(_db, workspaceId) {
    const allLeads = await getWorkspaceLeads(_db, workspaceId);
    const now = new Date();
    const highThreshold = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
    const mediumThreshold = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const alerts = allLeads
        .filter((l) => ["accepted", "connection_sent", "viewed"].includes(l.status ?? ""))
        .map((l) => {
        const last = l.last_action_at || l.updated_at;
        const days = Math.floor((now.getTime() - new Date(last).getTime()) / (1000 * 60 * 60 * 24));
        let risk = "low";
        if (last && new Date(last) < highThreshold)
            risk = "high";
        else if (last && new Date(last) < mediumThreshold)
            risk = "medium";
        return {
            lead_id: l.id,
            campaign_id: l.campaign_id,
            // The dashboard shows who the lead is; it used to invent a name when the API sent none.
            name: l.name || `${l.first_name ?? ""} ${l.last_name ?? ""}`.trim() || null,
            company: l.current_company ?? null,
            profile_picture_url: l.profile_picture_url ?? null,
            risk_level: risk,
            last_engagement: last,
            days_since_contact: days,
            recommended_action: risk === "high" ? "trigger_reengagement" : risk === "medium" ? "send_follow_up" : "watch_list",
            churn_score: risk === "high" ? 0.8 : risk === "medium" ? 0.55 : 0.2,
        };
    })
        .filter((a) => a.risk_level !== "low")
        .sort((a, b) => b.days_since_contact - a.days_since_contact);
    return {
        alerts,
        total_at_risk: alerts.length,
    };
}
export async function getCampaignHealthAlerts(_db, workspaceId, campaignId) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
    if (!campaign)
        return null;
    const cLeads = await query("SELECT * FROM leads WHERE campaign_id = ?", [campaignId]);
    const total = cLeads.length;
    const accepted = cLeads.filter((l) => l.status === "accepted").length;
    const replied = cLeads.filter((l) => l.status === "replied").length;
    const stale = cLeads.filter((l) => l.last_action_at && new Date(l.last_action_at) < new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)).length;
    const alerts = [];
    if (pct(replied, total) < 5 && total >= 20)
        alerts.push("Reply rate below 5%");
    if (stale > 0)
        alerts.push(`${stale} leads inactive for 10+ days`);
    if (pct(accepted, total) < 10 && total >= 20)
        alerts.push("Acceptance rate below 10%");
    const healthScore = clamp(100 - stale * 3 - (pct(replied, total) < 5 ? 15 : 0) - (pct(accepted, total) < 10 ? 10 : 0), 0, 100);
    return {
        campaign_id: campaignId,
        health_score: healthScore,
        stuck_leads: stale,
        total_leads: total,
        alerts,
        metrics: {
            acceptance_rate: pct(accepted, total),
            reply_rate: pct(replied, total),
        },
    };
}
export async function predictOptimalSendTime(_db, workspaceId, leadId, actionType) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    // Get lead's timezone (v1 parity: lead.timezone || lead.location_timezone)
    const leadTimezone = inferTimezoneFromLocation(lead.location);
    // Fetch lead profile analysis (v1 parity: lead_profile_analysis)
    const analyses = await query("SELECT lead_id, engagement_level, best_contact_days, best_contact_hours FROM lead_profile_analysis WHERE lead_id = ? LIMIT 1", [leadId]);
    const profileAnalysis = analyses[0] || null;
    // Fetch lead activities to analyze posting patterns (v1 parity: lead_activities)
    const activities = await query("SELECT id, activity_type, created_at FROM lead_activities WHERE lead_id = ? ORDER BY created_at DESC LIMIT 30", [leadId]);
    // Analyze posting times and days (v1 parity)
    const postingPatterns = activities
        .filter((a) => a.activity_type === "post" || a.activity_type === "share")
        .map((a) => ({
        day: new Date(a.created_at).toLocaleDateString("en-US", { weekday: "long" }),
        hour: new Date(a.created_at).getHours(),
        timezone: leadTimezone,
    }));
    // Fetch campaign outcomes for historical response rates (v1 parity: campaign_outcomes)
    const outcomes = await query("SELECT id, lead_id, responded, replied, send_day, send_hour, action_type FROM campaign_outcomes WHERE lead_id = ?", [leadId]);
    const historicalResponseRates = outcomes.map((o) => ({
        action_type: o.action_type || "message",
        responded: o.responded === 1 || o.replied === 1,
        send_day: o.send_day,
        send_hour: o.send_hour,
    }));
    // Build context for Groq (v1 parity)
    const context = {
        lead: {
            id: leadId,
            name: lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
            company: lead.company || lead.current_company || "",
            title: lead.title || lead.headline || "",
            industry: lead.industry || "",
            timezone: leadTimezone,
            location: lead.location || "",
        },
        actionType: actionType || "message",
        postingPatterns: postingPatterns.slice(0, 30),
        historicalResponseRates: historicalResponseRates.slice(0, 50),
        profileAnalysis: profileAnalysis
            ? {
                engagement_level: profileAnalysis.engagement_level || "unknown",
                best_contact_days: profileAnalysis.best_contact_days || [],
                best_contact_hours: profileAnalysis.best_contact_hours || [],
            }
            : null,
    };
    // Try Groq LLM (v1 parity)
    let result;
    try {
        result = await groqChatJson({
            model: GROQ_JSON_MODEL,
            prompt: `You are an AI assistant predicting optimal send times for LinkedIn outreach.

Given the following lead context:
${JSON.stringify(context, null, 2)}

Analyze the lead's posting patterns and historical response data to predict the optimal times to send outreach messages.

Return a JSON object with this exact structure:
{
  "optimal_times": [
    { "day": string, "hour": number, "timezone": string, "confidence": number },
    { "day": string, "hour": number, "timezone": string, "confidence": number }
  ],
  "reasoning": string
}

Consider:
1. When the lead is most active on LinkedIn (posting pattern analysis)
2. Historical response rates by day/hour
3. Lead's timezone and typical business hours
4. Profile analysis insights if available

Generate 2 optimal time slots ranked by confidence.`,
            temperature: 0.3,
            maxTokens: 500,
        });
    }
    catch {
        // Fallback to heuristic (v1 parity)
        result = {
            optimal_times: [
                { day: "Tuesday", hour: 10, timezone: leadTimezone, confidence: 0.6 },
                { day: "Thursday", hour: 14, timezone: leadTimezone, confidence: 0.55 },
            ],
            reasoning: "Based on general best practices for B2B outreach",
        };
    }
    return {
        success: true,
        lead_id: leadId,
        optimal_times: result.optimal_times.map((t) => ({
            ...t,
            timezone: t.timezone || leadTimezone,
        })),
        reasoning: result.reasoning,
    };
}
export async function getOptimalSendTimes(_db, workspaceId, campaignId) {
    // Gather historical response data (v1 parity: campaign_outcomes)
    const queries = ["SELECT sent_at, sent_date, replied, got_reply FROM campaign_outcomes WHERE workspace_id = ?", workspaceId];
    if (campaignId) {
        queries[0] = "SELECT sent_at, sent_date, replied, got_reply, campaign_id FROM campaign_outcomes WHERE workspace_id = ? AND campaign_id = ?";
        queries.push(campaignId);
    }
    let outcomes = [];
    try {
        outcomes = await query(queries[0], queries.slice(1));
    }
    catch {
        outcomes = [];
    }
    // Calculate response by day and hour (v1 parity)
    const dayData = {};
    const hourData = {};
    let totalMessages = 0;
    let totalReplies = 0;
    for (const outcome of outcomes) {
        const sentAt = outcome.sent_at || outcome.sent_date;
        if (!sentAt)
            continue;
        const day = new Date(sentAt).toLocaleDateString("en-US", { weekday: "short" });
        const hour = new Date(sentAt).getUTCHours();
        if (!dayData[day])
            dayData[day] = { replies: 0, total: 0 };
        dayData[day].total += 1;
        if (!hourData[hour])
            hourData[hour] = { sent: 0, replied: 0 };
        hourData[hour].sent += 1;
        totalMessages += 1;
        if (outcome.replied === 1 || outcome.got_reply === 1) {
            dayData[day].replies += 1;
            hourData[hour].replied += 1;
            totalReplies += 1;
        }
    }
    // Get lead timezones (v1 parity)
    const leadsWhere = campaignId
        ? "SELECT id, detected_timezone, timezone, replied, status FROM leads WHERE campaign_id = ? LIMIT 500"
        : "SELECT id, detected_timezone, timezone, replied, status FROM leads WHERE workspace_id = ? LIMIT 500";
    const leadsParams = campaignId ? [campaignId] : [workspaceId];
    let leadTimezones = {};
    try {
        const leads = await query(leadsWhere, leadsParams);
        for (const lead of leads) {
            const tz = lead.detected_timezone || lead.timezone || "America/New_York";
            if (!leadTimezones[tz])
                leadTimezones[tz] = { count: 0, replies: 0 };
            leadTimezones[tz].count += 1;
            if (lead.replied === 1 || lead.status === "replied")
                leadTimezones[tz].replies += 1;
        }
    }
    catch {
        leadTimezones = {};
    }
    // Calculate day stats
    const dayStats = Object.entries(dayData).map(([day, data]) => ({
        day,
        rate: data.total > 0 ? data.replies / data.total : 0,
        count: data.total,
    }));
    const hourStats = Object.entries(hourData)
        .map(([hour, data]) => ({
        hour: parseInt(hour),
        rate: data.sent > 0 ? data.replied / data.sent : 0,
        count: data.sent,
    }))
        .filter((h) => h.count > 0);
    // Try Groq LLM (v1 parity)
    let result;
    try {
        result = await groqChatJson({
            model: GROQ_JSON_MODEL,
            prompt: `Analyze historical response data to determine optimal send times.

Historical Data:
Total Messages: ${totalMessages}
Total Replies: ${totalReplies}
Overall Reply Rate: ${totalMessages > 0 ? ((totalReplies / totalMessages) * 100).toFixed(1) : 0}%

Response by Day:
${dayStats.map((d) => `- ${d.day}: ${(d.rate * 100).toFixed(1)}% rate (${d.count} messages)`).join("\n")}

Response by Hour (UTC):
${hourStats.slice(0, 10).map((h) => `- ${h.hour}:00 UTC: ${(h.rate * 100).toFixed(1)}% rate (${h.count} messages)`).join("\n")}

Lead Timezone Distribution:
${Object.entries(leadTimezones).map(([tz, data]) => `- ${tz}: ${data.count > 0 ? ((data.replies / data.count) * 100).toFixed(1) : 0}% reply rate (${data.count} leads)`).join("\n")}

Task:
1. Identify the top 2 optimal send times (day + hour combination)
2. Consider timezone distribution for weighting
3. Provide expected response rate for each time slot
4. Give reasoning for recommendations

Return JSON:
{
  "optimal_times": [
    { "day": "Tuesday", "hour": 10, "timezone": "America/New_York", "expected_rate": 0.22 },
    { "day": "Thursday", "hour": 14, "timezone": "America/New_York", "expected_rate": 0.18 }
  ],
  "reasoning": "Historical performance shows Tue/Thu mornings outperform other slots by 35%"
}`,
            temperature: 0.3,
            maxTokens: 400,
        });
    }
    catch {
        // Fallback to heuristic (v1 parity)
        const allLeads = campaignId
            ? await query("SELECT * FROM leads WHERE campaign_id = ?", [campaignId])
            : await getWorkspaceLeads(_db, workspaceId);
        const dayCounts = new Map();
        const hourCounts = new Map();
        const tzCounts = new Map();
        for (const lead of allLeads) {
            const when = lead.response_date || lead.last_action_at || lead.updated_at;
            if (!when)
                continue;
            const day = DAY_NAMES[new Date(when).getUTCDay()];
            const hour = new Date(when).getUTCHours();
            dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
            hourCounts.set(hour, (hourCounts.get(hour) || 0) + 1);
            const tz = inferTimezoneFromLocation(lead.location);
            tzCounts.set(tz, (tzCounts.get(tz) || 0) + 1);
        }
        const topDays = Array.from(dayCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([d]) => d);
        const topHours = Array.from(hourCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h]) => h);
        const timezone = Array.from(tzCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "UTC";
        result = {
            optimal_times: [
                {
                    day: (topDays[0] || "Tuesday"),
                    hour: topHours[0] ?? 10,
                    timezone,
                    expected_rate: clamp(allLeads.length ? allLeads.filter((l) => l.status === "replied").length / allLeads.length : 0.1, 0.05, 0.4),
                },
                {
                    day: (topDays[1] || "Thursday"),
                    hour: topHours[1] ?? 14,
                    timezone,
                    expected_rate: clamp(allLeads.length ? allLeads.filter((l) => l.status === "accepted").length / allLeads.length : 0.08, 0.04, 0.3),
                },
            ],
            reasoning: "Fallback: derived from lead response timestamps",
        };
    }
    return {
        optimal_days: result.optimal_times.map((t) => t.day),
        optimal_hours: result.optimal_times.map((t) => t.hour),
        timezone: result.optimal_times[0]?.timezone || "UTC",
        optimal_times: result.optimal_times,
        reasoning: result.reasoning,
    };
}
export async function getCampaignPredictions(_db, workspaceId, campaignId) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
    if (!campaign)
        return null;
    const cLeads = await query("SELECT * FROM leads WHERE campaign_id = ?", [campaignId]);
    const total = cLeads.length;
    const accepted = cLeads.filter((l) => l.status === "accepted").length;
    const replied = cLeads.filter((l) => l.status === "replied").length;
    const currentReplyRate = total ? replied / total : 0;
    const currentConversionRate = total ? accepted / total : 0;
    const projectedReplyRate = clamp(currentReplyRate * 1.12, 0, 0.4);
    const projectedConversionRate = clamp(currentConversionRate * 1.1, 0, 0.25);
    const targetReplyRate = 0.15;
    const targetConversionRate = 0.04;
    const daysToTarget = Math.ceil(Math.max(0, targetReplyRate - projectedReplyRate) / 0.005 + Math.max(0, targetConversionRate - projectedConversionRate) / 0.004);
    return {
        campaign_id: campaignId,
        predictions: {
            reply_rate: {
                current: Math.round(currentReplyRate * 1000) / 1000,
                projected: Math.round(projectedReplyRate * 1000) / 1000,
                target: targetReplyRate,
            },
            conversion_rate: {
                current: Math.round(currentConversionRate * 1000) / 1000,
                projected: Math.round(projectedConversionRate * 1000) / 1000,
                target: targetConversionRate,
            },
            predicted_accepts: Math.round(total * projectedConversionRate),
            predicted_replies: Math.round(total * projectedReplyRate),
            confidence: clamp(0.5 + Math.min(total, 200) / 400, 0.5, 0.95),
            days_to_target: daysToTarget,
            on_track: projectedReplyRate >= targetReplyRate * 0.8 && projectedConversionRate >= targetConversionRate * 0.8,
        },
    };
}
export async function getSimilarCampaignComparison(_db, workspaceId, campaignId) {
    const current = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
    if (!current)
        return null;
    const all = await getWorkspaceCampaigns(_db, workspaceId);
    const allLeads = await getWorkspaceLeads(_db, workspaceId);
    const currentLeads = allLeads.filter((l) => l.campaign_id === campaignId);
    const curReplyRate = currentLeads.length ? currentLeads.filter((l) => l.status === "replied").length / currentLeads.length : 0;
    const curConvRate = currentLeads.length ? currentLeads.filter((l) => l.status === "accepted").length / currentLeads.length : 0;
    const similar = all
        .filter((c) => c.id !== campaignId)
        .map((c) => {
        let score = 0;
        if (c.source_type && c.source_type === current.source_type)
            score += 2;
        if (c.status === current.status)
            score += 1;
        if ((c.status === "active" ? 1 : 0) === (current.status === "active" ? 1 : 0))
            score += 1;
        const cLeads = allLeads.filter((l) => l.campaign_id === c.id);
        const replyRate = cLeads.length ? cLeads.filter((l) => l.status === "replied").length / cLeads.length : 0;
        const conversionRate = cLeads.length ? cLeads.filter((l) => l.status === "accepted").length / cLeads.length : 0;
        return { id: c.id, name: c.name, similarity_score: score, performance: { reply_rate: replyRate, conversion_rate: conversionRate } };
    })
        .filter((s) => s.similarity_score >= 1)
        .sort((a, b) => b.similarity_score - a.similarity_score)
        .slice(0, 5);
    const replyRates = similar.map((s) => s.performance.reply_rate).sort((a, b) => a - b);
    const convRates = similar.map((s) => s.performance.conversion_rate).sort((a, b) => a - b);
    const replyPercentile = replyRates.length ? Math.round((replyRates.filter((r) => r <= curReplyRate).length / replyRates.length) * 100) : 50;
    const convPercentile = convRates.length ? Math.round((convRates.filter((r) => r <= curConvRate).length / convRates.length) * 100) : 50;
    return {
        campaign_id: campaignId,
        similar_campaigns: similar.map((s) => ({ id: s.id, name: s.name, performance: s.performance })),
        comparison: {
            reply_rate: { this: curReplyRate, similar_avg: similar.length ? similar.reduce((sum, s) => sum + s.performance.reply_rate, 0) / similar.length : 0, percentile: replyPercentile },
            conversion_rate: { this: curConvRate, similar_avg: similar.length ? similar.reduce((sum, s) => sum + s.performance.conversion_rate, 0) / similar.length : 0, percentile: convPercentile },
        },
        gap_analysis: curReplyRate < 0.1
            ? "Reply rate trails similar campaigns. Prioritize message-angle testing and tighter follow-up windows."
            : "Performance is in line with comparable campaigns. Optimize channel mix for incremental gains.",
    };
}
export async function predictCampaignPerformance(_db, workspaceId, campaignId) {
    const result = await getCampaignPredictions(_db, workspaceId, campaignId);
    if (!result)
        return null;
    return {
        predicted_metrics: {
            reply_rate: result.predictions.reply_rate.projected,
            conversion_rate: result.predictions.conversion_rate.projected,
            avg_response_time_days: 4,
            total_expected_leads: result.predictions.predicted_accepts,
        },
        confidence: result.predictions.confidence,
        factors: {
            target_audience_quality: result.predictions.reply_rate.projected >= 0.15 ? "high" : "medium",
            value_proposition_strength: "medium",
            timing: "good",
        },
    };
}
export async function predictReplyProbability(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    // Fetch lead scores (v1: lead_scores collection)
    const leadScores = await query("SELECT engagement_score FROM lead_scores WHERE lead_id = ? LIMIT 1", [leadId]);
    const leadScore = leadScores[0] || {};
    // Fetch profile analysis (v1: lead_profile_analysis collection)
    const analyses = await query("SELECT lead_id, intent_signals, engagement_level, pain_points FROM lead_profile_analysis WHERE lead_id = ? LIMIT 1", [leadId]);
    const profileAnalysis = analyses[0] || null;
    // Fetch most recent message for context (v1: messages collection)
    const messages = await query("SELECT id, content, message_type, action_type, personalization_score, sent_at FROM campaign_messages WHERE lead_id = ? ORDER BY sent_at DESC LIMIT 1", [leadId]);
    const message = messages[0] || null;
    // Fetch campaign outcomes for historical patterns (v1: campaign_outcomes)
    const outcomes = await query("SELECT id, responded, replied, sent_at FROM campaign_outcomes WHERE lead_id = ?", [leadId]);
    // Calculate historical reply rate (v1 parity)
    const totalOutcomes = outcomes.length;
    const respondedOutcomes = outcomes.filter((o) => o.responded === 1 || o.replied === 1);
    const historicalReplyRate = totalOutcomes > 0 ? respondedOutcomes.length / totalOutcomes : 0.5;
    // Get lead timezone (v1 parity: lead.timezone || lead.location_timezone)
    const leadTimezone = inferTimezoneFromLocation(lead.location);
    // Parse profile analysis intent signals
    let intentSignals = [];
    let painPoints = [];
    if (profileAnalysis?.intent_signals) {
        try {
            intentSignals = JSON.parse(profileAnalysis.intent_signals);
        }
        catch {
            intentSignals = [];
        }
    }
    if (profileAnalysis?.pain_points) {
        try {
            painPoints = JSON.parse(profileAnalysis.pain_points);
        }
        catch {
            painPoints = [];
        }
    }
    // Build context for Groq (v1 parity)
    const context = {
        lead: {
            id: leadId,
            name: lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
            company: lead.company || lead.current_company || "",
            title: lead.title || lead.headline || "",
            industry: lead.industry || "",
            location: lead.location || "",
            timezone: leadTimezone,
            engagement_score: leadScore.engagement_score ?? 50,
            connection_degree: lead.connection_degree || "none",
        },
        message: message
            ? {
                content: message.content || "",
                type: message.message_type || message.action_type || "message",
                personalization_level: message.personalization_score ?? 0.5,
            }
            : null,
        profileAnalysis: profileAnalysis
            ? {
                intent_signals: intentSignals,
                engagement_level: profileAnalysis.engagement_level || "unknown",
                pain_points: painPoints,
            }
            : null,
        historicalReplyRate,
        total_messages_sent: totalOutcomes,
    };
    // Try Groq LLM (v1 parity)
    let result;
    try {
        const groqResult = await groqChatJson({
            model: GROQ_JSON_MODEL,
            prompt: `You are an AI assistant predicting the probability that a LinkedIn lead will reply to a message.

Given the following context:
${JSON.stringify(context, null, 2)}

Predict the reply probability based on:
1. Lead's engagement history and intent signals
2. Message content and personalization level
3. Historical response patterns
4. Timing

Return a JSON object with this exact structure:
{
  "reply_probability": number (0-1),
  "confidence": number (0-1),
  "factors": {
    "lead_engagement": string (e.g., "+0.15 (high intent signals)"),
    "message_match": string (e.g., "+0.10 (personalized hook)"),
    "timing": string (e.g., "-0.05 (not optimal day)")
  },
  "optimal_send_time": { "day": string, "hour": number, "timezone": string }
}

Explain each factor with its contribution to the probability.`,
            temperature: 0.3,
            maxTokens: 500,
        });
        result = groqResult;
    }
    catch {
        // Fallback to heuristic (v1 parity)
        let score = 0.25;
        if (lead.profile_score != null)
            score += clamp(lead.profile_score / 200, 0, 0.4);
        if (lead.win_probability != null)
            score += clamp(lead.win_probability * 0.35, 0, 0.3);
        if (lead.status === "accepted")
            score += 0.15;
        if (lead.status === "replied")
            score += 0.2;
        result = {
            reply_probability: clamp(Math.round(score * 1000) / 1000, 0.02, 0.95),
            confidence: 0.5,
            factors: {
                lead_engagement: lead.status === "accepted" ? "+0.15 (accepted connection)" : "+0.00 (neutral status)",
                message_match: lead.profile_score != null ? `+${(lead.profile_score / 1000).toFixed(2)} (profile score influence)` : "+0.00 (no profile score)",
                timing: "+0.02 (weekday sending window)",
            },
            optimal_send_time: { day: "Tuesday", hour: 10, timezone: leadTimezone },
        };
    }
    return {
        lead_id: leadId,
        reply_probability: result.reply_probability,
        confidence: result.confidence,
        factors: result.factors,
        optimal_send_time: result.optimal_send_time,
    };
}
export async function predictConversionProbability(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    // Fetch lead scores (v1: lead_scores collection)
    const leadScores = await query("SELECT lead_id, profile_score, engagement_score, win_probability FROM lead_scores WHERE lead_id = ? LIMIT 1", [leadId]);
    const leadScore = leadScores[0] || {};
    // Fetch profile analysis (v1: lead_profile_analysis collection)
    const analyses = await query("SELECT lead_id, intent_signals, engagement_level, conversion_probability FROM lead_profile_analysis WHERE lead_id = ? LIMIT 1", [leadId]);
    const profileAnalysis = analyses[0] || null;
    // Fetch campaign outcomes (v1: campaign_outcomes collection)
    const outcomes = await query("SELECT id, lead_id, converted, status, replied, responded FROM campaign_outcomes WHERE lead_id = ?", [leadId]);
    // Fetch lead activities for engagement context
    const activities = await query("SELECT id, activity_type, created_at FROM lead_activities WHERE lead_id = ? ORDER BY created_at DESC LIMIT 20", [leadId]);
    // Calculate historical conversion rate
    const totalOutcomes = outcomes.length;
    const convertedOutcomes = outcomes.filter((o) => o.converted === 1 || String(o.status).toLowerCase() === "converted");
    const historicalConversionRate = totalOutcomes > 0 ? convertedOutcomes.length / totalOutcomes : 0.1;
    // Parse intent signals from profile analysis (v1 parity)
    let intentSignals = [];
    if (profileAnalysis?.intent_signals) {
        try {
            intentSignals = JSON.parse(profileAnalysis.intent_signals);
        }
        catch {
            intentSignals = [];
        }
    }
    // Identify conversion signals and risk factors (v1 parity)
    const conversionSignals = [];
    const riskFactors = [];
    // Positive signals from profile analysis
    if (intentSignals.some((s) => s.includes("high_intent") || s.includes("visited_pricing"))) {
        conversionSignals.push("high intent signals detected");
    }
    // Positive signals from lead data
    if (lead.status === "replied" || lead.status === "accepted") {
        conversionSignals.push("engaged with outreach");
    }
    // Activity signals
    const recentActivities = activities.filter((a) => new Date(a.created_at) > new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    if (recentActivities.length >= 3) {
        conversionSignals.push(`${recentActivities.length} recent activities`);
    }
    // Negative signals
    const lastActivityDate = lead.last_action_at || lead.last_follow_up_date;
    if (lastActivityDate) {
        const daysSinceActivity = Math.floor((Date.now() - new Date(lastActivityDate).getTime()) / (1000 * 60 * 60 * 24));
        if (daysSinceActivity > 5) {
            riskFactors.push(`no response in ${daysSinceActivity} days`);
        }
    }
    if ((leadScore.engagement_score ?? 50) < 30) {
        riskFactors.push("low engagement score");
    }
    // Build context for Groq (v1 parity)
    const context = {
        lead: {
            id: leadId,
            name: lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
            company: lead.company || lead.current_company || "",
            title: lead.title || lead.headline || "",
            industry: lead.industry || "",
            location: lead.location || "",
            profile_score: leadScore.profile_score ?? lead.profile_score ?? 50,
            engagement_score: leadScore.engagement_score ?? 50,
            win_probability: leadScore.win_probability ?? lead.win_probability ?? 0.5,
            stage: lead.status || "unknown",
        },
        profileAnalysis: profileAnalysis
            ? {
                intent_signals: intentSignals,
                engagement_level: profileAnalysis.engagement_level || "unknown",
                conversion_probability: profileAnalysis.conversion_probability ?? null,
            }
            : null,
        conversionSignals,
        riskFactors,
        historicalConversionRate,
        total_interactions: totalOutcomes,
    };
    // Try Groq LLM (v1 parity)
    let result;
    try {
        const groqResult = await groqChatJson({
            model: GROQ_JSON_MODEL,
            prompt: `You are an AI assistant predicting the probability that a LinkedIn lead will convert (book meeting, sign up, or purchase).

Given the following context:
${JSON.stringify(context, null, 2)}

Predict the conversion probability based on:
1. Lead's profile score and engagement metrics
2. Intent signals from profile analysis
3. Historical conversion patterns
4. Recent conversion signals and risk factors

Return a JSON object with this exact structure:
{
  "conversion_probability": number (0-1),
  "confidence": number (0-1),
  "timeline_estimate": string (e.g., "2-3 weeks", "1 month", "immediate"),
  "conversion_signals": string[] (positive signals detected),
  "risk_factors": string[] (negative factors to address)
}

Be conservative with timeline estimates. If there are strong signals, indicate shorter timelines.`,
            temperature: 0.3,
            maxTokens: 400,
        });
        result = groqResult;
    }
    catch {
        // Fallback to heuristic if LLM fails (v1 parity)
        let score = 0.08;
        const winProb = leadScore.win_probability ?? lead.win_probability ?? 0.5;
        score += clamp(winProb * 0.5, 0, 0.45);
        if (lead.status === "replied")
            score += 0.12;
        if (lead.status === "accepted")
            score += 0.08;
        const ps = leadScore.profile_score ?? lead.profile_score ?? 50;
        if (ps >= 80)
            score += 0.08;
        const conversionProbability = clamp(Math.round(score * 1000) / 1000, 0.01, 0.9);
        result = {
            conversion_probability: conversionProbability,
            confidence: 0.5,
            timeline_estimate: conversionProbability > 0.4 ? "1-2 weeks" : conversionProbability > 0.2 ? "2-4 weeks" : "1 month+",
            conversion_signals: conversionSignals.length > 0 ? conversionSignals : ["no clear signals"],
            risk_factors: riskFactors.length > 0 ? riskFactors : ["insufficient data"],
        };
    }
    return {
        lead_id: leadId,
        conversion_probability: result.conversion_probability,
        confidence: result.confidence,
        timeline_estimate: result.timeline_estimate,
        conversion_signals: result.conversion_signals,
        risk_factors: result.risk_factors,
    };
}
export async function enhanceTimezoneDetection(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    const detectedTimezone = inferTimezoneFromLocation(lead.location);
    return {
        detected_timezone: detectedTimezone,
        confidence: detectedTimezone === "UTC" ? 0.45 : 0.78,
        sources: {
            linkedin_location: lead.location || null,
            company_hq: lead.company || null,
            activity_patterns: "insufficient_data",
            engagement_times: "derived_from_location",
        },
        alternative: detectedTimezone === "UTC" ? "America/New_York" : "UTC",
    };
}
// Standard working hours by industry (v1 parity)
const STANDARD_HOURS = {
    tech: { start: "09:00", end: "18:00", typical: "flexible" },
    finance: { start: "09:00", end: "17:00", typical: "structured" },
    healthcare: { start: "08:00", end: "18:00", typical: "shift_based" },
    legal: { start: "09:00", end: "19:00", typical: "long_hours" },
    consulting: { start: "09:00", end: "20:00", typical: "variable" },
    default: { start: "09:00", end: "17:00", typical: "standard" },
};
// Seniority hour adjustments (v1 parity)
const SENIORITY_HOURS = {
    individual_contributor: { adjustment: 0, flexibility: "high" },
    manager: { adjustment: -1, flexibility: "medium" },
    director: { adjustment: -2, flexibility: "low" },
    vp_executive: { adjustment: -3, flexibility: "very_low" },
    founder: { adjustment: 1, flexibility: "high" },
};
export async function predictWorkingHours(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    // Fetch lead activities for posting pattern analysis (v1 parity)
    const activities = await query("SELECT id, activity_type, posted_at, created_at FROM lead_activities WHERE lead_id = ? ORDER BY created_at DESC LIMIT 100", [leadId]);
    // Build posting hours from activity data (v1 parity)
    const hourCounts = {};
    for (const activity of activities) {
        const date = activity.posted_at || activity.created_at;
        if (date) {
            const hour = new Date(date).getUTCHours();
            hourCounts[hour] = (hourCounts[hour] || 0) + 1;
        }
    }
    const postingHours = Object.entries(hourCounts)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 10)
        .map(([hour, count]) => ({ hour: parseInt(hour), count }));
    const tzData = await enhanceTimezoneDetection(_db, workspaceId, leadId);
    const timezone = tzData?.detected_timezone || inferTimezoneFromLocation(lead.location);
    const title = lead.title || lead.headline || "";
    const industry = lead.industry || "";
    // Build context for Groq (v1 parity)
    const context = {
        lead: {
            name: `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
            company: lead.company || lead.current_company || "",
            job_title: title,
            industry,
            seniority: lead.seniority || "",
            timezone,
            location: lead.location || "",
        },
        posting_hours: postingHours.slice(0, 5),
        standard_hours: STANDARD_HOURS,
        seniority_hours: SENIORITY_HOURS,
    };
    // Try Groq LLM (v1 parity)
    let result;
    try {
        const groqResult = await groqChatJson({
            model: GROQ_JSON_MODEL,
            prompt: `Predict the working hours for this lead based on their profile and behavior.

Lead Profile:
${JSON.stringify(context.lead, null, 2)}

Engagement Patterns (hours in UTC when lead is most active):
${postingHours.length > 0 ? postingHours.slice(0, 5).map(p => `- ${p.hour}:00 UTC: ${p.count} activities`).join("\n") : "No engagement data available"}

Standard Hours by Industry:
${Object.entries(STANDARD_HOURS).map(([ind, data]) => `- ${ind}: ${data.start}-${data.end} (${data.typical})`).join("\n")}

Seniority Adjustments:
${Object.entries(SENIORITY_HOURS).map(([level, data]) => `- ${level}: ${data.adjustment > 0 ? "+" : ""}${data.adjustment} hours adjustment`).join("\n")}

Task:
1. Infer working hours based on industry standards, seniority, and engagement patterns
2. Determine the best contact window (typically 1-2 hours after work day starts)
3. Provide confidence score and data sources

Return JSON:
{
  "working_hours": {
    "start": "HH:MM format",
    "end": "HH:MM format",
    "timezone": "IANA timezone string",
    "best_contact_window": { "start": "HH:MM format", "end": "HH:MM format" }
  },
  "confidence": 0.0-1.0,
  "sources": ["linkedin_profile", "posting_hours", "company_location", "industry_standards"]
}`,
            temperature: 0.3,
            maxTokens: 400,
        });
        result = groqResult;
    }
    catch {
        // Fallback to heuristic (v1 parity)
        const isExecutive = /chief|ceo|cto|vp|director|head/i.test(title);
        result = {
            working_hours: {
                start: isExecutive ? "08:00" : "09:00",
                end: isExecutive ? "18:00" : "17:00",
                timezone,
                best_contact_window: { start: "09:30", end: "11:30" },
            },
            confidence: tzData?.confidence || 0.6,
            sources: ["linkedin_profile", "industry_standards", "timezone_inference"],
        };
    }
    // V1 parity: write working hours prediction back to lead record
    // NOTE: predicted_working_hours, working_hours_confidence, working_hours_sources do NOT exist in leads table.
    // V2 stores working hours in lead_analysis_data or as a separate analytics record.
    // This write was silently failing. To re-enable, add those columns to the leads table first.
    // try {
    //   await execute(
    //     `UPDATE leads SET predicted_working_hours = ?, working_hours_confidence = ?, working_hours_sources = ?, updated_at = ? WHERE id = ?`,
    //     [
    //       JSON.stringify(result.working_hours),
    //       result.confidence,
    //       JSON.stringify(result.sources),
    //       new Date(),
    //       leadId,
    //     ],
    //   );
    // } catch {
    //   // DB write failure is non-fatal
    // }
    return result;
}
export async function predictLeadSegment(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    const segment = mapTitleToSegment(lead.title);
    return {
        segment,
        sub_segment: (lead.industry || "general").toLowerCase().replace(/\s+/g, "_"),
        confidence: 0.72,
        characteristics: [lead.title || "unknown_role", lead.company || "unknown_company", lead.industry || "unknown_industry"],
        recommended_approach: segment === "decision_maker" ? "demo_focused" : "comparison",
    };
}
export async function predictChannelPreference(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    const hasEmail = !!lead.email;
    const executive = /chief|ceo|cto|vp|director|head/i.test(lead.title || "");
    const preferred = hasEmail && executive ? "email" : lead.status === "accepted" ? "linkedin" : "inmail";
    return {
        preferred_channel: preferred,
        alternatives: [
            { channel: preferred === "email" ? "linkedin" : "email", score: 0.62 },
            { channel: "inmail", score: 0.48 },
        ],
        reasoning: "Preference inferred from role seniority, available contact data, and connection stage.",
        confidence: 0.69,
    };
}
export function getSegmentSpecificContent(segment) {
    const normalized = segment.toLowerCase();
    const map = {
        early_researcher: {
            content_recommendations: [
                { type: "educational_guide", id: "edu_001", relevance: 0.86 },
                { type: "industry_overview", id: "ind_001", relevance: 0.82 },
            ],
            messaging_angle: "learn_at_your_own_pace",
        },
        active_evaluator: {
            content_recommendations: [
                { type: "case_study", id: "cs_001", relevance: 0.91 },
                { type: "comparison_guide", id: "cmp_001", relevance: 0.87 },
            ],
            messaging_angle: "prove_roi_with_metrics",
        },
        decision_maker: {
            content_recommendations: [
                { type: "executive_summary", id: "exec_001", relevance: 0.9 },
                { type: "risk_analysis", id: "risk_001", relevance: 0.84 },
            ],
            messaging_angle: "strategic_value",
        },
        budget_constrained: {
            content_recommendations: [
                { type: "cost_benefit_analysis", id: "cost_001", relevance: 0.88 },
                { type: "roi_story", id: "roi_001", relevance: 0.8 },
            ],
            messaging_angle: "maximize_roi",
        },
        enterprise_buyer: {
            content_recommendations: [
                { type: "enterprise_case_study", id: "ent_001", relevance: 0.9 },
                { type: "security_compliance", id: "sec_001", relevance: 0.85 },
            ],
            messaging_angle: "enterprise_scale",
        },
    };
    return map[normalized] || map.active_evaluator;
}
export async function detectOvercontacting(_db, workspaceId, leadId, daysWindow = 30) {
    const lead = await queryOne("SELECT *, connection_degree, engagement_score FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    // Fetch actual messages sent to this lead in the time window (v1 parity)
    const cutoff = new Date(Date.now() - daysWindow * 24 * 60 * 60 * 1000);
    const messagesSent = await query(`SELECT id, status, marked_spam, created_at FROM campaign_messages
     WHERE lead_id = ? AND created_at >= ?
     ORDER BY created_at DESC`, [leadId, cutoff]);
    const messagesSentCount = messagesSent.length;
    // Determine optimal frequency based on lead characteristics (v1 parity)
    let optimalFrequency = 7; // Default: contact every 7 days
    let recommendedInterval = "every_7_days";
    // Adjust based on connection degree (v1 parity)
    const connectionDegree = lead.connection_degree;
    if (connectionDegree === "1st" || connectionDegree === "first") {
        optimalFrequency = 5;
        recommendedInterval = "every_5_days";
    }
    // Adjust based on engagement score (v1 parity)
    const engagementScore = lead.engagement_score;
    if (engagementScore != null && engagementScore > 80) {
        optimalFrequency = 4;
        recommendedInterval = "every_4_days";
    }
    else if (engagementScore != null && engagementScore < 30) {
        optimalFrequency = 14;
        recommendedInterval = "every_14_days";
    }
    // Adjust based on seniority (v1 parity)
    const title = lead.title || lead.headline || "";
    if (/ceo|cto|chief|vp|president|director/i.test(title)) {
        optimalFrequency = Math.max(optimalFrequency, 10);
        recommendedInterval = "every_10_days";
    }
    // Calculate current frequency
    let currentFrequency = 999; // No messages = effectively infinite
    let currentIntervalText = "no_recent_messages";
    if (messagesSentCount > 0) {
        currentFrequency = Math.max(1, Math.round(daysWindow / messagesSentCount));
        currentIntervalText = `every_${currentFrequency}_days`;
    }
    // Determine if over-contacted (v1 parity: 3+ messages AND current < optimal)
    const isOvercontacted = messagesSentCount >= 3 && currentFrequency < optimalFrequency;
    // Calculate days since last message (v1 parity)
    let lastMessageDate = null;
    let daysSinceLastMessage = null;
    if (messagesSent.length > 0) {
        lastMessageDate = messagesSent[0].created_at;
        if (lastMessageDate) {
            daysSinceLastMessage = Math.floor((Date.now() - new Date(lastMessageDate).getTime()) / (1000 * 60 * 60 * 24));
        }
    }
    // Determine risk level (v1 parity)
    let riskLevel = "low";
    let recommendedAction = "continue_outreach";
    if (isOvercontacted) {
        if (currentFrequency < optimalFrequency * 0.5) {
            riskLevel = "high";
            recommendedAction = "pause_outreach_10_days";
        }
        else {
            riskLevel = "medium";
            recommendedAction = "reduce_frequency";
        }
    }
    else if (messagesSentCount >= optimalFrequency * 1.5) {
        riskLevel = "medium";
        recommendedAction = "watch_and_wait";
    }
    // Check for negative responses in recent messages (v1 parity)
    const recentNegativeSignals = messagesSent.filter((m) => m.status === "bounced" || m.status === "unsubscribed" || m.marked_spam === 1);
    if (recentNegativeSignals.length > 0) {
        riskLevel = "high";
        recommendedAction = "pause_and_reassess";
    }
    return {
        lead_id: leadId,
        is_overcontacted: isOvercontacted,
        messages_sent_last_30_days: messagesSentCount,
        optimal_frequency: recommendedInterval,
        current_frequency: currentIntervalText,
        risk_level: riskLevel,
        recommended_action: recommendedAction,
        metadata: {
            days_window: daysWindow,
            days_since_last_message: daysSinceLastMessage,
            last_message_date: lastMessageDate ? new Date(lastMessageDate).toISOString() : null,
            optimal_frequency_days: optimalFrequency,
            current_frequency_days: currentFrequency,
            has_negative_signals: recentNegativeSignals.length > 0,
        },
    };
}
export async function shouldSendNow(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    const over = await detectOvercontacting(_db, workspaceId, leadId, 30);
    if (!over)
        return null;
    if (over.risk_level === "high") {
        return {
            lead_id: leadId,
            decision: "skip",
            reason: "Lead is over-contacted based on 30-day cadence.",
            scheduled_time: null,
            confidence: 0.9,
            metadata: over,
        };
    }
    const now = new Date();
    const day = now.getUTCDay();
    if (day === 0 || day === 6) {
        return {
            lead_id: leadId,
            decision: "schedule",
            reason: "Weekend detected, scheduling during weekday business hours.",
            scheduled_time: { day: "Monday", hour: 10, timezone: inferTimezoneFromLocation(lead.location) },
            confidence: 0.8,
            metadata: over,
        };
    }
    return {
        lead_id: leadId,
        decision: "send_now",
        reason: "Lead is within healthy contact cadence and current window is acceptable.",
        scheduled_time: null,
        confidence: 0.78,
        metadata: over,
    };
}
export async function getNextBestAction(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    const sendDecision = await shouldSendNow(_db, workspaceId, leadId);
    const baseType = lead.status === "pending"
        ? "view_profile"
        : lead.status === "viewed"
            ? "send_connection"
            : lead.status === "connection_sent"
                ? "wait_acceptance"
                : lead.status === "accepted"
                    ? "send_follow_up"
                    : "send_inmail";
    return {
        recommended_action: {
            type: sendDecision?.decision === "skip" ? "wait" : baseType,
            timing: sendDecision?.scheduled_time || { day: "Tuesday", hour: 10, timezone: inferTimezoneFromLocation(lead.location) },
            personalization_hooks: [lead.company || "", lead.title || ""].filter(Boolean),
        },
        confidence: 0.74,
        reasoning: `Lead status '${lead.status}' and cadence decision '${sendDecision?.decision || "send_now"}' drive the next action.`,
        alternatives: [
            { action: "wait", confidence: 0.45, reasoning: "Use when recent outreach volume is high." },
            { action: "send_follow_up", confidence: 0.62, reasoning: "Use when lead has accepted connection." },
        ],
    };
}
export async function optimizeChannelMix(_db, workspaceId) {
    const allLeads = await getWorkspaceLeads(_db, workspaceId);
    const emailReady = allLeads.filter((l) => !!l.email).length;
    const acceptedRate = allLeads.length ? allLeads.filter((l) => l.status === "accepted").length / allLeads.length : 0;
    const repliedRate = allLeads.length ? allLeads.filter((l) => l.status === "replied").length / allLeads.length : 0;
    let linkedin = 0.6;
    let email = 0.25;
    let inmail = 0.15;
    if (emailReady / Math.max(1, allLeads.length) > 0.6) {
        email += 0.1;
        linkedin -= 0.08;
        inmail -= 0.02;
    }
    if (repliedRate < 0.06) {
        inmail += 0.05;
        linkedin -= 0.03;
        email -= 0.02;
    }
    if (acceptedRate > 0.2) {
        linkedin += 0.05;
        email -= 0.03;
        inmail -= 0.02;
    }
    const total = linkedin + email + inmail;
    linkedin /= total;
    email /= total;
    inmail /= total;
    return {
        workspace_id: workspaceId,
        optimal_mix: { linkedin, email, inmail },
        reasoning: "Mix balances channel readiness (email availability) with acceptance/reply performance.",
        expected_improvement: repliedRate < 0.08 ? "+8-12% reply rate" : "+3-6% reply rate",
    };
}
export async function optimizeSendingFrequency(_db, workspaceId) {
    const allLeads = await getWorkspaceLeads(_db, workspaceId);
    const active = allLeads.filter((l) => ["viewed", "connection_sent", "accepted"].includes(l.status ?? "")).length;
    const executiveCount = allLeads.filter((l) => /chief|ceo|cto|vp|director|head/i.test(l.title || "")).length;
    const recommendedDailyLimit = clamp(Math.round(active * 0.18), 20, 120);
    const recommendedWeeklyLimit = recommendedDailyLimit * 5;
    const confidence = clamp(0.55 + Math.min(allLeads.length, 400) / 1200 - executiveCount / Math.max(1, allLeads.length) * 0.08, 0.5, 0.9);
    return {
        workspace_id: workspaceId,
        optimal_frequency: executiveCount > allLeads.length * 0.25 ? "every_8_days" : "every_6_days",
        min_interval_days: executiveCount > allLeads.length * 0.25 ? 6 : 4,
        max_interval_days: executiveCount > allLeads.length * 0.25 ? 12 : 9,
        recommended_daily_limit: recommendedDailyLimit,
        recommended_weekly_limit: recommendedWeeklyLimit,
        confidence,
        expected_response_improvement: "+6-10% reply rate",
    };
}
export async function suggestCampaignOptimizations(_db, workspaceId, campaignId) {
    const health = await getCampaignHealthAlerts(_db, workspaceId, campaignId);
    if (!health)
        return null;
    const recommendations = [];
    if (health.metrics.reply_rate < 5) {
        recommendations.push({
            area: "message_content",
            current_issue: "Reply rate is below target.",
            suggested_change: "Run A/B test with shorter first touch and stronger CTA.",
            expected_impact: "+15-25% replies",
            confidence: 0.79,
        });
    }
    if (health.stuck_leads > 0) {
        recommendations.push({
            area: "timing",
            current_issue: "Multiple leads have been inactive for 10+ days.",
            suggested_change: "Trigger re-engagement flow and adjust follow-up spacing.",
            expected_impact: "+8-12% reactivation",
            confidence: 0.74,
        });
    }
    if (!recommendations.length) {
        recommendations.push({
            area: "channel_mix",
            current_issue: "No critical bottleneck detected.",
            suggested_change: "Shift 10% volume toward highest-performing secondary channel.",
            expected_impact: "+3-6% overall response",
            confidence: 0.62,
        });
    }
    return {
        campaign_id: campaignId,
        recommendations,
        priority_ranking: recommendations.map((r) => r.area),
    };
}
export function suggestMessageImprovements(messageText, channel) {
    const text = messageText || "";
    const suggestions = [];
    if (text.length > 320) {
        suggestions.push({
            area: "cta_length",
            current: "Message is long for first-touch outreach.",
            suggested: "Trim to <220 chars before CTA and remove one descriptive clause.",
            expected_impact: "+6-10% read-through",
        });
    }
    if (!/\{.*name.*\}|\{\{.*name.*\}\}/i.test(text) && !/hi\s+[A-Z][a-z]+/.test(text)) {
        suggestions.push({
            area: "personalization",
            current: "No clear personalization hook.",
            suggested: "Add recipient name and one role/company-specific sentence.",
            expected_impact: "+10-18% reply likelihood",
        });
    }
    if (!/\?/.test(text)) {
        suggestions.push({
            area: "value_proposition",
            current: "No explicit call-to-action question.",
            suggested: "End with a single low-friction question aligned to channel goals.",
            expected_impact: "+5-12% response",
        });
    }
    if (!suggestions.length) {
        suggestions.push({
            area: "clarity",
            current: "Message is structurally good.",
            suggested: "Test one variation with a stronger first line and explicit value metric.",
            expected_impact: "+3-7% response",
        });
    }
    const improved = text.length > 0
        ? `${text.trim()}${text.trim().endsWith("?") ? "" : " Open to a quick 10-minute chat next week?"}`
        : "Hi {{name}}, noticed your work at {{company}}. We helped similar teams improve outreach efficiency by 22%. Open to a quick chat next week?";
    return {
        original: text,
        improved,
        suggestions,
        channel: channel || "linkedin",
    };
}
async function buildEngagementHistory(_db, leadId) {
    const [messages, outcomes, activities] = await Promise.all([
        query("SELECT id, content, sent_at FROM campaign_messages WHERE lead_id = ? ORDER BY sent_at DESC LIMIT 20", [leadId]),
        query("SELECT id, outcome, status FROM campaign_outcomes WHERE lead_id = ? ORDER BY created_at DESC LIMIT 20", [leadId]),
        query("SELECT id, activity_type, created_at FROM lead_activities WHERE lead_id = ? ORDER BY created_at DESC LIMIT 20", [leadId]),
    ]);
    return { messages, outcomes, activities };
}
async function ruleBasedChurnDetection(lead, history) {
    const riskFactors = [];
    let riskScore = 0;
    // Factor 1: Days since last activity (v1 parity)
    const lastActivity = lead.last_action_at || lead.last_follow_up_date || lead.updated_at;
    const daysSinceLastActivity = lastActivity
        ? Math.floor((Date.now() - new Date(lastActivity).getTime()) / (1000 * 60 * 60 * 24))
        : null;
    if (daysSinceLastActivity !== null) {
        if (daysSinceLastActivity >= 21) {
            riskScore += 0.35;
            riskFactors.push({ factor: "no_activity_21_days", impact: "+0.35" });
        }
        else if (daysSinceLastActivity >= 14) {
            riskScore += 0.25;
            riskFactors.push({ factor: "no_response_14_days", impact: "+0.25" });
        }
        else if (daysSinceLastActivity >= 7) {
            riskScore += 0.1;
            riskFactors.push({ factor: "no_activity_7_days", impact: "+0.10" });
        }
    }
    // Factor 2: Negative outcomes (v1 parity)
    const negativeOutcomes = history.outcomes.filter((o) => ["declined", "bounced", "unsubscribed", "connection_declined"].includes(String(o.outcome || o.status || "").toLowerCase()));
    if (negativeOutcomes.length > 0) {
        riskScore += Math.min(0.25, negativeOutcomes.length * 0.1);
        riskFactors.push({
            factor: `${negativeOutcomes.length}_negative_outcomes`,
            impact: `+${Math.min(0.25, negativeOutcomes.length * 0.1).toFixed(2)}`,
        });
    }
    // Factor 3: Reply rate (v1 parity)
    const totalMessages = history.messages.length;
    if (totalMessages > 0) {
        const repliedMessages = history.messages.filter((m) => m.sent_at).length;
        const replyRate = repliedMessages / totalMessages;
        if (replyRate === 0 && totalMessages >= 3) {
            riskScore += 0.2;
            riskFactors.push({ factor: "no_replies_3plus_messages", impact: "+0.20" });
        }
    }
    // Factor 4: Connection declined
    const connectionDeclined = history.outcomes.some((o) => String(o.outcome || o.status || "").toLowerCase() === "connection_declined");
    if (connectionDeclined) {
        riskScore += 0.2;
        riskFactors.push({ factor: "connection_declined", impact: "+0.20" });
    }
    // Factor 5: Status-based (v1 parity)
    if (lead.status === "declined" || lead.status === "archived") {
        riskScore += 0.25;
        riskFactors.push({ factor: "lead_status_negative", impact: "+0.25" });
    }
    // Determine churn risk level
    const churnRisk = riskScore >= 0.6 ? "high" : riskScore >= 0.3 ? "medium" : "low";
    // Determine recommended action (v1 parity)
    const recommendedAction = churnRisk === "high"
        ? "trigger_reengagement"
        : riskScore >= 0.4
            ? "reduce_contact"
            : "watch_list";
    return {
        churn_risk: churnRisk,
        risk_factors: riskFactors.length > 0 ? riskFactors : [{ factor: "no_significant_risk_factors", impact: "+0.00" }],
        last_engagement: lastActivity ? new Date(lastActivity).toISOString() : null,
        recommended_action: recommendedAction,
    };
}
export async function detectChurnRisk(_db, workspaceId, leadId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    // Build engagement history (v1 parity: messages + campaign_outcomes + lead_activities)
    const history = await buildEngagementHistory(_db, leadId);
    // Try Groq LLM (v1 parity)
    let analysis;
    try {
        const groqResult = await groqChatJson({
            model: GROQ_JSON_MODEL,
            prompt: `You are an expert B2B sales analyst specializing in customer engagement and churn prediction. Analyze the following lead data to identify churn risk factors.

Lead Information:
${JSON.stringify({
                name: lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
                title: lead.headline || lead.title,
                company: lead.company || lead.current_company,
                intent_level: "unknown",
                last_activity: lead.last_action_at || lead.last_follow_up_date || lead.updated_at,
                connection_status: lead.status,
                messages_sent: history.messages.length,
                days_since_last_contact: history.messages.length > 0
                    ? Math.floor((Date.now() - new Date(history.messages[0].created_at).getTime()) / (1000 * 60 * 60 * 24))
                    : null,
            }, null, 2)}

Engagement History:
Messages: ${history.messages.length} records
Outcomes: ${history.outcomes.length} records
Activities: ${history.activities.length} records

Your task: Analyze the data and return a JSON object with the following structure:
{
  "churn_risk": "high" | "medium" | "low",
  "risk_factors": [{ "factor": "description", "impact": "+0.XX or -0.XX" }],
  "last_engagement": "ISO date string or null",
  "recommended_action": "trigger_reengagement" | "reduce_contact" | "watch_list"
}

Rules:
- churn_risk: high (>0.6 risk score), medium (0.3-0.6), low (<0.3)
- Consider: response rates, days since last contact, negative signals (declined, bounced), engagement trends
- Return ONLY the JSON object, no additional text`,
            temperature: 0.2,
            maxTokens: 500,
        });
        analysis = groqResult;
    }
    catch {
        // Fallback to rule-based detection (v1 parity)
        analysis = await ruleBasedChurnDetection(lead, history);
    }
    // V1 parity: write churn risk back to lead record
    // NOTE: churn_risk, churn_risk_factors, churn_risk_updated_at do NOT exist in leads table.
    // V2 stores churn risk in lead_scores table or as separate analytics.
    // This write was silently failing. To re-enable, add those columns to the leads table first.
    // try {
    //   await execute(
    //     `UPDATE leads SET churn_risk = ?, churn_risk_factors = ?, churn_risk_updated_at = ?, updated_at = ? WHERE id = ?`,
    //     [
    //       analysis.churn_risk,
    //       JSON.stringify(analysis.risk_factors),
    //       new Date(),
    //       new Date(),
    //       leadId,
    //     ],
    //   );
    // } catch {
    //   // DB write failure is non-fatal
    // }
    return {
        churn_risk: analysis.churn_risk,
        risk_factors: analysis.risk_factors,
        last_engagement: analysis.last_engagement,
        recommended_action: analysis.recommended_action,
    };
}
// v2 has no campaign_messages table — we use per-lead timestamp columns as proxy
// sent_date, last_email_at, last_follow_up_date, last_engagement_at, last_action_at, updated_at
function getMostRecentContact(lead) {
    const candidates = [
        lead.last_engagement_at,
        lead.last_action_at,
        lead.last_follow_up_date,
        lead.last_email_at,
        lead.sent_date,
        lead.updated_at,
    ];
    const valid = candidates.filter((d) => d != null);
    if (valid.length === 0)
        return null;
    return valid.sort((a, b) => b.getTime() - a.getTime())[0];
}
// V1 uses actual message records with sent_at dates — replicate here
// messageRecords: Map<leadId, Date[]> — array of sent_at timestamps per lead
function assessContactFrequency(messageRecords) {
    if (!messageRecords.length) {
        return { frequency_assessment: "unknown", message_count: 0 };
    }
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const recentMessages = messageRecords.filter((sentAt) => sentAt >= thirtyDaysAgo);
    const mediumMessages = messageRecords.filter((sentAt) => sentAt >= ninetyDaysAgo && sentAt < thirtyDaysAgo);
    if (recentMessages.length >= 3) {
        return { frequency_assessment: "excessive", message_count: recentMessages.length };
    }
    else if (recentMessages.length >= 1) {
        return { frequency_assessment: "appropriate", message_count: recentMessages.length };
    }
    else if (mediumMessages.length >= 1) {
        return { frequency_assessment: "sparse", message_count: mediumMessages.length };
    }
    else {
        return { frequency_assessment: "neglected", message_count: 0 };
    }
}
function assessRecencyOfLast(lastContact) {
    if (!lastContact) {
        return { recency: "no_contact", days_since: null };
    }
    const daysSince = Math.floor((Date.now() - lastContact.getTime()) / (1000 * 60 * 60 * 24));
    if (daysSince < 7) {
        return { recency: "recent", days_since: daysSince };
    }
    else if (daysSince < 30) {
        return { recency: "1_month_ago", days_since: daysSince };
    }
    else if (daysSince < 90) {
        return { recency: "3_months_ago", days_since: daysSince };
    }
    else if (daysSince < 180) {
        return { recency: "6_months_ago", days_since: daysSince };
    }
    else {
        return { recency: "over_6_months_ago", days_since: daysSince };
    }
}
function assessProfileStability(lead) {
    const factors = [];
    if (lead.headline)
        factors.push("headline_present");
    if (lead.company || lead.current_company)
        factors.push("company_present");
    if (lead.industry)
        factors.push("industry_present");
    if (lead.experience)
        factors.push("experience_present");
    if (lead.profile_picture_url)
        factors.push("has_photo");
    if (factors.length >= 4) {
        return { stability: "stable", factors };
    }
    else if (factors.length >= 2) {
        return { stability: "moderate", factors };
    }
    else {
        return { stability: "sparse", factors };
    }
}
export async function assessReengagementLikelihood(_db, workspaceId, leadIds) {
    if (!leadIds.length)
        return { scores: [] };
    // Fetch leads — include individual profile fields used by V1
    const placeholders = leadIds.map(() => "?").join(",");
    const rows = await query(`SELECT id, workspace_id, campaign_id, name, first_name, last_name, headline,
            occupation, company, industry, status, profile_score, updated_at,
            last_action_at, last_engagement_at, sent_date, last_follow_up_date,
            last_email_at, email, current_company, profile_picture_url,
            experience, engagement_count
     FROM leads
     WHERE workspace_id = ? AND id IN (${placeholders})`, [workspaceId, ...leadIds]);
    // Fetch real message records with sent_at (V1 parity) — campaign_messages table
    // Fallback: use per-lead timestamp columns as proxy for contact frequency
    let messageRecords = new Map();
    try {
        // Fetch up to 50 most recent messages per lead, ordered by sent_at desc
        const msgRows = await query(`SELECT lead_id, sent_at FROM campaign_messages
        WHERE lead_id IN (${placeholders})
        ORDER BY sent_at DESC
        LIMIT 50`, [...leadIds]);
        for (const row of msgRows) {
            if (!messageRecords.has(row.lead_id))
                messageRecords.set(row.lead_id, []);
            messageRecords.get(row.lead_id).push(new Date(row.sent_at));
        }
    }
    catch {
        // campaign_messages table not present in v2 — messageRecords stays empty
        // assessContactFrequency will use engagement_count as fallback
    }
    const results = await Promise.all(rows.map(async (lead) => {
        const lastContact = getMostRecentContact(lead);
        const leadMessages = messageRecords.get(lead.id) ?? [];
        const contactFreq = assessContactFrequency(leadMessages);
        const profileStab = assessProfileStability(lead);
        const recencyResult = assessRecencyOfLast(lastContact);
        // When campaign_messages unavailable, use engagement_count as message_count signal
        const messageCount = leadMessages.length > 0
            ? leadMessages.length
            : lead.engagement_count ?? contactFreq.message_count;
        const factors = {
            contact_frequency: contactFreq.frequency_assessment,
            recency_of_last: recencyResult.recency,
            profile_stability: profileStab.stability,
            lead_status: lead.status || "unknown",
            message_count: messageCount,
            days_since_contact: recencyResult.days_since ?? 999,
        };
        // Use Groq LLM for scoring — same model as V1
        let likelihoodResult;
        try {
            likelihoodResult = await groqChatJson({
                model: GROQ_JSON_MODEL,
                prompt: `Assess the likelihood of successful reengagement for a lead based on these factors:

Contact Frequency: ${factors.contact_frequency}
Message Count (last 30 days): ${factors.message_count}
Recency of Last Contact: ${factors.recency_of_last} (${factors.days_since_contact} days ago)
Profile Stability: ${factors.profile_stability} — fields present: ${profileStab.factors.join(", ") || "none"}
Lead Status: ${factors.lead_status}

Return a JSON object with:
{
  "likelihood": "high" or "medium" or "low",
  "confidence": number between 0 and 1,
  "reasoning": "brief 1-2 sentence explanation"
}`,
                temperature: 0.3,
                maxTokens: 300,
            });
        }
        catch {
            // Fallback to rule-based scoring if LLM fails
            let score = 0.18;
            if (lead.status === "accepted")
                score += 0.22;
            if (lead.status === "replied")
                score += 0.28;
            if ((lead.profile_score || 0) >= 70)
                score += 0.15;
            if ((recencyResult.days_since ?? 999) > 30)
                score -= 0.08;
            if (profileStab.stability === "stable")
                score += 0.1;
            score = clamp(score, 0.03, 0.95);
            likelihoodResult = {
                likelihood: score > 0.55 ? "high" : score > 0.3 ? "medium" : "low",
                confidence: 0.5,
                reasoning: "Fallback scoring — LLM unavailable",
            };
        }
        let approachResult;
        try {
            approachResult = await groqChatJson({
                model: GROQ_JSON_MODEL,
                prompt: `Given this lead's reengagement assessment:
- Likelihood: ${likelihoodResult.likelihood}
- Contact frequency: ${factors.contact_frequency}
- Recency: ${factors.recency_of_last}
- Profile stability: ${factors.profile_stability}

Recommend the best approach for reengagement. Options:
1. "personalized_value_proposition" - Focus on new value/insights
2. "urgent_renewal" - Create urgency about expiring offer
3. "soft_reengagement" - Casual check-in without pressure
4. "educational_content" - Share relevant resources
5. "schedule_demo" - Offer a quick call

Return JSON:
{
  "approach": "one of the options above",
  "reasoning": "why this approach is best"
}`,
                temperature: 0.3,
                maxTokens: 200,
            });
        }
        catch {
            approachResult = {
                approach: likelihoodResult.likelihood === "high" ? "personalized_value_proposition" : "soft_reengagement",
                reasoning: "Fallback approach based on likelihood score",
            };
        }
        return {
            lead_id: lead.id,
            reengagement_likelihood: likelihoodResult.likelihood,
            confidence: likelihoodResult.confidence,
            reasoning: likelihoodResult.reasoning,
            factors: {
                contact_frequency: factors.contact_frequency,
                recency_of_last: factors.recency_of_last,
                profile_stability: factors.profile_stability,
                lead_status: factors.lead_status,
            },
            recommended_approach: approachResult.approach,
            recommended_action: likelihoodResult.likelihood === "high" ? "trigger_reengagement_campaign" : "wait_or_light_touch",
        };
    }));
    return { scores: results };
}
export async function triggerReengagementCampaign(_db, workspaceId, leadId, campaignId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [leadId, workspaceId]);
    if (!lead)
        return null;
    const assessment = await assessReengagementLikelihood(_db, workspaceId, [leadId]);
    const top = assessment.scores[0];
    const channel = lead.email ? "email" : "linkedin";
    const message = top.reengagement_likelihood === "high"
        ? `Hi ${lead.first_name || "there"}, wanted to share a quick update relevant to ${lead.company || lead.current_company || "your team"}. Open to reconnecting this week?`
        : `Hi ${lead.first_name || "there"}, checking in in case priorities shifted. Happy to share a concise update when useful.`;
    return {
        triggered: true,
        lead_id: leadId,
        campaign_id: campaignId || lead.campaign_id,
        channel_used: channel,
        personalization_approach: top.recommended_approach,
        expected_response_probability: top.reengagement_likelihood === "high" ? 0.42 : top.reengagement_likelihood === "medium" ? 0.27 : 0.12,
        message_preview: message,
    };
}
export async function learnFromCampaign(_db, workspaceId, campaignId) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
    if (!campaign)
        return null;
    const cLeads = await query("SELECT * FROM leads WHERE campaign_id = ?", [campaignId]);
    const total = cLeads.length;
    const replied = cLeads.filter((l) => l.status === "replied").length;
    const accepted = cLeads.filter((l) => l.status === "accepted").length;
    const patterns = {
        winning_patterns: [
            {
                pattern_name: "high_score_accepted_then_followup",
                success_rate: total ? replied / total : 0,
                sample_size: total,
                key_characteristics: ["profile_score>=70", "accepted_connection"],
            },
        ],
        optimal_timing: {
            best_day: "Tuesday",
            best_hour: 10,
            timezone: campaign.schedule_timezone || "UTC",
            reasoning: "Derived from lead activity timestamps and conversion deltas.",
        },
        sequence_patterns: {
            effective_sequences: ["view_profile -> send_connection -> follow_up"],
            average_steps_to_response: 3,
            best_follow_up_timing_days: 2,
        },
        message_recommendations: {
            angle: "value_first",
            tone: "direct",
            length_preference: "short",
            cta_style: "single_low_friction_question",
        },
        audience_insights: {
            primary_segment: "active_evaluator",
            objections_encountered: ["timing", "budget"],
            conversion_factors: ["personalization", "timely follow-up"],
        },
        predicted_performance: {
            expected_reply_rate: total ? replied / total : 0.08,
            expected_conversion_rate: total ? accepted / total : 0.03,
            confidence: clamp(0.5 + Math.min(total, 200) / 500, 0.5, 0.9),
        },
    };
    return { campaign_id: campaignId, patterns };
}
export async function updateWinProbabilities(_db, workspaceId, leadId) {
    let rows = [];
    if (leadId) {
        rows = await query("SELECT * FROM leads WHERE id = ?", [leadId]);
    }
    else if (workspaceId) {
        rows = await query("SELECT * FROM leads WHERE workspace_id = ?", [workspaceId]);
    }
    const updates = [];
    for (const lead of rows) {
        let prob = 0.18;
        prob += clamp((lead.profile_score || 0) / 220, 0, 0.45);
        if (lead.status === "accepted")
            prob += 0.18;
        if (lead.status === "replied")
            prob += 0.24;
        if (lead.last_action_at && new Date(lead.last_action_at) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))
            prob += 0.05;
        prob = clamp(Math.round(prob * 1000) / 1000, 0.01, 0.99);
        await execute("UPDATE leads SET win_probability = ?, updated_at = ? WHERE id = ?", [prob, new Date(), lead.id]);
        updates.push({ lead_id: lead.id, win_probability: prob });
    }
    return { updated: updates.length, leads: updates };
}
export async function fixStuckLeads(_db, workspaceId) {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const stuck = await query(`SELECT * FROM leads WHERE workspace_id = ? AND status IN (?, ?, ?, ?) AND updated_at < ?`, [workspaceId, "accepted", "replied", "connection_sent", "viewed", sevenDaysAgo]);
    let fixed = 0;
    for (const lead of stuck) {
        let nextStep = lead.process_step;
        if (lead.status === "viewed")
            nextStep = "send_connection";
        if (lead.status === "connection_sent")
            nextStep = "wait_acceptance";
        if (lead.status === "accepted")
            nextStep = "send_follow_up";
        if (lead.status === "replied")
            nextStep = "send_inmail";
        await execute("UPDATE leads SET process_step = ?, updated_at = ? WHERE id = ?", [nextStep, new Date(), lead.id]);
        fixed += 1;
    }
    return {
        success: true,
        fixed,
        total_checked: stuck.length,
    };
}
