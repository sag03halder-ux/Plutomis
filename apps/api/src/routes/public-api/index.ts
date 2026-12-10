/**
 * Marketing Suite phase 0: workspace API keys, the public API v1 and outbound webhooks, as ONE plugin so server.ts needs a single line.
 *
 *   management  /api/v1/api-keys, /api/v1/outbound-webhooks   (cookie session, owner/admin)       routes/public-api/management.ts
 *   public API  /api/public/v1/*                              (Bearer workspace API key)           routes/public-api/v1.ts
 *   dispatcher  a polling loop started on ready, stopped on close, only when OUTBOUND_WEBHOOKS_ENABLED=true (services/webhooks/dispatcher.service.ts)
 *
 * Flags (all default OFF): PUBLIC_API_ENABLED gates the key routes and the public API; OUTBOUND_WEBHOOKS_ENABLED gates the webhook routes and the dispatcher.
 * Doc: v2/docs/public-api-webhooks.md.
 */
import { startDispatcher } from "../../services/webhooks/dispatcher.service.js";
import managementRoutes from "./management.js";
import publicApiV1 from "./v1.js";

export const PUBLIC_API_PREFIX = "/api/public/v1";

export default async function publicApiRoutes(fastify: any) {
    await fastify.register(managementRoutes);
    await fastify.register(publicApiV1, { prefix: PUBLIC_API_PREFIX });
    let stop: (() => void) | null = null;
    fastify.addHook("onReady", async () => {
        stop = startDispatcher(fastify.log);
    });
    fastify.addHook("onClose", async () => {
        stop?.();
        stop = null;
    });
}
