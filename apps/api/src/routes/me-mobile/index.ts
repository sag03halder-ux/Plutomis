/**
 * /api/v1/me/mobile: small read only endpoints for the mobile app (badge counts and home screen widgets).
 *
 *   GET /api/v1/me/mobile/summary   { unread_notifications, needs_you, drafts_waiting, plans_waiting, actions_to_approve, replies_today, next_meeting }
 *                                   Names and counts only, for the caller in the workspace of the x-workspace-id header.
 */
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { getMobileSummary } from "../../services/mobile/summary.service.js";

export default async function meMobileRoutes(fastify: any) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/me/mobile/summary", async (request: any, reply: any) => {
        const data = await getMobileSummary({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
        reply.header("Cache-Control", "private, max-age=10");
        return reply.send({ success: true, data });
    });
}
