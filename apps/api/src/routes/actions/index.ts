import { query, queryOne } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { getCampaignHealthAlerts, getChurnRiskAlerts, getMLDashboardInsights, getAnalyticsData, } from "../../services/ml/index.js";
import { buildOptimalTimingDashboard, enrichChurnLeadsForDashboard, formatMLInsightsDashboard, } from "../../services/dashboard-responses.js";
import { listEmailAccounts } from "../../services/list-email-accounts.service.js";
function computeGradeFromScore(score) {
    if (score >= 80)
        return "elite";
    if (score >= 60)
        return "hot";
    if (score >= 40)
        return "warm";
    return "cold";
}
function getLeadGradeDistributionFromScores(scoreRows, totalLeads) {
    const distribution = { elite: 0, hot: 0, warm: 0, cold: 0 };
    for (const row of scoreRows) {
        const numericScore = row.total_score ?? 0;
        const rawGrade = row.score_grade;
        const grade = rawGrade === "elite" || rawGrade === "hot" || rawGrade === "warm" || rawGrade === "cold"
            ? rawGrade
            : computeGradeFromScore(numericScore);
        distribution[grade] += 1;
    }
    return {
        distribution: [
            { grade: "elite", count: distribution.elite },
            { grade: "hot", count: distribution.hot },
            { grade: "warm", count: distribution.warm },
            { grade: "cold", count: distribution.cold },
        ],
        total_leads: totalLeads,
    };
}
const actionsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/actions/:name", async (request, reply) => {
        const { name } = request.params;
        const payload = request.body || {};
        const workspaceId = payload.workspace_id || request.headers["x-workspace-id"];
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing workspace_id" });
        }
        switch (name) {
            case "getCampaignHealthAlerts": {
                const workspaceCampaigns = await query("SELECT id, name, status FROM campaigns WHERE workspace_id = ? AND status = ?", [workspaceId, "active"]);
                const allAlerts = [];
                let healthyCount = 0, warningCount = 0, criticalCount = 0;
                for (const campaign of workspaceCampaigns) {
                    const result = await getCampaignHealthAlerts(fastify.db, workspaceId, campaign.id);
                    if (!result)
                        continue;
                    const { health_score, alerts: cAlerts } = result;
                    if (cAlerts?.length) {
                        allAlerts.push(...cAlerts.map((a, i) => ({
                            id: `${campaign.id}-${i}`,
                            campaignName: campaign.name,
                            alertType: a,
                            severity: health_score < 40 ? "high" : health_score < 70 ? "medium" : "low",
                            currentRate: health_score,
                            previousRate: health_score,
                            change: 0,
                            recommendedAction: health_score < 40 ? "Review campaign settings" : "Monitor closely",
                        })));
                    }
                    if (health_score >= 70)
                        healthyCount++;
                    else if (health_score >= 40)
                        warningCount++;
                    else
                        criticalCount++;
                }
                return reply.send({
                    success: true,
                    alerts: allAlerts,
                    summary: { healthy: healthyCount, warning: warningCount, critical: criticalCount },
                });
            }
            case "getChurnRiskAlerts": {
                const result = await getChurnRiskAlerts(fastify.db, workspaceId);
                const leads = await enrichChurnLeadsForDashboard(fastify.db, result.alerts);
                return reply.send({
                    success: true,
                    alerts: result.alerts,
                    leads,
                    total_at_risk: result.total_at_risk,
                });
            }
            case "getOptimalSendTimes": {
                const campaignId = typeof payload.campaign_id === "string" ? payload.campaign_id : undefined;
                const timing = await buildOptimalTimingDashboard(fastify.db, workspaceId, campaignId);
                return reply.send({ success: true, ...timing });
            }
            case "getLeadGradeDistribution": {
                const scoreRows = await query("SELECT total_score, score_grade FROM lead_scores WHERE workspace_id = ?", [workspaceId]);
                const leadCount = await queryOne("SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ?", [workspaceId]);
                const result = getLeadGradeDistributionFromScores(scoreRows, Number(leadCount?.n ?? 0));
                return reply.send({
                    success: true,
                    distribution: result.distribution,
                    total_leads: result.total_leads,
                });
            }
            case "getMLDashboardInsights": {
                const result = await getMLDashboardInsights(fastify.db, workspaceId);
                const formatted = formatMLInsightsDashboard(result);
                return reply.send({ success: true, ...formatted, insights: result });
            }
            case "getAnalyticsData": {
                const timeRange = payload.timeRange || "7d";
                const campaignId = typeof payload.campaign_id === "string" ? payload.campaign_id : undefined;
                const result = await getAnalyticsData(fastify.db, workspaceId, {
                    timeRange,
                    campaignId,
                });
                return reply.send({
                    success: true,
                    timeRange,
                    ...result,
                });
            }
            case "listEmailAccounts": {
                const result = await listEmailAccounts(fastify.db, { workspace_id: workspaceId }, fastify.log);
                return reply.send(result);
            }
            default:
                fastify.log.warn({ action: name }, "Action endpoint called but not implemented");
                return reply.code(501).send({
                    success: false,
                    error: `Action "${name}" not yet implemented on Fastify`,
                    action: name,
                });
        }
    });
    fastify.get("/api/v1/actions/:name", async (request, reply) => {
        const { name } = request.params;
        fastify.log.warn({ action: name }, "Action endpoint called but not implemented");
        return reply.code(501).send({
            success: false,
            error: `Action "${name}" not yet implemented on Fastify`,
            action: name,
        });
    });
};
export default actionsRoutes;
