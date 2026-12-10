/**
 * Authentication for the public API (/api/public/v1): `Authorization: Bearer <workspace API key>`.
 *
 * This is deliberately NOT fastify.authenticate. That hook sends any Bearer to Better Auth (the MCP OAuth tokens) and its route allow-list; a
 * workspace key is a different credential with its own lookup (SHA-256 of the key). What is shared is the scope model: the same scope names, the
 * same mcpScopeSatisfies, and the same request.auth shape (source "api_key" here, "mcp" for assistants).
 *
 * The workspace comes ONLY from the key row. x-workspace-id, ?workspace_id and body fields are never read here, so a caller cannot point a key at
 * another workspace. Order: well-formed key -> known and usable key -> per-key rate limit -> the key's creator still has access to the workspace ->
 * the route's scope. Every route declares `config.publicScope`; a route that does not is refused (default deny, like the MCP allow-list).
 */
import { extractBearerToken, mcpScopeSatisfies, MCP_SCOPE_WRITE } from "../../auth/mcp-oauth.js";
import { publicApiEnabled, rateLimitPerMinute, looksLikeApiKey, PUBLIC_SCOPE_READ } from "../../lib/public-api-keys.js";
import { queryOne } from "@plutomis/db";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import { requestIp } from "../../lib/geo.js";
import { findUsableKey, touchApiKey } from "../../services/public-api/keys.service.js";

export type PublicScope = typeof PUBLIC_SCOPE_READ | typeof MCP_SCOPE_WRITE;

export const publicError = (reply: any, request: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
    reply.code(status).send({ success: false, error: { code, message }, request_id: request.id, ...extra });

export function notEnabled(request: any, reply: any) {
    return publicError(reply, request, 404, "not_enabled", "This endpoint is not available.");
}

/** Fixed one-minute window per key in Redis. Fails OPEN (and logs) when Redis is unreachable: the IP limiter and the key checks still apply. */
export async function hitRateLimit(redis: any, keyId: string, limit: number, nowMs = Date.now(), log?: { warn?: (...a: any[]) => void }) {
    const windowSec = 60;
    const bucket = Math.floor(nowMs / 1000 / windowSec);
    const resetSec = (bucket + 1) * windowSec;
    if (!redis) return { allowed: true, remaining: limit, resetSec, limit };
    const k = `public-api:rl:${keyId}:${bucket}`;
    try {
        const count = Number(await redis.incr(k));
        if (count === 1) await redis.expire(k, windowSec + 5);
        return { allowed: count <= limit, remaining: Math.max(limit - count, 0), resetSec, limit };
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[PUBLIC_API] rate limiter unavailable, allowing the request");
        return { allowed: true, remaining: limit, resetSec, limit };
    }
}

// ---------------------------------------------------------------------------------------------------- the key's creator

export type CreatorAccess = { role: string } | null;
const creatorCache = new Map<string, { at: number; value: CreatorAccess }>();
const CREATOR_CACHE_MAX = 5000;

/** Seconds a creator check is remembered (PUBLIC_API_CREATOR_CACHE_SECONDS, default 60; 0 turns the cache off). */
export function creatorCacheSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const n = Number(env.PUBLIC_API_CREATOR_CACHE_SECONDS);
    return Number.isFinite(n) && n >= 0 ? Math.min(Math.trunc(n), 3600) : 60;
}
export const clearCreatorCache = () => creatorCache.clear();

/**
 * What the person who made the key may still do in the key's workspace: null when they are banned, deleted or have no access (the key is then
 * dead), else their CURRENT role (so a demotion shows up). Checked the way the MCP token path checks its user (auth-plugin.ts: a banned user is
 * refused), and remembered for a short time so a busy key does not cost two lookups per call. A lookup that throws is not cached and not granted.
 */
export async function creatorAccess(userId: string, workspaceId: string, log?: { warn?: (...a: any[]) => void }, nowMs = Date.now()): Promise<CreatorAccess> {
    const ttl = creatorCacheSeconds() * 1000;
    const cacheKey = `${userId}\u0000${workspaceId}`;
    if (ttl > 0) {
        const hit = creatorCache.get(cacheKey);
        if (hit && nowMs - hit.at < ttl) return hit.value;
    }
    const user = (await queryOne(`SELECT banned FROM user WHERE id = ? LIMIT 1`, [userId])) as { banned?: number | boolean } | null;
    let value: CreatorAccess = null;
    if (user && !user.banned) {
        const access = await resolveWorkspaceAccess(userId, workspaceId, log);
        value = access ? { role: access.role } : null;
    }
    if (ttl > 0) {
        if (creatorCache.size >= CREATOR_CACHE_MAX) creatorCache.clear();
        creatorCache.set(cacheKey, { at: nowMs, value });
    }
    return value;
}

export function makePublicApiAuth(fastify: any) {
    return async function publicApiAuth(request: any, reply: any) {
        if (!publicApiEnabled()) return notEnabled(request, reply);
        const challenge = (code: string, message: string) => {
            reply.header("WWW-Authenticate", 'Bearer realm="public-api", error="invalid_token"');
            return publicError(reply, request, 401, code, message);
        };
        const bearer = extractBearerToken(request.headers.authorization);
        if (!bearer) {
            reply.header("WWW-Authenticate", 'Bearer realm="public-api"');
            return publicError(reply, request, 401, "missing_api_key", "Send your API key as: Authorization: Bearer <key>");
        }
        if (!looksLikeApiKey(bearer)) return challenge("invalid_api_key", "The API key is not valid.");
        const key = await findUsableKey(bearer);
        if (!key) return challenge("invalid_api_key", "The API key is not valid, was revoked, or has expired.");

        const limit = rateLimitPerMinute();
        const rl = await hitRateLimit(fastify.redis, key.id, limit, Date.now(), request.log);
        reply.header("X-RateLimit-Limit", String(rl.limit));
        reply.header("X-RateLimit-Remaining", String(rl.remaining));
        reply.header("X-RateLimit-Reset", String(rl.resetSec));
        if (!rl.allowed) {
            reply.header("Retry-After", String(Math.max(rl.resetSec - Math.floor(Date.now() / 1000), 1)));
            return publicError(reply, request, 429, "rate_limited", `Too many requests for this key (limit ${limit} per minute).`);
        }

        // the key acts as the person who made it; when that person is banned, deleted or loses the workspace, the key stops
        const access = await creatorAccess(key.createdBy, key.workspaceId, request.log);
        if (!access) return challenge("invalid_api_key", "The API key is not valid, was revoked, or has expired.");

        // an unknown path is a plain 404 for a valid key (an invalid key already got its 401 above)
        if (request.is404) return publicError(reply, request, 404, "not_found", "No such endpoint.");
        const needed: PublicScope | undefined = request.routeOptions?.config?.publicScope;
        if (!needed || !mcpScopeSatisfies(key.scopes, needed)) {
            const what = needed === MCP_SCOPE_WRITE ? "This key can only read. Create a key with write access to make changes." : "This key does not allow this request.";
            reply.header("WWW-Authenticate", `Bearer error="insufficient_scope", scope="${needed ?? PUBLIC_SCOPE_READ}"`);
            return publicError(reply, request, 403, "insufficient_scope", what);
        }

        request.auth = { userId: key.createdBy, email: null, source: "api_key", scopes: key.scopes, keyId: key.id };
        // the key never has more than its creator has NOW: a viewer stays read-only and an admin demoted to member is a member (a key never gets
        // an admin's extra rights, such as seeing hidden records). The role also backs the CRM services' own requireWrite
        request.workspace = { id: key.workspaceId, role: access.role === "viewer" || !key.scopes.includes(MCP_SCOPE_WRITE) ? "viewer" : "member" };
        request.publicApiKey = key;
        void touchApiKey(key.id, requestIp(request), request.log);
    };
}
