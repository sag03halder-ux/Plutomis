/**
 * Fixed-window counters for the intake: per client IP and per endpoint. Redis (INCR + EXPIRE) when the server has it, so the cap
 * holds across API instances; this process's memory when Redis is absent or errors (the cap then holds per instance, never fails open
 * to "unlimited").
 */
import { withTimeout } from "./timeout.js";

type RedisLike = { eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown> };

const REDIS_TIMEOUT_MS = 500;
// one atomic step: a timed-out INCR can no longer leave a counter without a TTL
const INCR_EXPIRE = `local n = redis.call("INCR", KEYS[1]) if n == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end return n`;

const local = new Map<string, { n: number; resetAt: number }>();

function localHit(key: string, windowSeconds: number, nowMs: number): number {
    if (local.size > 5000) for (const [k, v] of local) if (v.resetAt <= nowMs) local.delete(k);
    const cur = local.get(key);
    if (!cur || cur.resetAt <= nowMs) {
        local.set(key, { n: 1, resetAt: nowMs + windowSeconds * 1000 });
        return 1;
    }
    cur.n++;
    return cur.n;
}

/** Counts one hit in the current window and says whether it is within `limit`. */
export async function allowHit(redis: RedisLike | null | undefined, scope: string, id: string, limit: number, windowSeconds = 60, nowMs = Date.now()): Promise<boolean> {
    const bucket = Math.floor(nowMs / (windowSeconds * 1000));
    const key = `whin:rl:${scope}:${id}:${bucket}`;
    if (redis) {
        try {
            // the shared client queues commands while Redis is down (maxRetriesPerRequest: null), which would hang the request: bound the wait
            const n = Number(await withTimeout(redis.eval(INCR_EXPIRE, 1, key, windowSeconds + 5), REDIS_TIMEOUT_MS, "redis"));
            if (!Number.isFinite(n)) throw new Error("unexpected redis reply");
            return n <= limit;
        } catch {
            /* Redis unavailable: count in this process */
        }
    }
    return localHit(key, windowSeconds, nowMs) <= limit;
}

export function resetLocalRateLimitsForTests(): void {
    local.clear();
}
