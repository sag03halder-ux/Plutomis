import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { submitRole, suggestRoles, SUGGEST_MIN_LENGTH } from "../../services/job-roles.service.js";

/**
 * Job role names for the Daily ICP leads form.
 *
 * GET  /api/v1/job-roles/suggest?q=&workspace_id=   role names that match, the shared list first and this workspace's own suggestions after
 * POST /api/v1/job-roles                            suggest a role name; it joins the shared list only when an admin approves it
 *
 * A suggestion never changes what the suggesting workspace can do: its own keywords work whether or not the role is ever approved.
 */
export default async function jobRolesRoutes(fastify) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/job-roles/suggest", async (request, reply) => {
        const q = String(request.query?.q ?? "");
        const limit = Number(request.query?.limit);
        if (q.trim().length < SUGGEST_MIN_LENGTH) {
            reply.send({ success: true, data: [] });
            return;
        }
        reply.send({ success: true, data: await suggestRoles(q.slice(0, 80), request.workspace.id, Number.isFinite(limit) ? limit : 10) });
    });

    fastify.post("/api/v1/job-roles", async (request, reply) => {
        const outcome = await submitRole(request.body?.title, { workspaceId: request.workspace.id, userId: request.auth?.userId ?? null });
        if (outcome.result === "invalid") {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "That does not look like a job role name" } });
            return;
        }
        if (outcome.result === "limit") {
            reply.code(429).send({ success: false, error: { code: "rate_limited", message: "Too many role suggestions for now, try again tomorrow" } });
            return;
        }
        reply.code(outcome.result === "created" ? 201 : 200).send({ success: true, data: outcome });
    });
}
