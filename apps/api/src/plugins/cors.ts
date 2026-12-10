import fp from "fastify-plugin";
import cors from "@fastify/cors";
import { isOriginAllowed, isOwnOrigin, requiresOwnOrigin } from "../lib/cors-origin.js";
import { mcpCorsKind, mcpCorsOrigins } from "../auth/mcp-oauth.js";
import { isTrackingPublicPath } from "../lib/tracking.js";

const warnedOrigins = new Set<string>();

export default fp(async (fastify) => {
    fastify.log.info("🌐 Registering CORS configuration...");
    const warn = (origin: string | undefined) => {
        if (origin && !warnedOrigins.has(origin)) {
            warnedOrigins.add(origin);
            fastify.log.warn({ origin }, "CORS: origin not allowed (add it to CORS_ORIGIN if it is one of ours)");
        }
    };
    // Not `true`: reflecting every origin with credentials let any website act as a logged-in user.
    const anyAllowedOrigin = (origin: string | undefined, callback: (err: Error | null, allow: boolean) => void) => {
        isOriginAllowed(origin).then(
            (allowed) => {
                if (!allowed) warn(origin);
                callback(null, allowed);
            },
            () => callback(null, false),
        );
    };
    // Admin routes and view-as-user: our own pages only, never a white-label domain (see plugins/admin-origin-guard.ts, which refuses the request itself).
    const ownOriginOnly = (origin: string | undefined, callback: (err: Error | null, allow: boolean) => void) => {
        callback(null, !origin || isOwnOrigin(origin));
    };
    const base = {
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        // Idempotency-Key: the booking screens send it when they create a booking; without it the browser blocks the request at the preflight
        allowedHeaders: ["Content-Type", "Authorization", "x-workspace-id", "x-impersonation-token", "x-request-id", "Idempotency-Key"],
        credentials: true,
    };
    await fastify.register(cors, {
        delegator: (request: any, callback: (err: Error | null, options: any) => void) => {
            const ownOnly = requiresOwnOrigin({ url: request.url, routeUrl: request.routeOptions?.url, headers: request.headers });
            // Plutomis MCP OAuth (docs/mcp-oauth.md). Never with cookies: these endpoints are called with no credentials.
            //  - discovery documents: GET from any origin
            //  - dynamic registration and token: POST from the AI assistants' own origins only (MCP_OAUTH_CORS_ORIGINS)
            const mcpKind = ownOnly ? null : mcpCorsKind(request.url);
            if (mcpKind === "metadata") {
                callback(null, { origin: "*", methods: ["GET", "HEAD", "OPTIONS"], credentials: false, maxAge: 86400 });
                return;
            }
            if (mcpKind === "oauth") {
                callback(null, {
                    origin: mcpCorsOrigins(),
                    methods: ["POST", "OPTIONS"],
                    allowedHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version"],
                    credentials: false,
                    maxAge: 86400,
                });
                return;
            }
            // First-party tracking script and collect routes (/api/v1/t/*): called from the customers' own websites, so any origin, never with
            // cookies. The real origin check is the site's registered domains (services/tracking/ingest.service.ts), not CORS.
            if (!ownOnly && isTrackingPublicPath(request.url)) {
                callback(null, { origin: "*", methods: ["GET", "POST", "OPTIONS"], allowedHeaders: ["Content-Type"], credentials: false, maxAge: 86400 });
                return;
            }
            callback(null, { ...base, origin: ownOnly ? ownOriginOnly : anyAllowedOrigin });
        },
    } as any);
});
