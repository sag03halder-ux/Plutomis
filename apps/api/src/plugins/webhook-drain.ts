/**
 * The periodic drain of the webhook inbox (services/webhook-intake/drain.service.ts), as a Fastify plugin.
 *
 * Off unless WEBHOOK_INTAKE_DRAIN=true: with the flag unset the plugin registers nothing, starts no timer and never touches Redis.
 * On: every WEBHOOK_INTAKE_DRAIN_INTERVAL_MS it takes a Redis lock (SET NX PX, released only by its owner's token), drains batches until the inbox is
 * empty or a time budget is spent, and once an hour purges finished rows past WEBHOOK_INTAKE_RETENTION_DAYS. The row claim itself is an atomic
 * UPDATE, so without Redis the drain still never processes a row twice at once; the lock just keeps instances from competing.
 */
import fp from "fastify-plugin";
import { randomUUID } from "node:crypto";
import { drainEnabled, drainIntervalMs, retentionDays } from "../services/webhook-intake/config.js";
import { drainOnce } from "../services/webhook-intake/drain.service.js";
import { purgeFinished } from "../services/webhook-intake/inbox.service.js";
import { withTimeout } from "../services/webhook-intake/timeout.js";

const LOCK_KEY = "webhook-intake:drain:lock";
const LOCK_TTL_MS = 60_000;
const TICK_BUDGET_MS = 40_000;
const PURGE_EVERY_MS = 3_600_000;
const RELEASE_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

type RedisLike = { set(...a: any[]): Promise<unknown>; eval(...a: any[]): Promise<unknown> };

const REDIS_TIMEOUT_MS = 2000;

/**
 * One locked tick. Exported so a test can drive it without a timer. Returns false when another instance held the lock, or when Redis did not
 * answer in time (the shared client queues commands while Redis is down, so an unbounded wait would hang the tick without a word: it is logged).
 */
export async function drainTick(redis: RedisLike | null | undefined, log: any, state: { lastPurgeAt: number }, now = () => Date.now(), redisTimeoutMs = REDIS_TIMEOUT_MS): Promise<boolean> {
    const token = randomUUID();
    if (redis) {
        let got: unknown;
        try {
            got = await withTimeout(redis.set(LOCK_KEY, token, "PX", LOCK_TTL_MS, "NX"), redisTimeoutMs, "redis lock");
        } catch (err) {
            log.warn({ err: String((err as Error)?.message ?? err) }, "[webhook-intake] drain lock unavailable, tick skipped");
            // the SET may still reach Redis later: release by token so a lock nobody holds does not block the others for its whole TTL
            void redis.eval(RELEASE_LUA, 1, LOCK_KEY, token).catch(() => undefined);
            return false;
        }
        if (got !== "OK") return false;
    }
    try {
        const started = now();
        while (now() - started < TICK_BUDGET_MS) {
            const stats = await drainOnce({ log });
            if (stats.claimed === 0) break;
        }
        if (now() - state.lastPurgeAt >= PURGE_EVERY_MS) {
            const purged = await purgeFinished(retentionDays());
            state.lastPurgeAt = now();
            if (purged > 0) log.info({ purged }, "[webhook-intake] retention purge");
        }
    } finally {
        if (redis) await withTimeout(redis.eval(RELEASE_LUA, 1, LOCK_KEY, token), redisTimeoutMs, "redis unlock").catch(() => undefined);
    }
    return true;
}

export default fp(async (fastify: any) => {
    if (!drainEnabled()) return;
    const state = { lastPurgeAt: 0 };
    let timer: NodeJS.Timeout | null = null;
    let running = false;
    let stopped = false;

    const tick = async () => {
        if (running || stopped) return;
        running = true;
        try {
            await drainTick(fastify.redis ?? null, fastify.log, state);
        } catch (err) {
            fastify.log.error({ err: String((err as Error)?.message ?? err) }, "[webhook-intake] drain tick failed");
        } finally {
            running = false;
        }
    };

    fastify.addHook("onReady", async () => {
        if (!fastify.redis) fastify.log.warn("[webhook-intake] drain running without Redis: no cross-instance lock (row claims stay atomic)");
        timer = setInterval(tick, drainIntervalMs());
        timer.unref();
    });
    fastify.addHook("onClose", async () => {
        stopped = true;
        if (timer) clearInterval(timer);
    });
});
