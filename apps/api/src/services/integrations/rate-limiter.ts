/**
 * Per-provider AND per-account rate limiter on Redis. One atomic Lua script decides every window of both scopes at once, so a call
 * is either counted in all of them or in none.
 *
 * Algorithm: EXACT sliding window log. Each window is a sorted set holding one member per granted permit, scored with the Redis
 * server time (TIME, in ms). A call first drops members older than the window, then counts what is left: if count + cost fits under the
 * limit it adds `cost` members to every window, otherwise it adds nothing anywhere. Guarantee: in ANY span of one window length on the
 * Redis clock (half-open, [t, t + windowMs)) at most `limit` permits are granted, so a burst just before a boundary can never be
 * followed by a second full burst just after it (the weighted two-bucket counter this replaced allowed up to ~2x). The cost is memory:
 * a window holds up to `limit` members (measured about 119 bytes each), so a 5000 per day window is ~595 KB per account while it is busy (limits are capped at 100000, ~12 MB); keys expire
 * one second after their last member ages out. Several windows per scope are checked together (for example 5 per second AND 5000 per
 * day), and the shared provider windows apply across every account of the provider.
 *
 * Retry hints: `retryAfterMs` is the time until enough of the oldest members age out for this call to fit (at least 1 ms). It is exact for
 * a lone caller; with competing callers someone may take the room first, so call tryAcquire again after it (`acquire` does).
 *
 * penalize(): after a 429, `penalize(provider, connectionId, { retryAfterMs })` blocks the account (or the provider, or both) until
 * the provider's Retry-After has passed; every acquire is denied with the remaining block time. With no Retry-After the block grows
 * exponentially with consecutive penalties (1 s, 2 s, 4 s ... up to 15 min; the strike counter expires after an hour). A longer
 * existing block is never shortened.
 *
 * FAILURE POLICY (Redis down, slow or erroring): FAIL CLOSED. tryAcquire answers allowed=false, degraded=true,
 * retryAfterMs = INTEGRATIONS_RL_UNAVAILABLE_RETRY_MS (default 5 s). Reasoning: the limiter exists to keep us inside provider quotas,
 * and an exceeded quota can get an app or an ad account restricted, which costs far more than a delayed post. Callers queue and
 * retry. There is deliberately no fail-open switch.
 * The limiter must be given a DEDICATED connection made by `createLimiterRedis`: offline queue off, no command retries, no automatic
 * re-send of unanswered commands, and a command timeout. While the connection is down a call therefore fails at once and is never
 * queued, so an outage cannot build an unbounded queue that drains permits when Redis comes back. (The app's shared client uses
 * maxRetriesPerRequest = null and would queue forever.) Every call is additionally raced against INTEGRATIONS_RL_REDIS_TIMEOUT_MS.
 * Limit of that guarantee: if Redis is merely STALLED while the connection stays up (a pause, a failover, a black-holed network), commands
 * already written to the socket may still run when it resumes. That can only consume permits (over-denial), it can never grant extra.
 *
 * Keys: {<prefix>:rl:<provider>}:... (one hash tag per provider, so a Redis Cluster keeps all keys of one script in one slot).
 */
import { createHash, randomBytes } from "node:crypto";
import type { ProviderRateLimits, WindowSpec } from "./adapter.js";
import { limiterRedisTimeoutMs, limiterUnavailableRetryMs, redisPrefix, PROVIDER_RE } from "./config.js";

/** The slice of ioredis the limiter uses. */
export interface LuaRedis {
    evalsha(sha: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
    eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface AcquireResult {
    allowed: boolean;
    /** 0 when allowed */
    retryAfterMs: number;
    /** which limit said no, for example "account:1d" or "provider_blocked"; "unavailable" when Redis could not be asked */
    reason?: string;
    /** true when the answer is the fail-closed one because Redis did not answer */
    degraded?: boolean;
    /** the Redis server clock (ms) at the decision; diagnostics and tests */
    serverTimeMs?: number;
}

export class RateLimitedError extends Error {
    result: AcquireResult;
    constructor(result: AcquireResult) {
        super(`rate limited (${result.reason ?? "limit"}), retry in ${result.retryAfterMs} ms`);
        this.name = "RateLimitedError";
        this.result = result;
    }
}

export const ACQUIRE_LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local cost = tonumber(ARGV[1])
local nw = tonumber(ARGV[2])
local nprov = tonumber(ARGV[3])
local nonce = ARGV[4]
local blocked, why = 0, ''
for i = 1, 2 do
  local ttl = redis.call('PTTL', KEYS[i])
  if ttl > blocked then blocked = ttl; why = (i == 1) and 'provider_blocked' or 'account_blocked' end
end
if blocked > 0 then return {0, blocked, why, now} end
local denyWait, denyWhy = 0, ''
for i = 1, nw do
  local base = 4 + (i - 1) * 3
  local name, windowMs, limit = ARGV[base + 1], tonumber(ARGV[base + 2]), tonumber(ARGV[base + 3])
  local key = KEYS[2 + i]
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
  local count = redis.call('ZCARD', key)
  if count + cost > limit then
    -- the (count + cost - limit)-th oldest member must age out before this call fits
    local idx = count + cost - limit - 1
    local oldest = redis.call('ZRANGE', key, idx, idx, 'WITHSCORES')
    local w = 1
    if oldest[2] then w = tonumber(oldest[2]) + windowMs - now end
    if w < 1 then w = 1 end
    if w > denyWait then denyWait = w; denyWhy = ((i <= nprov) and 'provider:' or 'account:') .. name end
  end
end
if denyWait > 0 then return {0, denyWait, denyWhy, now} end
for i = 1, nw do
  local base = 4 + (i - 1) * 3
  local windowMs = tonumber(ARGV[base + 2])
  local key = KEYS[2 + i]
  for j = 1, cost do
    redis.call('ZADD', key, now, now .. ':' .. nonce .. ':' .. j)
  end
  redis.call('PEXPIRE', key, windowMs + 1000)
end
return {1, 0, '', now}
`;

export const PENALIZE_LUA = `
local ra = tonumber(ARGV[1])
local strikes = redis.call('INCR', KEYS[2])
redis.call('PEXPIRE', KEYS[2], ARGV[4])
local ms
if ra > 0 then ms = ra else ms = math.min(tonumber(ARGV[2]) * (2 ^ (strikes - 1)), tonumber(ARGV[3])) end
ms = math.min(ms, 86400000)
local cur = redis.call('PTTL', KEYS[1])
if cur < 0 then cur = 0 end
if ms > cur then redis.call('SET', KEYS[1], '1', 'PX', math.floor(ms)); cur = ms end
return {math.floor(cur), strikes}
`;

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
const ACQUIRE_SHA = sha1(ACQUIRE_LUA);
const PENALIZE_SHA = sha1(PENALIZE_LUA);

export interface RateLimiterOptions {
    redis: LuaRedis;
    /** limits of a provider, normally from its adapter; null when unknown (acquire is then denied, fail closed) */
    getLimits: (provider: string) => ProviderRateLimits | null;
    prefix?: string;
    timeoutMs?: number;
    unavailableRetryMs?: number;
    sleep?: (ms: number) => Promise<void>;
}

const safeId = (id: string) => (/^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 32));

export class RateLimiter {
    private redis: LuaRedis;
    private getLimits: RateLimiterOptions["getLimits"];
    private prefix?: string;
    private timeoutMs?: number;
    private unavailableRetryMs?: number;
    private sleep: (ms: number) => Promise<void>;

    constructor(o: RateLimiterOptions) {
        this.redis = o.redis;
        this.getLimits = o.getLimits;
        this.prefix = o.prefix;
        this.timeoutMs = o.timeoutMs;
        this.unavailableRetryMs = o.unavailableRetryMs;
        this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    }

    private tag(provider: string) { return `{${this.prefix ?? redisPrefix()}:rl:${provider}}`; }
    private unavailable(): AcquireResult { return { allowed: false, retryAfterMs: this.unavailableRetryMs ?? limiterUnavailableRetryMs(), reason: "unavailable", degraded: true }; }

    private async run(sha: string, script: string, keys: string[], args: (string | number)[]): Promise<unknown> {
        const ms = this.timeoutMs ?? limiterRedisTimeoutMs();
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("redis timeout")), ms); });
        const call = (async () => {
            try {
                return await this.redis.evalsha(sha, keys.length, ...keys, ...args);
            } catch (err: any) {
                if (String(err?.message ?? err).includes("NOSCRIPT")) return this.redis.eval(script, keys.length, ...keys, ...args);
                throw err;
            }
        })();
        call.catch(() => undefined); // a late failure after the timeout must not become an unhandled rejection
        try { return await Promise.race([call, timeout]); } finally { if (timer) clearTimeout(timer); }
    }

    /** Takes `cost` permits from every window of the provider and the account, or none. Never throws; see the failure policy above. */
    async tryAcquire(provider: string, connectionId: string, cost = 1): Promise<AcquireResult> {
        if (!PROVIDER_RE.test(provider) || !connectionId) return { allowed: false, retryAfterMs: 60_000, reason: "invalid_key" };
        const limits = this.getLimits(provider);
        const windows: { scope: "provider" | "account"; w: WindowSpec }[] = [
            ...(limits?.provider ?? []).map((w) => ({ scope: "provider" as const, w })),
            ...(limits?.account ?? []).map((w) => ({ scope: "account" as const, w })),
        ];
        if (!limits || windows.length === 0) return { allowed: false, retryAfterMs: 60_000, reason: "unconfigured" };
        if (!Number.isInteger(cost) || cost < 1) throw new RangeError("cost must be a positive integer");
        if (windows.some(({ w }) => cost > w.limit)) throw new RangeError("cost exceeds a window limit and could never be granted");
        const tag = this.tag(provider);
        const conn = safeId(connectionId);
        const keys = [`${tag}:b`, `${tag}:b:${conn}`, ...windows.map(({ scope, w }) => (scope === "provider" ? `${tag}:p:${w.name}` : `${tag}:a:${conn}:${w.name}`))];
        const args: (string | number)[] = [cost, windows.length, (limits.provider ?? []).length, randomBytes(4).toString("hex")];
        for (const { w } of windows) args.push(w.name, w.windowMs, w.limit);
        try {
            const r = (await this.run(ACQUIRE_SHA, ACQUIRE_LUA, keys, args)) as [number | string, number | string, string, number | string];
            const serverTimeMs = Number(r[3]);
            const allowed = Number(r[0]) === 1;
            return allowed ? { allowed: true, retryAfterMs: 0, serverTimeMs } : { allowed: false, retryAfterMs: Math.max(1, Number(r[1])), reason: String(r[2] || "limit"), serverTimeMs };
        } catch {
            return this.unavailable();
        }
    }

    /** Waits (up to maxWaitMs) until the permits are granted. Throws RateLimitedError when they cannot be granted in time, or when Redis is unavailable. */
    async acquire(provider: string, connectionId: string, opts: { cost?: number; maxWaitMs?: number } = {}): Promise<void> {
        const deadline = Date.now() + (opts.maxWaitMs ?? 30_000);
        for (;;) {
            const r = await this.tryAcquire(provider, connectionId, opts.cost ?? 1);
            if (r.allowed) return;
            const left = deadline - Date.now();
            if (r.degraded || r.reason === "unconfigured" || r.reason === "invalid_key" || r.retryAfterMs > left) throw new RateLimitedError(r);
            await this.sleep(r.retryAfterMs + Math.floor(Math.random() * 25));
        }
    }

    /**
     * Back off after a 429. scope defaults to "account" when a connection is given, else "provider" ("both" blocks both).
     * Returns how long the scope is blocked now. Never throws: when Redis is down the fail-closed policy already denies acquires.
     */
    async penalize(provider: string, connectionId: string | null, opts: { retryAfterMs?: number | null; scope?: "account" | "provider" | "both" } = {}): Promise<{ blockedMs: number; degraded?: boolean }> {
        if (!PROVIDER_RE.test(provider)) return { blockedMs: 0 };
        const scope = opts.scope ?? (connectionId ? "account" : "provider");
        const tag = this.tag(provider);
        // strike counters live under `:s:`, a prefix no block key (`:b`, `:b:<id>`) can match, whatever the connection id is
        const targets: { block: string; strikes: string }[] = [];
        if (scope !== "account" || !connectionId) targets.push({ block: `${tag}:b`, strikes: `${tag}:s:p` });
        if (connectionId && scope !== "provider") targets.push({ block: `${tag}:b:${safeId(connectionId)}`, strikes: `${tag}:s:a:${safeId(connectionId)}` });
        let blockedMs = 0;
        try {
            for (const { block, strikes } of targets) {
                const r = (await this.run(PENALIZE_SHA, PENALIZE_LUA, [block, strikes], [Math.max(0, Math.round(opts.retryAfterMs ?? 0)), 1000, 15 * 60_000, 3600_000])) as [number, number];
                blockedMs = Math.max(blockedMs, Number(r[0]));
            }
            return { blockedMs };
        } catch {
            return { blockedMs, degraded: true };
        }
    }
}

/** Options of the limiter's dedicated ioredis connection (see the failure policy above). */
export const limiterRedisOptions = (timeoutMs: number = limiterRedisTimeoutMs()) => ({
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    autoResendUnfulfilledCommands: false,
    commandTimeout: timeoutMs,
    connectionName: "integrations-limiter",
});

/**
 * A dedicated connection for the limiter, copied from the app's Redis client (same host, port, password) but fail-fast: no offline
 * queue, no retries, no re-send, a command timeout. The caller closes it with `.disconnect()` when the app closes.
 */
export function createLimiterRedis(base: { duplicate: (o?: any) => any }, timeoutMs: number = limiterRedisTimeoutMs()): any {
    const conn = base.duplicate(limiterRedisOptions(timeoutMs));
    conn.on?.("error", () => undefined); // an outage is reported through degraded answers, not through unhandled error events
    return conn;
}

let current: RateLimiter | null = null;
/** The process wide limiter, set by the integrations plugin when the hub is enabled. Null while the hub is off. */
export const getRateLimiter = (): RateLimiter | null => current;
export function setRateLimiter(limiter: RateLimiter | null): void { current = limiter; }
