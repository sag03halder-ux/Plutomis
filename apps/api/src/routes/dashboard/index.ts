/**
 * /api/v1/dashboard: data for the Today page that no existing endpoint answers.
 *
 *   GET /api/v1/dashboard/attention   the ranked "Needs you" list (see services/dashboard/attention.service.ts)
 *     -> { success: true, data: { generated_at, items: [{ id, kind, severity, title, detail, count, at, action: { label, href } }],
 *                                  total, failed: kind[], actionable } }
 *
 *   GET /api/v1/dashboard/capacity    sent today against the daily budget, per LinkedIn account (see services/dashboard/capacity.service.ts)
 *     -> { success: true, data: { generated_at, day, resets_at, accounts: [{ id, name, status, picture_url, sending, channels: [{ key, label, sent, limit }] }] } }
 *
 * Behind authenticate + verifyWorkspaceAccess; the workspace and role come from the verified request, never from the query.
 */
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { getAttention } from "../../services/dashboard/attention.service.js";
import { getCapacity } from "../../services/dashboard/capacity.service.js";

export default async function dashboardRoutes(fastify: any) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/dashboard/attention", async (request: any, reply: any) => {
        const data = await getAttention({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
        // The browser may reuse it for a few seconds; it is per person, so never shared.
        reply.header("Cache-Control", "private, max-age=10");
        return reply.send({ success: true, data });
    });

    fastify.get("/api/v1/dashboard/capacity", async (request: any, reply: any) => {
        const data = await getCapacity(request.workspace.id);
        reply.header("Cache-Control", "private, max-age=10");
        return reply.send({ success: true, data });
    });
}
