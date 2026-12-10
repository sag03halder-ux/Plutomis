import { query, queryOne, execute } from "@plutomis/db";
import { aiGoalStartProblems, followUpStepProblem } from "../../lib/campaign-validation.js";
import { AI_GOAL_REQUIRED_CODE, AI_GOAL_REQUIRED_MESSAGE } from "../../lib/sop-follow-up.js";
import { CampaignValidationError } from "../../lib/campaign-config.js";
import { violationBody } from "../../lib/limits-zod.js";
import { HttpError } from "../../lib/errors.js";
import { CampaignService } from "../../services/campaign.service.js";
import { importLeadsToCampaign } from "../../services/import-leads-to-campaign.service.js";
import { assessReengagementLikelihood } from "../../services/ml/index.js";
import { updateCampaignLeadCounts } from "../../services/update-campaign-lead-counts.service.js";
import { formatCampaignForLegacy } from "../../lib/format-campaign.js";
import { captureCampaignCreated } from "../../lib/posthog-capture.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { withRealCampaignLeadCounts } from "../../services/campaign-lead-counts.service.js";
import { buildCampaignOverview, buildStuckLeads } from "../../services/campaign-overview.service.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function resolveWorkspaceId(request) {
    return (request.workspace?.id ||
        request.headers["x-workspace-id"] ||
        request.query?.workspace_id);
}
async function cascadeDeleteCampaign(fastify, request, reply, id, workspaceId) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    if (!campaign) {
        reply.code(404).send({
            success: false,
            error: { code: "not_found", message: "Campaign not found" },
        });
        return;
    }
    const countRow = await queryOne("SELECT COUNT(*) as count FROM leads WHERE campaign_id = ?", [id]);
    const leadCount = Number(countRow?.count ?? campaign.total_leads ?? 0);
    const metricsRow = await queryOne("SELECT COUNT(*) as count FROM campaign_daily_metrics WHERE campaign_id = ?", [id]);
    const hasMetrics = Number(metricsRow?.count ?? 0) > 0;
    void (async () => {
        const BATCH_SIZE = 50;
        const DELAY_BETWEEN_BATCHES = 1000;
        try {
            for (;;) {
                const batch = await query("SELECT id FROM leads WHERE campaign_id = ? LIMIT ?", [id, BATCH_SIZE]);
                if (!batch.length)
                    break;
                for (const lead of batch) {
                    try {
                        await execute("DELETE FROM leads WHERE id = ?", [lead.id]);
                    }
                    catch (err) {
                        request.log.error({ err, leadId: lead.id }, "[DELETE_CAMPAIGN] Failed to delete lead");
                    }
                }
                if (batch.length === BATCH_SIZE) {
                    await sleep(DELAY_BETWEEN_BATCHES);
                }
            }
            if (hasMetrics) {
                try {
                    await execute("DELETE FROM campaign_daily_metrics WHERE campaign_id = ?", [id]);
                }
                catch (err) {
                    request.log.error({ err }, "[DELETE_CAMPAIGN] Failed to delete metrics");
                }
            }
            await execute("DELETE FROM campaigns WHERE id = ?", [id]);
            request.log.info({ campaignId: id }, "[DELETE_CAMPAIGN] Campaign deleted successfully");
        }
        catch (err) {
            request.log.error({ err, campaignId: id }, "[DELETE_CAMPAIGN] Background cascade delete failed");
        }
    })();
    reply.send({
        success: true,
        campaign_name: campaign.name,
        leads_to_delete: leadCount,
        has_metrics: hasMetrics,
        message: `Deleting campaign "${campaign.name}" with ${leadCount} lead(s) in the background.`,
    });
}
export default async function campaignRoutes(fastify) {
    // A foreign or missing account / sheet / campaign id in the request answers the same 404 from the guard.
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    const campaignService = new CampaignService(fastify.db);
    /**
     * GET /api/v1/campaigns
     * Fetch all campaigns in the active workspace
     */
    fastify.get("/api/v1/campaigns", async (request, reply) => {
        const workspaceId = request.query.workspace_id || request.workspace?.id;
        if (!workspaceId) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "Missing workspace_id" } });
            return;
        }
        const items = await withRealCampaignLeadCounts(workspaceId, (await campaignService.getCampaigns(workspaceId)) as any[], request.log);
        reply.send({ success: true, data: items.map((item) => formatCampaignForLegacy(item)) });
    });
    /**
     * GET /api/v1/campaigns/overview
     * What the Campaigns list shows beyond the counters on the campaign row, one entry per campaign of the workspace:
     * lead counts by status (progress), sends today, the newest send, the senders, and reason chips (why it is not sending).
     * Read only.
     */
    fastify.get("/api/v1/campaigns/overview", async (request, reply) => {
        const workspaceId = request.workspace?.id || request.query.workspace_id;
        if (!workspaceId) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "Missing workspace_id" } });
            return;
        }
        reply.send({ success: true, data: await buildCampaignOverview(workspaceId) });
    });
    /**
     * GET /api/v1/campaigns/:id/stuck
     * Leads of the campaign that sat in a status too long (invite not accepted for 14 days, accepted but not messaged for 3,
     * failed, profile view stuck), with counts and up to 3 sample leads per rule. 404 for a missing or foreign campaign.
     */
    fastify.get("/api/v1/campaigns/:id/stuck", async (request, reply) => {
        const { id } = request.params;
        const data = await buildStuckLeads(request.workspace.id, id);
        if (!data) {
            reply.code(404).send({ success: false, error: { code: "not_found", message: "Campaign not found" } });
            return;
        }
        reply.send({ success: true, data });
    });
    /**
     * GET /api/v1/campaigns/:id
     * Fetch single campaign by ID
     */
    fastify.get("/api/v1/campaigns/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace.id;
        const item = await campaignService.getCampaignById(workspaceId, id);
        if (!item) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Campaign not found" },
            });
            return;
        }
        const [real] = await withRealCampaignLeadCounts(workspaceId, [item as any], request.log);
        reply.send({ success: true, data: formatCampaignForLegacy(real) });
    });
    /**
     * POST /api/v1/campaigns
     * Create a new campaign
     */
    fastify.post("/api/v1/campaigns", async (request, reply) => {
        const workspaceId = request.workspace.id;
        const payload = request.body || {};
        if (!payload.name) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Campaign name is required" },
            });
            return;
        }
        try {
            const item = await campaignService.createCampaign(workspaceId, payload);
            captureCampaignCreated(fastify, request, { campaign_id: item.id, workspace_id: workspaceId });
            reply.code(201).send({ success: true, data: formatCampaignForLegacy(item) });
        }
        catch (err) {
            if (err instanceof CampaignValidationError) {
                reply.code(400).send(violationBody(err.violations));
                return;
            }
            const message = err instanceof Error ? err.message : "Failed to create campaign";
            request.log.error({ err }, "[campaigns] create failed");
            reply.code(500).send({
                success: false,
                error: { code: "internal_error", message },
            });
        }
    });
    /**
     * PUT /api/v1/campaigns/:id
     * Update campaign details
     */
    fastify.put("/api/v1/campaigns/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.query.workspace_id || request.workspace?.id;
        const payload = request.body;
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace context" },
            });
            return;
        }
        try {
            // Starting (or resuming) a campaign whose Follow-up step is on with no message written would
            // park every accepted lead forever. Refuse it, with the reason. A campaign that is already
            // active is not touched.
            if (payload && String(payload.status) === "active") {
                const current = await campaignService.getCampaignById(workspaceId, id);
                if (current && current.status !== "active") {
                    const problem = followUpStepProblem(payload.flowSettings ?? payload.flow_settings ?? current.flow_settings, payload.followUpMessages ?? payload.follow_up_messages ?? current.follow_up_messages);
                    if (problem) {
                        reply.code(400).send({ success: false, error: { code: "follow_up_empty", message: problem } });
                        return;
                    }
                    // a follow-up written by AI needs its Goal before the campaign can start or resume (a running campaign is never touched)
                    const needGoal = aiGoalStartProblems(current, payload);
                    if (needGoal.length > 0) {
                        reply.code(400).send({ success: false, error: { code: AI_GOAL_REQUIRED_CODE, message: `${AI_GOAL_REQUIRED_MESSAGE} Missing on: ${needGoal.map((n) => `${n.channel === "email" ? "email" : "LinkedIn"} follow-up ${n.step}`).join(", ")}.` }, steps: needGoal });
                        return;
                    }
                }
            }
            const item = await campaignService.updateCampaign(workspaceId, id, payload);
            reply.send({ success: true, data: formatCampaignForLegacy(item) });
        }
        catch (err) {
            if (err instanceof CampaignValidationError) {
                reply.code(400).send(violationBody(err.violations));
                return;
            }
            // A missing campaign is the only 404. Anything else (a database or
            // code error) is logged and answered as a 500 with a fixed message, never the raw error text.
            if (err instanceof HttpError && err.statusCode === 404) {
                reply.code(404).send({ success: false, error: { code: "not_found", message: "Campaign not found" } });
                return;
            }
            request.log.error({ err, campaign_id: id }, "[campaigns] update failed");
            reply.code(500).send({ success: false, error: { code: "internal_error", message: "Failed to update campaign" } });
        }
    });
    /**
     * DELETE /api/v1/campaigns/:id/cascade
     * Legacy-compatible cascade delete (used by deleteCampaignWithLeads).
     */
    fastify.delete("/api/v1/campaigns/:id/cascade", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = resolveWorkspaceId(request);
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace context" },
            });
            return;
        }
        await cascadeDeleteCampaign(fastify, request, reply, id, workspaceId);
    });
    /**
     * DELETE /api/v1/campaigns/:id
     * Delete campaign. Supports cascade=true to delete all associated leads and metrics.
     */
    fastify.delete("/api/v1/campaigns/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace.id;
        const cascade = request.query["cascade"] === "true";
        if (!cascade) {
            const success = await campaignService.deleteCampaign(workspaceId, id);
            if (!success) {
                reply.code(404).send({
                    success: false,
                    error: { code: "not_found", message: "Campaign not found" },
                });
                return;
            }
            reply.send({ success: true });
            return;
        }
        await cascadeDeleteCampaign(fastify, request, reply, id, workspaceId);
    });
    /**
     * POST /api/v1/campaigns/:id/import-leads
     * Import leads from search results into a campaign
     */
    fastify.post("/api/v1/campaigns/:id/import-leads", async (request, reply) => {
        const { id: campaign_id } = request.params;
        const workspaceId = request.workspace.id;
        const payload = request.body;
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaign_id, workspaceId]);
        if (!campaign) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Campaign not found" },
            });
            return;
        }
        if (!payload?.leads?.length) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "leads array is required and must be non-empty" },
            });
            return;
        }
        const result = await importLeadsToCampaign(fastify.db, { campaign_id, leads: payload.leads }, fastify.log);
        reply.send(result);
    });
    /**
     * POST /api/v1/campaigns/update-lead-counts
     * Update total_leads count for all campaigns in the workspace
     */
    fastify.post("/api/v1/campaigns/update-lead-counts", async (request, reply) => {
        const workspaceId = request.workspace.id;
        const campaignsUpdated = await updateCampaignLeadCounts(fastify.db, workspaceId);
        reply.send({
            success: true,
            message: `Updated lead counts for ${campaignsUpdated} campaigns`,
            campaigns_updated: campaignsUpdated,
        });
    });
    /**
     * POST /api/v1/campaigns/reengagement/list
     * List campaigns with leads that have high reengagement potential
     */
    fastify.post("/api/v1/campaigns/reengagement/list", async (request, reply) => {
        const workspaceId = request.workspace.id;
        const body = request.body || {};
        const minScore = typeof body.min_score === "number" ? body.min_score : 0.3;
        const workspaceCampaigns = await query("SELECT * FROM campaigns WHERE workspace_id = ? AND status = 'active'", [workspaceId]);
        const campaignReengagement = [];
        for (const campaign of workspaceCampaigns) {
            const campaignLeads = await query("SELECT id FROM leads WHERE campaign_id = ? AND workspace_id = ? LIMIT 200", [campaign.id, workspaceId]);
            if (campaignLeads.length === 0)
                continue;
            const leadIds = campaignLeads.map((l) => l.id);
            const assessment = await assessReengagementLikelihood(fastify.db, workspaceId, leadIds);
            const highPriorityLeads = assessment.scores.filter((s) => s.reengagement_likelihood === "high" || s.reengagement_likelihood === "medium");
            if (highPriorityLeads.length > 0) {
                campaignReengagement.push({
                    campaign_id: campaign.id,
                    campaign_name: campaign.name,
                    total_leads: campaignLeads.length,
                    reengagement_candidates: highPriorityLeads.length,
                    high_priority: highPriorityLeads.filter((s) => s.reengagement_likelihood === "high").length,
                    medium_priority: highPriorityLeads.filter((s) => s.reengagement_likelihood === "medium").length,
                    recommended_action: "trigger_reengagement_campaign",
                });
            }
        }
        const sorted = campaignReengagement.sort((a, b) => b.high_priority - a.high_priority);
        return reply.send({
            success: true,
            campaigns: sorted,
            total: sorted.length,
        });
    });
}
