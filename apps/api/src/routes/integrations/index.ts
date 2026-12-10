/**
 * Integrations hub API (services/integrations). Authenticated workspace routes; tokens never leave the server.
 *
 *   GET   /api/v1/integrations/connections?provider=&status=   the workspace's connections with their health { connections[], providers[] }
 *   GET   /api/v1/integrations/connections/:id                  one connection { connection }
 *   POST  /api/v1/integrations/connections/:id/disconnect       owners and admins only: revoke at the provider (best effort), delete every
 *                                                               credential -> { id, status, provider_revoked }
 *
 * Reading is open to every role of the workspace; disconnecting needs owner or admin (403 `forbidden` otherwise). A connection that is
 * missing or belongs to another workspace is the same 404. Responses: { success: true, data } and
 * { success: false, error: { code, message } }. The routes are registered only when INTEGRATIONS_HUB_ENABLED=true at boot
 * (plugins/integrations-hub.ts), so with the flag off they are plain 404s; the handlers also answer 503 `integrations_disabled`
 * if the flag is switched off at runtime. There is deliberately no connect or callback route here: a channel module owns its own OAuth
 * flow and hands the result to `upsertConnection`.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { hubEnabled, PROVIDER_RE } from "../../services/integrations/config.js";
import { listAdapters } from "../../services/integrations/adapter.js";
import { disconnectConnection, getConnection, listConnections, toPublicConnection, type HubCtx } from "../../services/integrations/connections.service.js";
import { IntegrationError } from "../../services/integrations/errors.js";

const listQuery = z
    .object({
        provider: z.string().regex(PROVIDER_RE).optional(),
        status: z.enum(["active", "error", "needs_reauth", "revoked", "disconnected"]).optional(),
        workspace_id: z.string().max(255).optional(),
    })
    .strict();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ctxOf = (req: any): HubCtx => ({ workspaceId: req.workspace.id, userId: req.auth.userId, role: req.workspace.role, log: req.log });

const handle = (fn: (req: any, reply: any) => Promise<unknown>) => async (req: any, reply: any) => {
    if (!hubEnabled()) return reply.code(503).send({ success: false, error: { code: "integrations_disabled", message: "The integrations hub is not enabled" } });
    try {
        return await fn(req, reply);
    } catch (err: any) {
        if (err instanceof IntegrationError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
        if (err?.code === "ER_NO_SUCH_TABLE" && /integration_connections/.test(String(err.message))) {
            return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "The integrations hub needs database migration 225." } });
        }
        throw err;
    }
};

const integrationsRoutes = async (fastify: any) => {
    await fastify.register(async (scope: any) => {
        scope.addHook("preHandler", fastify.authenticate);
        scope.addHook("preHandler", verifyWorkspaceAccess);

        scope.get("/api/v1/integrations/connections", handle(async (req, reply) => {
            const q = parseWithViolations(listQuery, req.query ?? {}, reply);
            if (!q) return;
            const connections = await listConnections(req.workspace.id, { provider: q.provider, status: q.status });
            return reply.send({
                success: true,
                data: {
                    connections: connections.map(toPublicConnection),
                    providers: listAdapters().map((a) => ({ provider: a.provider })),
                },
            });
        }));

        scope.get("/api/v1/integrations/connections/:id", handle(async (req, reply) => {
            const id = String(req.params.id ?? "");
            const conn = UUID_RE.test(id) ? await getConnection(req.workspace.id, id) : null;
            if (!conn) throw new IntegrationError(404, "not_found", "Not found");
            return reply.send({ success: true, data: { connection: toPublicConnection(conn) } });
        }));

        scope.post("/api/v1/integrations/connections/:id/disconnect", handle(async (req, reply) => {
            const id = String(req.params.id ?? "");
            if (!UUID_RE.test(id)) throw new IntegrationError(404, "not_found", "Not found");
            return reply.send({ success: true, data: await disconnectConnection(ctxOf(req), id) });
        }));
    });
};

export default integrationsRoutes;
