/**
 * The routes a workspace owner or admin uses (in the app) to manage API keys and outbound webhooks. Cookie session only, like
 * connected-assistants: a connected AI assistant (source "mcp") and a view-as-user session are refused, so neither can mint a key or read a secret.
 * The workspace and role come from the verified request (authenticate + verifyWorkspaceAccess); only owner and admin may use these.
 *
 *   POST   /api/v1/api-keys                   { name, scopes?: ["read"|"write"], expires_in_days? }   the key is in the answer ONCE
 *   GET    /api/v1/api-keys
 *   DELETE /api/v1/api-keys/:id               revoke
 *
 *   GET    /api/v1/outbound-webhooks
 *   POST   /api/v1/outbound-webhooks          { url, event_types, description? }                       the secret is in the answer ONCE
 *   GET    /api/v1/outbound-webhooks/:id
 *   PATCH  /api/v1/outbound-webhooks/:id      { url?, event_types?, description?, active? }            active:true clears the failure count
 *   DELETE /api/v1/outbound-webhooks/:id
 *   POST   /api/v1/outbound-webhooks/:id/rotate-secret
 *   POST   /api/v1/outbound-webhooks/:id/test                                                          sends a signed webhook.test now (10 a minute per workspace)
 *   GET    /api/v1/outbound-webhooks/:id/deliveries
 *
 * The key routes answer 404 until PUBLIC_API_ENABLED=true and the webhook routes until OUTBOUND_WEBHOOKS_ENABLED=true.
 */
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { publicApiEnabled } from "../../lib/public-api-keys.js";
import * as keys from "../../services/public-api/keys.service.js";
import * as endpoints from "../../services/webhooks/endpoints.service.js";
import { dispatcherConfig, sendTestPing, webhooksEnabled } from "../../services/webhooks/dispatcher.service.js";
import { PublicApiError } from "../../services/public-api/errors.js";
import { hitRateLimit } from "./public-auth.js";

/** The test ping makes the server call a URL a person typed: at most this many per workspace per minute. */
export const TEST_PING_LIMIT_PER_MINUTE = 10;

const fail = (code: string, message: string) => ({ success: false, error: { code, message } });

export default async function managementRoutes(fastify: any) {
    const guard = (flag: (env?: NodeJS.ProcessEnv) => boolean) => async (request: any, reply: any) => {
        if (!flag()) return reply.code(404).send(fail("not_enabled", "This feature is not available."));
        return undefined;
    };
    const cookieOnly = async (request: any, reply: any) => {
        if (request.auth?.source === "mcp" || request.impersonation) {
            return reply.code(403).send(fail("forbidden", "This action is only available when you are signed in yourself."));
        }
        return undefined;
    };
    const adminOnly = async (request: any, reply: any) => {
        const role = request.workspace?.role;
        if (role !== "owner" && role !== "admin") return reply.code(403).send(fail("forbidden", "Only a workspace owner or admin can do this."));
        return undefined;
    };
    const chain = (flag: (env?: NodeJS.ProcessEnv) => boolean) => [guard(flag), fastify.authenticate, cookieOnly, verifyWorkspaceAccess, adminOnly];
    const keysPre = { preHandler: chain(publicApiEnabled) };
    const hooksPre = { preHandler: chain(webhooksEnabled) };

    const wrap = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply);
        } catch (err: any) {
            if (err instanceof PublicApiError) return reply.code(err.status).send({ ...fail(err.code, err.message), ...(err.extra ?? {}) });
            throw err;
        }
    };
    const ws = (request: any) => request.workspace.id as string;
    const user = (request: any) => request.auth.userId as string;

    // ---------------------------------------------------------------------------------------------------------- API keys
    fastify.post("/api/v1/api-keys", keysPre, wrap(async (request, reply) => {
        const { key, secret } = await keys.createApiKey({ workspaceId: ws(request), userId: user(request) }, (request.body ?? {}) as any);
        reply.header("Cache-Control", "no-store");
        return reply.code(201).send({ success: true, data: { ...keys.publicKeyView(key), key: secret, note: "Copy this key now. It is not shown again." } });
    }));
    fastify.get("/api/v1/api-keys", keysPre, wrap(async (request) => ({ success: true, data: (await keys.listApiKeys(ws(request))).map(keys.publicKeyView) })));
    fastify.delete("/api/v1/api-keys/:id", keysPre, wrap(async (request) => {
        const revoked = await keys.revokeApiKey(ws(request), String(request.params.id).slice(0, 64), user(request));
        request.log.info({ event: "api_key_revoked", workspaceId: ws(request), keyId: revoked.id, by: user(request) }, "[PUBLIC_API] key revoked");
        return { success: true, data: keys.publicKeyView(revoked) };
    }));

    // ---------------------------------------------------------------------------------------------------- outbound webhooks
    fastify.get("/api/v1/outbound-webhooks", hooksPre, wrap(async (request) => ({ success: true, data: await endpoints.listEndpoints(ws(request)) })));
    fastify.post("/api/v1/outbound-webhooks", hooksPre, wrap(async (request, reply) => {
        const { endpoint, secret } = await endpoints.createEndpoint({ workspaceId: ws(request), userId: user(request) }, (request.body ?? {}) as any);
        reply.header("Cache-Control", "no-store");
        return reply.code(201).send({ success: true, data: { ...endpoint, secret, note: "Copy this signing secret now. It is not shown again." } });
    }));
    fastify.get("/api/v1/outbound-webhooks/:id", hooksPre, wrap(async (request) => ({ success: true, data: endpoints.endpointView(await endpoints.getEndpointRow(ws(request), String(request.params.id).slice(0, 64))) })));
    fastify.patch("/api/v1/outbound-webhooks/:id", hooksPre, wrap(async (request) => ({ success: true, data: await endpoints.updateEndpoint(ws(request), String(request.params.id).slice(0, 64), (request.body ?? {}) as any) })));
    fastify.delete("/api/v1/outbound-webhooks/:id", hooksPre, wrap(async (request) => {
        await endpoints.deleteEndpoint(ws(request), String(request.params.id).slice(0, 64));
        return { success: true, data: { deleted: true } };
    }));
    fastify.post("/api/v1/outbound-webhooks/:id/rotate-secret", hooksPre, wrap(async (request, reply) => {
        const { endpoint, secret } = await endpoints.rotateSecret(ws(request), String(request.params.id).slice(0, 64));
        reply.header("Cache-Control", "no-store");
        return { success: true, data: { ...endpoint, secret, note: "Copy this signing secret now. It is not shown again. The old secret no longer works." } };
    }));
    fastify.post("/api/v1/outbound-webhooks/:id/test", hooksPre, wrap(async (request, reply) => {
        const rl = await hitRateLimit(fastify.redis, `webhook-test:${ws(request)}`, TEST_PING_LIMIT_PER_MINUTE, Date.now(), request.log);
        if (!rl.allowed) {
            reply.header("Retry-After", String(Math.max(rl.resetSec - Math.floor(Date.now() / 1000), 1)));
            return reply.code(429).send(fail("rate_limited", `At most ${TEST_PING_LIMIT_PER_MINUTE} test pings a minute per workspace.`));
        }
        const row = await endpoints.getEndpointRow(ws(request), String(request.params.id).slice(0, 64));
        const out = await sendTestPing(row, dispatcherConfig());
        return { success: true, data: { delivered: out.ok, status_code: out.status, error: out.error, duration_ms: out.durationMs, event_id: out.eventId } };
    }));
    fastify.get("/api/v1/outbound-webhooks/:id/deliveries", hooksPre, wrap(async (request) => {
        const limit = Number((request.query as any)?.limit ?? 50);
        return { success: true, data: await endpoints.listDeliveries(ws(request), String(request.params.id).slice(0, 64), Number.isFinite(limit) ? limit : 50) };
    }));
}
