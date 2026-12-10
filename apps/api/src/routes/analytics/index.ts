import { z } from "zod";
import { query, queryOne } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { getAnalyticsData } from "../../services/ml/index.js";
import { incrementCampaignMetric } from "../../services/increment-campaign-metric.service.js";
import { documentIdSchema } from "../../lib/ids.js";
const workspaceBody = z.object({
    workspace_id: documentIdSchema,
    timeRange: z.enum(["24h", "7d", "30d", "all"]).optional(),
    campaign_id: documentIdSchema.optional(),
    from_date: z.string().optional(),
    to_date: z.string().optional(),
});
const analyticsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/analytics/dashboard", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const analytics = await getAnalyticsData(fastify.db, body.workspace_id, {
            timeRange: body.timeRange ?? "7d",
            campaignId: body.campaign_id,
        });
        return reply.send({
            success: true,
            data: {
                timeRange: body.timeRange ?? "7d",
                ...analytics,
            },
        });
    });
    fastify.post("/api/v1/analytics/profile-views", async (request, reply) => {
        const body = workspaceBody.parse(request.body);
        const workspaceId = body.workspace_id;
        // counted in SQL: this used to load every lead row (all columns) of the workspace just to count them
        const counted = await queryOne("SELECT COUNT(*) AS total, COALESCE(SUM(last_action_at IS NOT NULL), 0) AS viewed FROM leads WHERE workspace_id = ?", [workspaceId]);
        return reply.send({
            success: true,
            data: {
                views: Number(counted?.viewed ?? 0),
                unique_profiles: Number(counted?.total ?? 0),
                from_date: body.from_date || null,
                to_date: body.to_date || null,
            },
        });
    });
    fastify.post("/api/v1/analytics/update-counts", async (request, reply) => {
        const body = z.object({ campaign_id: documentIdSchema }).parse(request.body);
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? LIMIT 1", [body.campaign_id]);
        if (!campaign) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        const c = await queryOne("SELECT COUNT(*) AS total, COALESCE(SUM(status = 'accepted'), 0) AS accepted, COALESCE(SUM(status = 'pending'), 0) AS pending, COALESCE(SUM(status = 'connection_sent'), 0) AS connection_sent FROM leads WHERE campaign_id = ?", [body.campaign_id]);
        return reply.send({
            success: true,
            updated: true,
            campaign_id: body.campaign_id,
            counts: {
                total: Number(c?.total ?? 0),
                accepted: Number(c?.accepted ?? 0),
                pending: Number(c?.pending ?? 0),
                connection_sent: Number(c?.connection_sent ?? 0),
            },
        });
    });
    fastify.post("/api/v1/analytics/increment-metric", async (request, reply) => {
        const body = z.object({
            campaign_id: documentIdSchema,
            metric_name: z.string().min(1),
            increment_by: z.number().int().optional().default(1),
            account_id: z.string().optional(),
        }).parse(request.body);
        try {
            const result = await incrementCampaignMetric(fastify.db, {
                campaign_id: body.campaign_id,
                metric_name: body.metric_name,
                increment_by: body.increment_by,
                account_id: body.account_id,
            }, fastify.log);
            return reply.send({ incremented: true, ...result });
        }
        catch (err) {
            fastify.log.error({ err }, "[analytics/increment-metric] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
};
export default analyticsRoutes;
