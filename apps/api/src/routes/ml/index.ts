import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { formatMLInsightsDashboard } from "../../services/dashboard-responses.js";
import { assessReengagementLikelihood, detectChurnRisk, detectOvercontacting, enhanceTimezoneDetection, fixStuckLeads, getAnalyticsData, getCampaignHealthAlerts, getCampaignMLSummary, getCampaignPredictions, getChurnRiskAlerts, getMLDashboardInsights, getNextBestAction, getOptimalSendTimes, getSegmentSpecificContent, getSimilarCampaignComparison, learnFromCampaign, optimizeChannelMix, optimizeSendingFrequency, predictCampaignPerformance, predictChannelPreference, predictConversionProbability, predictLeadSegment, predictOptimalSendTime, predictReplyProbability, predictWorkingHours, shouldSendNow, suggestCampaignOptimizations, suggestMessageImprovements, triggerReengagementCampaign, updateMLDashboardCache, updateWinProbabilities, } from "../../services/ml/index.js";
import { runFunnel } from "../../services/funnel/funnel.service.js";
import { CrmError } from "../../services/crm/common.js";
import { generateAIFullMessage, generateAILimitedMessage, generateMessageVariations, regenerateMessageVariations, classifyMessageIntent, extractKeyPhrases, scoreMessageQuality, } from "../../services/ai/index.js";
import { documentIdSchema } from "../../lib/ids.js";
import { deferCreditsForRoutes, isCreditsExhausted } from "../../services/ai-credits/meter.js";
const workspaceBody = z.object({
    workspace_id: documentIdSchema,
});
const campaignIdBody = z.object({
    campaign_id: documentIdSchema,
});
async function getWorkspaceId(fastify, request) {
    // Prefer the workspace the guard attached (handles header, body, query, or
    // lead_sheet_id/campaign_id FK resolution), then fall back to the header
    // (for callers that bypass the guard — none should, but be tolerant).
    return (request.workspace && request.workspace.id)
        || request.headers["x-workspace-id"]
        || null;
}
async function requireLeadWorkspace(fastify, leadId, workspaceId) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? LIMIT 1", [leadId]);
    if (!lead)
        return null;
    if (lead.workspace_id !== workspaceId)
        return null;
    return lead;
}
async function requireCampaignWorkspace(fastify, campaignId, workspaceId) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? LIMIT 1", [campaignId]);
    if (!campaign)
        return null;
    if (campaign.workspace_id !== workspaceId)
        return null;
    return campaign;
}
function parseLimit(raw, fallback, min = 1, max = 200) {
    const value = Number(raw);
    if (!Number.isFinite(value))
        return fallback;
    return Math.max(min, Math.min(max, Math.floor(value)));
}
function dayKeyUtc() {
    return new Date().toISOString().slice(0, 10);
}
function coerceMlDailyQuota(raw) {
    if (Number.isFinite(raw) && raw > 0)
        return Math.floor(raw);
    const fallback = Number(process.env.ML_DAILY_QUOTA || 1000);
    return Number.isFinite(fallback) && fallback > 0 ? Math.floor(fallback) : 1000;
}
function computeGradeFromScore(score) {
    if (score >= 80)
        return "elite";
    if (score >= 60)
        return "hot";
    if (score >= 40)
        return "warm";
    return "cold";
}
function determinePrimarySignal(rows) {
    if (!rows.length)
        return "no_signals";
    const priority = [
        "profile_viewed_our_content",
        "visited_pricing_page",
        "downloaded_resource",
        "attended_webinar",
        "replied_to_outreach",
        "engaged_with_post",
        "viewed_linkedin_profile",
    ];
    for (const type of priority) {
        const hit = rows.find((row) => row.signal_type === type && (row.signal_strength ?? 0) > 0.5);
        if (hit)
            return type;
    }
    const strongest = rows.reduce((best, row) => {
        if (!best)
            return row;
        return (row.signal_strength ?? 0) > (best.signal_strength ?? 0) ? row : best;
    }, rows[0]);
    return strongest?.signal_type || "no_signals";
}
function calculateBaseWinProbability(score) {
    if (score >= 80)
        return 0.75;
    if (score >= 60)
        return 0.55;
    if (score >= 40)
        return 0.35;
    if (score >= 20)
        return 0.2;
    return 0.1;
}
async function upsertMlTrackerForBatch(fastify, workspaceId, processedDelta) {
    const today = dayKeyUtc();
    const existing = await queryOne("SELECT * FROM ml_processing_tracker WHERE workspace_id = ? AND date = ? LIMIT 1", [workspaceId, today]);
    if (existing) {
        await execute("UPDATE ml_processing_tracker SET leads_processed = ?, updated_at = ? WHERE id = ?", [(existing.leads_processed || 0) + processedDelta, new Date(), existing.id]);
        return existing.daily_quota || coerceMlDailyQuota(existing.daily_quota || 0);
    }
    const dailyQuota = coerceMlDailyQuota(0);
    await execute("INSERT INTO ml_processing_tracker (workspace_id, date, leads_processed, daily_quota) VALUES (?, ?, ?, ?)", [workspaceId, today, processedDelta, dailyQuota]);
    return dailyQuota;
}
const mlRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // AI credits (off unless switched on): the first model call of a request is charged; the predictions fall back to their rules when none is left
    deferCreditsForRoutes(fastify, (request) => ({ action: String(request.routeOptions?.url ?? "").startsWith("/api/v1/messages/generate") ? "content.message" : "leads.analysis" }));
    fastify.get("/api/v1/analytics/ml", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await getAnalyticsData(fastify.db, workspaceId);
        return reply.send({ success: true, data });
    });
    fastify.get("/api/v1/analytics/lead-grades", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const scoreRows = await query("SELECT total_score, score_grade FROM lead_scores WHERE workspace_id = ?", [workspaceId]);
        const distribution = { elite: 0, hot: 0, warm: 0, cold: 0 };
        for (const row of scoreRows) {
            const numericScore = row.total_score ?? 0;
            const rawGrade = row.score_grade;
            const grade = rawGrade === "elite" || rawGrade === "hot" || rawGrade === "warm" || rawGrade === "cold"
                ? rawGrade
                : computeGradeFromScore(numericScore);
            distribution[grade] += 1;
        }
        return reply.send({
            success: true,
            data: {
                distribution: [
                    { grade: "elite", count: distribution.elite },
                    { grade: "hot", count: distribution.hot },
                    { grade: "warm", count: distribution.warm },
                    { grade: "cold", count: distribution.cold },
                ],
                total: scoreRows.length,
            },
        });
    });
    fastify.get("/api/v1/leads/top-scored", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        const queryParams = request.query;
        const limit = parseLimit(queryParams.limit, 20);
        const minScore = queryParams.min_score != null ? Number(queryParams.min_score) : null;
        const campaignId = queryParams.campaign_id;
        const gradeFilter = typeof queryParams.grade_filter === "string" && queryParams.grade_filter.trim()
            ? queryParams.grade_filter
                .split(",")
                .map((g) => g.trim())
                .filter((g) => g === "elite" || g === "hot" || g === "warm" || g === "cold")
            : [];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const whereConditions = ["ls.workspace_id = ?"];
        const params = [workspaceId];
        if (campaignId) {
            whereConditions.push("l.campaign_id = ?");
            params.push(campaignId);
        }
        if (Number.isFinite(minScore)) {
            whereConditions.push("COALESCE(ls.total_score, 0) >= ?");
            params.push(Number(minScore));
        }
        if (gradeFilter.length > 0) {
            const placeholders = gradeFilter.map(() => "?").join(", ");
            whereConditions.push(`ls.score_grade IN (${placeholders})`);
            params.push(...gradeFilter);
        }
        const topLeads = await query(`SELECT l.*, ls.total_score, ls.score_grade, ls.profile_score, ls.engagement_score, ls.activity_score, ls.intent_score, ls.last_scored_at, ls.updated_at
       FROM lead_scores ls
       INNER JOIN leads l ON l.id = ls.lead_id
       WHERE ${whereConditions.join(" AND ")}
       ORDER BY COALESCE(ls.total_score, 0) DESC, ls.updated_at DESC
       LIMIT ?`, [...params, limit]);
        const data = topLeads.map((row) => {
            const lead = row;
            const score = row.total_score ?? 0;
            const grade = row.score_grade ||
                computeGradeFromScore(score);
            return {
                lead_id: lead.id,
                name: lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
                headline: lead.headline || lead.title || "",
                profile_picture_url: lead.profile_picture_url || lead.profile_picture || "",
                total_score: score,
                grade,
                profile_score: row.profile_score ?? lead.profile_score ?? null,
                engagement_score: row.engagement_score ?? null,
                activity_score: row.activity_score ?? null,
                intent_score: row.intent_score ?? null,
                last_scored_at: row.last_scored_at ?? row.updated_at,
                campaign_id: lead.campaign_id || null,
                priority_tier: lead.priority_tier || "normal",
            };
        });
        return reply.send({ success: true, data, total_count: data.length });
    });
    fastify.get("/api/v1/leads/:id/score-details", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const lead = await requireLeadWorkspace(fastify, id, workspaceId);
        if (!lead) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        const score = await queryOne("SELECT * FROM lead_scores WHERE lead_id = ? LIMIT 1", [id]);
        const signals = await query("SELECT signal_type, signal_strength FROM intent_signals WHERE lead_id = ? LIMIT 20", [id]);
        const outcomes = await query("SELECT final_status FROM campaign_outcomes WHERE lead_id = ? LIMIT 20", [id]);
        const primarySignal = determinePrimarySignal(signals);
        const totalScore = score?.total_score ?? 0;
        const fallbackIntent = signals.length > 3 || outcomes.some((o) => String(o.final_status).toLowerCase().includes("reply"))
            ? "high"
            : signals.length > 0 || totalScore >= 60
                ? "medium"
                : "low";
        const winProbability = Number((lead.win_probability ?? calculateBaseWinProbability(totalScore)).toFixed(2));
        const recommendations = [];
        if (totalScore < 40) {
            recommendations.push("Improve personalization and profile relevance before high-volume outreach.");
        }
        if (!signals.length) {
            recommendations.push("No intent signals detected; prioritize awareness-style first touch.");
        }
        if (lead.needs_ml_analysis) {
            recommendations.push("Run profile analysis to refresh intent and timing recommendations.");
        }
        if (!recommendations.length) {
            recommendations.push("Continue current outreach cadence and monitor reply quality.");
        }
        return reply.send({
            success: true,
            data: {
                lead_id: id,
                profile_score: score?.profile_score ?? lead.profile_score ?? null,
                phase1_score: null,
                total_score: totalScore,
                score_grade: score?.score_grade ||
                    computeGradeFromScore(totalScore),
                engagement_score: score?.engagement_score ?? null,
                activity_score: score?.activity_score ?? null,
                intent_score: score?.intent_score ?? null,
                ml_intent_level: score?.ml_intent_level || fallbackIntent,
                primary_signal: score?.primary_signal || primarySignal,
                win_probability: winProbability,
                recommendations,
                signals_detected: signals.length,
                outcomes_tracked: outcomes.length,
                last_analysis_at: lead.last_analysis_at || null,
                needs_ml_analysis: lead.needs_ml_analysis || false,
                status: lead.status,
                process_step: lead.process_step,
            },
        });
    });
    fastify.get("/api/v1/leads/:id/next-action", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const lead = await requireLeadWorkspace(fastify, id, workspaceId);
        if (!lead) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        const result = await getNextBestAction(fastify.db, workspaceId, id);
        if (!result) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data: result });
    });
    fastify.get("/api/v1/campaigns/:id/ml-summary", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const data = await getCampaignMLSummary(fastify.db, workspaceId, id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.get("/api/v1/campaigns/:id/predictions", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const data = await getCampaignPredictions(fastify.db, workspaceId, id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    // Retired fake funnel (it counted a status that is never set and invented a forecast). It now answers with the real
    // funnel numbers of the funnel service; the screen to use is POST /api/v1/funnel and the Funnel tab of the campaign.
    fastify.get("/api/v1/campaigns/:id/funnel", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const ctx = { workspaceId: request.workspace?.id ?? workspaceId, userId: request.auth?.userId, role: request.workspace?.role ?? "viewer" };
        try {
            const funnel = await runFunnel(ctx, { scope: { campaign_id: id } });
            const tracked = funnel.stages.filter((s) => s.tracked);
            const total = funnel.meta.total_leads;
            return reply.send({
                success: true,
                data: {
                    campaign_id: id,
                    deprecated: true,
                    replacement: "POST /api/v1/funnel",
                    funnel_stages: tracked.map((s) => ({ stage: s.key, count: s.reached, rate: total ? s.reached / total : null, quality: s.quality })),
                    not_tracked_yet: funnel.stages.filter((s) => !s.tracked).map((s) => s.key),
                    biggest_leak: funnel.insights[0] ?? null,
                },
            });
        }
        catch (err) {
            if (err instanceof CrmError) {
                return reply.code(err.status).send({ success: false, error: err.message });
            }
            throw err;
        }
    });
    fastify.get("/api/v1/campaigns/:id/similar", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const data = await getSimilarCampaignComparison(fastify.db, workspaceId, id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.get("/api/v1/campaigns/:id/health", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const { id } = request.params;
        const data = await getCampaignHealthAlerts(fastify.db, workspaceId, id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.get("/api/v1/analytics/churn", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await getChurnRiskAlerts(fastify.db, workspaceId);
        return reply.send({ success: true, data });
    });
    fastify.get("/api/v1/analytics/send-times", async (request, reply) => {
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await getOptimalSendTimes(fastify.db, workspaceId);
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/predict/campaign", async (request, reply) => {
        const body = campaignIdBody.parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictCampaignPerformance(fastify.db, workspaceId, body.campaign_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/predict/reply", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
            message_type: z.enum(["connection", "follow_up", "inmail"]).optional(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictReplyProbability(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/predict/conversion", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictConversionProbability(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/predict/send-time", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
            action_type: z.string().optional(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictOptimalSendTime(fastify.db, workspaceId, body.lead_id, body.action_type);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/predict/working-hours", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictWorkingHours(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({
            success: true,
            data: {
                lead_id: body.lead_id,
                predicted_timezone: data.working_hours.timezone,
                working_hours: { from: data.working_hours.start, to: data.working_hours.end },
                confidence: data.confidence,
            },
        });
    });
    fastify.post("/api/v1/ml/predict/segment", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictLeadSegment(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data: { lead_id: body.lead_id, ...data } });
    });
    fastify.post("/api/v1/ml/predict/channel", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await predictChannelPreference(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data: { lead_id: body.lead_id, ...data } });
    });
    fastify.post("/api/v1/ml/should-send", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
            action_type: z.enum(["connection", "follow_up", "inmail"]).optional(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await shouldSendNow(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({
            success: true,
            data: {
                lead_id: body.lead_id,
                should_send: data.decision === "send_now",
                reason: data.reason,
                confidence: data.confidence,
                scheduled_time: data.scheduled_time,
            },
        });
    });
    fastify.post("/api/v1/ml/optimize/channels", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const data = await optimizeChannelMix(fastify.db, body.workspace_id);
        return reply.send({
            success: true,
            data: {
                workspace_id: body.workspace_id,
                recommended_mix: {
                    linkedin: Math.round(data.optimal_mix.linkedin * 100),
                    inmail: Math.round(data.optimal_mix.inmail * 100),
                    email: Math.round(data.optimal_mix.email * 100),
                },
                confidence: 0.65,
                reasoning: data.reasoning,
                expected_improvement: data.expected_improvement,
            },
        });
    });
    fastify.post("/api/v1/ml/optimize/frequency", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const data = await optimizeSendingFrequency(fastify.db, body.workspace_id);
        return reply.send({
            success: true,
            data: {
                workspace_id: body.workspace_id,
                recommended_daily_limit: data.recommended_daily_limit,
                recommended_weekly_limit: data.recommended_weekly_limit,
                confidence: data.confidence,
                optimal_frequency: data.optimal_frequency,
            },
        });
    });
    fastify.post("/api/v1/ml/suggest/campaign", async (request, reply) => {
        const body = campaignIdBody.parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await suggestCampaignOptimizations(fastify.db, workspaceId, body.campaign_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/suggest/message", async (request, reply) => {
        const body = z.object({
            message_text: z.string().min(1),
            channel: z.enum(["linkedin", "inmail", "email"]).optional(),
        }).parse(request.body);
        const data = suggestMessageImprovements(body.message_text, body.channel);
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/reengage/score", async (request, reply) => {
        const body = z.object({
            // Appwrite IDs are alphanumeric (not UUIDs) — allow any non-empty string
            lead_ids: z.array(z.string().min(1)).min(1).max(200),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await assessReengagementLikelihood(fastify.db, workspaceId, body.lead_ids);
        // Single-lead: return V1-compatible flat shape
        // Batch (2+ leads): return { scores: [...] } wrapper
        if (body.lead_ids.length === 1 && data.scores.length === 1) {
            const s = data.scores[0];
            return reply.send({
                success: true,
                reengagement_likelihood: s.reengagement_likelihood,
                confidence: s.confidence,
                reasoning: s.reasoning,
                factors: s.factors,
                recommended_approach: s.recommended_approach,
            });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/segment-content", async (request, reply) => {
        const body = z.object({
            segment: z.string().min(1),
        }).parse(request.body);
        const data = getSegmentSpecificContent(body.segment);
        return reply.send({ success: true, data: { segment: body.segment, ...data } });
    });
    fastify.post("/api/v1/ml/dashboard/insights", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const raw = await getMLDashboardInsights(fastify.db, body.workspace_id);
        return reply.send({ success: true, ...formatMLInsightsDashboard(raw), insights: raw });
    });
    fastify.post("/api/v1/admin/leads/fix-stuck", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const data = await fixStuckLeads(fastify.db, body.workspace_id);
        return reply.send(data);
    });
    fastify.post("/api/v1/messages/generate/full", async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            campaign_id: z.string().uuid(),
            message_type: z.string().optional(),
            personalization_level: z.string().optional(),
            channel: z.enum(["linkedin", "inmail", "email"]).optional(),
        })
            .parse(request.body);
        try {
            const message = await generateAIFullMessage(fastify.db, {
                lead_id: body.lead_id,
                campaign_id: body.campaign_id,
                message_type: body.message_type,
                personalization_level: body.personalization_level,
            }, request.log);
            return reply.send({
                success: true,
                data: { message, channel: body.channel || "linkedin" },
            });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Generation failed";
            const code = msg === "Lead not found" ? 404 : 500;
            return reply.code(code).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/messages/generate/limited", async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            campaign_id: z.string().uuid(),
            message_type: z.string().optional(),
            available_data: z.object({
                first_name: z.string().optional(),
                company: z.string().optional(),
                title: z.string().optional(),
                industry: z.string().optional(),
            }),
        })
            .parse(request.body);
        try {
            const message = await generateAILimitedMessage(fastify.db, body);
            return reply.send({ success: true, data: { message } });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Generation failed";
            return reply.code(500).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/messages/variations", async (request, reply) => {
        const body = z
            .object({
            campaign_id: z.string().uuid(),
            lead_id: z.string().uuid().optional(),
            count: z.number().int().min(1).max(5).optional().default(3),
            message_type: z.string().optional(),
            message: z.string().optional(),
        })
            .parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        try {
            const data = await generateMessageVariations(fastify.db, {
                workspace_id: workspaceId,
                campaign_id: body.campaign_id,
                lead_id: body.lead_id,
                count: body.count,
                message_type: body.message_type,
            });
            return reply.send({ success: true, data });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Variation generation failed";
            return reply.code(503).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/messages/variations/regenerate", async (request, reply) => {
        const body = z
            .object({
            campaign_id: z.string().uuid(),
            lead_id: z.string().uuid().optional(),
            reason: z.string().min(1),
            count: z.number().int().min(1).max(5).optional().default(3),
            message_type: z.string().optional(),
            original_message: z.string().optional(),
        })
            .parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        try {
            const data = await regenerateMessageVariations(fastify.db, {
                workspace_id: workspaceId,
                campaign_id: body.campaign_id,
                lead_id: body.lead_id,
                reason: body.reason,
                count: body.count,
                message_type: body.message_type,
            });
            return reply.send({ success: true, data });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Regeneration failed";
            return reply.code(503).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/messages/classify", async (request, reply) => {
        const body = z
            .object({
            message: z.string().min(1),
            sender_name: z.string().optional(),
            message_id: z.string().optional(),
        })
            .parse(request.body);
        try {
            const data = await classifyMessageIntent({
                message: body.message,
                sender_name: body.sender_name,
            });
            return reply.send({ success: true, data });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Classification failed";
            return reply.code(503).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/messages/key-phrases", async (request, reply) => {
        const body = z
            .object({
            text: z.string().min(1).optional(),
            message: z.string().min(1).optional(),
            message_id: z.string().optional(),
            lead_id: z.string().uuid().optional(),
            analysis_type: z.string().optional(),
            sender_name: z.string().optional(),
        })
            .parse(request.body);
        const messageText = body.message ?? body.text;
        if (!messageText) {
            return reply.code(400).send({ success: false, error: "message or text is required" });
        }
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        try {
            const data = await extractKeyPhrases(fastify.db, {
                workspace_id: workspaceId,
                message: messageText,
                message_id: body.message_id,
                lead_id: body.lead_id,
                analysis_type: body.analysis_type,
                sender_name: body.sender_name,
            });
            return reply.send({ success: true, data });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Extraction failed";
            return reply.code(503).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/messages/score", async (request, reply) => {
        const body = z
            .object({
            message: z.string().min(1),
            channel: z.enum(["linkedin", "inmail", "email"]).optional(),
            benchmark_type: z.string().optional(),
            campaign_id: z.string().uuid().optional(),
        })
            .parse(request.body);
        try {
            const data = await scoreMessageQuality(fastify.db, {
                message: body.message,
                channel: body.channel,
                benchmark_type: body.benchmark_type,
                campaign_id: body.campaign_id,
            });
            return reply.send({ success: true, data });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const msg = err instanceof Error ? err.message : "Scoring failed";
            return reply.code(503).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/ml/jobs/update-dashboard-cache", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const data = await updateMLDashboardCache(fastify.db, body.workspace_id);
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/jobs/detect-churn-risk", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await detectChurnRisk(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, lead_id: body.lead_id, ...data });
    });
    fastify.post("/api/v1/ml/jobs/detect-overcontacting", async (request, reply) => {
        const body = z.object({
            lead_id: z.string().uuid(),
            days_window: z.number().int().min(7).max(180).optional().default(30),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await detectOvercontacting(fastify.db, workspaceId, body.lead_id, body.days_window);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/jobs/learn-from-campaign", async (request, reply) => {
        const body = campaignIdBody.parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await learnFromCampaign(fastify.db, workspaceId, body.campaign_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/jobs/update-win-probabilities", async (request, reply) => {
        const body = z
            .object({
            workspace_id: z.string().uuid().optional(),
            lead_id: z.string().uuid().optional(),
        })
            .parse(request.body || {});
        const workspaceId = body.workspace_id || request.headers["x-workspace-id"];
        if (!workspaceId && !body.lead_id) {
            return reply.code(400).send({ success: false, error: "workspace_id or lead_id is required" });
        }
        const data = await updateWinProbabilities(fastify.db, workspaceId, body.lead_id);
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/reengage/trigger", async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            campaign_id: z.string().uuid().optional(),
        })
            .parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await triggerReengagementCampaign(fastify.db, workspaceId, body.lead_id, body.campaign_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/ml/predict/timezone", async (request, reply) => {
        const body = z.object({ lead_id: z.string().uuid() }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const data = await enhanceTimezoneDetection(fastify.db, workspaceId, body.lead_id);
        if (!data) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        return reply.send({ success: true, data });
    });
    fastify.post("/api/v1/leads/analyze-batch", async (request, reply) => {
        const body = z.object({
            lead_ids: z.array(z.string().uuid()),
            force_refresh: z.boolean().optional().default(false),
        }).parse(request.body);
        const workspaceId = await getWorkspaceId(fastify, request);
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const leadPlaceholders = body.lead_ids.map(() => "?").join(", ");
        const validLeads = await query(`SELECT id FROM leads WHERE workspace_id = ? AND id IN (${leadPlaceholders})`, [workspaceId, ...body.lead_ids]);
        const validLeadIds = validLeads.map((lead) => lead.id);
        const invalidLeadIds = body.lead_ids.filter((id) => !validLeadIds.includes(id));
        const tracker = await queryOne("SELECT * FROM ml_processing_tracker WHERE workspace_id = ? AND date = ? LIMIT 1", [workspaceId, dayKeyUtc()]);
        const leadsProcessedToday = tracker?.leads_processed || 0;
        const dailyQuota = coerceMlDailyQuota(tracker?.daily_quota || 0);
        const quotaRemaining = Math.max(0, dailyQuota - leadsProcessedToday);
        if (quotaRemaining <= 0) {
            return reply.code(429).send({
                success: false,
                reason: "daily_quota_exceeded",
                data: {
                    queued: 0,
                    failed: 0,
                    requested: body.lead_ids.length,
                    invalid_lead_ids: invalidLeadIds,
                    quota_used: leadsProcessedToday,
                    quota_limit: dailyQuota,
                },
            });
        }
        const leadIdsToQueue = validLeadIds.slice(0, quotaRemaining);
        const skippedByQuota = validLeadIds.slice(quotaRemaining);
        let queued = 0;
        let failed = 0;
        const results = [];
        const batchJobId = `analyze-batch-${workspaceId}-${Date.now()}`;
        try {
            await fastify.queues.profileAnalysis.add("analyze-lead-profile-batch", {
                lead_ids: leadIdsToQueue,
                workspace_id: workspaceId,
                force_refresh: body.force_refresh,
            }, {
                jobId: batchJobId,
                removeOnComplete: true,
            });
            queued = leadIdsToQueue.length;
            for (const leadId of leadIdsToQueue) {
                results.push({ lead_id: leadId, queued: true });
            }
        }
        catch (error) {
            failed = leadIdsToQueue.length;
            for (const leadId of leadIdsToQueue) {
                results.push({ lead_id: leadId, queued: false, error: String(error) });
            }
        }
        if (queued > 0) {
            await upsertMlTrackerForBatch(fastify, workspaceId, queued);
        }
        return reply.send({
            success: true,
            data: {
                analyzed: 0,
                queued,
                failed,
                requested: body.lead_ids.length,
                invalid_lead_ids: invalidLeadIds,
                skipped_quota_lead_ids: skippedByQuota,
                quota_used: leadsProcessedToday + queued,
                quota_remaining: Math.max(0, dailyQuota - (leadsProcessedToday + queued)),
                results,
            },
        });
    });
    fastify.post("/api/v1/leads/score-batch", async (request, reply) => {
        const body = z.object({
            lead_ids: z.array(z.string().uuid()),
        }).parse(request.body);
        const workspaceId = await getWorkspaceId(fastify, request);
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing x-workspace-id" });
        }
        const leadPlaceholders = body.lead_ids.map(() => "?").join(", ");
        const rows = await query(`SELECT id, assigned_account_id FROM leads WHERE workspace_id = ? AND id IN (${leadPlaceholders})`, [workspaceId, ...body.lead_ids]);
        const validLeadIds = rows.map((row) => row.id);
        const invalidLeadIds = body.lead_ids.filter((id) => !validLeadIds.includes(id));
        let queued = 0;
        let failed = 0;
        const leadIds = rows.map((row) => row.id);
        const accountId = rows.find((row) => row.assigned_account_id)?.assigned_account_id || undefined;
        try {
            await fastify.queues.actionScoreLead.add("action:batch-score-leads", {
                lead_ids: leadIds,
                workspace_id: workspaceId,
                account_id: accountId,
            }, {
                jobId: `score-batch-${workspaceId}-${Date.now()}`,
                removeOnComplete: true,
            });
            queued = leadIds.length;
        }
        catch {
            failed = leadIds.length;
        }
        return reply.send({
            success: true,
            data: {
                scored: 0,
                queued,
                failed,
                requested: body.lead_ids.length,
                invalid_lead_ids: invalidLeadIds,
            },
        });
    });
};
export default mlRoutes;
