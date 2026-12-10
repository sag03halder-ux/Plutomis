import fp from "fastify-plugin";
import { TenantContext } from "../lib/tenant-context.js";
export default fp(async (fastify) => {
    fastify.decorateRequest("tenant", null);
    // Set up preHandler hook to attach TenantContext to the request context
    fastify.addHook("preHandler", async (request) => {
        if (request.auth?.userId && request.workspace?.id) {
            request.tenant = new TenantContext(request.workspace.id, request.auth.userId);
        }
    });
    fastify.log.info("✅ Tenant Context plugin loaded");
});
