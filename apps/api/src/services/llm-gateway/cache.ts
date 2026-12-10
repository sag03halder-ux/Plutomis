/**
 * Optional cache for deterministic tasks (task.cacheTtlSeconds > 0 or LLM_<TASK>_CACHE_TTL). Redis, behind a tiny interface so tests and
 * server wiring can inject a store.
 *
 *   - the key hashes the task, prompt id and version, provider, model, the limits, the workspace id and the FINAL rendered messages
 *     (brand context included), so one workspace never reads another's answer
 *   - only schema-validated output is stored
 *   - fails open: any cache error is a miss. The connection is made lazily on first use (never at import), with no offline queue and a short
 *     command timeout, so a Redis outage costs a few hundred milliseconds once, not a hung request.
 *
 * server.ts is not touched in this phase. To share the app's own connection later: setCacheStore(redisStore(fastify.redis)).
 */
import { createHash } from "node:crypto";
import type { ChatMessage } from "./types.js";

export interface CacheStore {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export const redisStore = (redis: { get(k: string): Promise<string | null>; set(k: string, v: string, mode: "EX", ttl: number): Promise<unknown> }): CacheStore => ({
    get: (k) => redis.get(k),
    set: async (k, v, ttl) => {
        await redis.set(k, v, "EX", ttl);
    },
});

export function cacheKey(p: { task: string; promptId: string; promptVersion: number; provider: string; model: string; temperature: number; maxTokens: number; workspaceId: string | null; messages: ChatMessage[] }): string {
    const h = createHash("sha256").update(JSON.stringify([p.task, p.promptId, p.promptVersion, p.provider, p.model, p.temperature, p.maxTokens, p.workspaceId ?? "", p.messages])).digest("hex");
    return `llmgw:v1:${h}`;
}

let injected: CacheStore | null | undefined;
let lazy: CacheStore | null | undefined;
let retryAt = 0;
/** the connection this module opened itself (never the app's own, which is the app's to close) */
let ownRedis: { quit?: () => Promise<unknown>; disconnect: () => void } | null = null;

export const setCacheStore = (s: CacheStore | null) => {
    injected = s;
};
export const resetCacheStore = () => {
    injected = undefined;
    lazy = undefined;
    retryAt = 0;
};

/** Close the connection this module opened by itself (shutdown, tests). Safe to call at any time; an injected store is not touched. */
export async function closeCacheStore(): Promise<void> {
    const r = ownRedis;
    ownRedis = null;
    lazy = undefined;
    if (!r) return;
    try {
        await Promise.race([r.quit?.(), new Promise((res) => setTimeout(res, 500))]);
    } catch {
        /* fall through to a hard close */
    }
    try {
        r.disconnect();
    } catch {
        /* already gone */
    }
}

/** The store to use, or null when none is configured (then nothing is cached). */
export async function getCacheStore(env: NodeJS.ProcessEnv = process.env): Promise<CacheStore | null> {
    if (injected !== undefined) return injected;
    if (lazy) return lazy;
    if (!env.REDIS_URL && !env.REDIS_HOST) return null;
    if (Date.now() < retryAt) return null;
    let redis: any;
    try {
        const { default: Redis } = await import("ioredis");
        let host = env.REDIS_HOST || "localhost";
        let port = Number(env.REDIS_PORT) || 6379;
        if (env.REDIS_URL) {
            try {
                const u = new URL(env.REDIS_URL);
                host = u.hostname || host;
                port = Number(u.port) || port;
            } catch {
                /* keep host/port */
            }
        }
        redis = new Redis({ host, port, password: env.REDIS_PASSWORD || undefined, lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 500, commandTimeout: 500 });
        redis.on("error", () => {});
        // connect now (not on the first command: with no offline queue that command would be rejected). A failure is a miss, and is tried again in a minute.
        await redis.connect();
        ownRedis = redis;
        lazy = redisStore(redis as any);
    } catch {
        try {
            redis?.disconnect();
        } catch {
            /* already gone */
        }
        lazy = undefined;
        retryAt = Date.now() + 60_000;
        return null;
    }
    return lazy;
}
