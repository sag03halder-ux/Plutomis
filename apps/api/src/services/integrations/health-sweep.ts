/**
 * The periodic sweep: refresh tokens that are about to expire (refresh-before-expiry) and run each adapter's health check.
 *
 * One sweep reads a bounded batch of connections across workspaces (a system job; every later call is scoped by the row's own
 * workspace_id), oldest expiry first, skipping rows that are backing off or whose refresh lease is held. For each it
 *   1. refreshes through refresh.service (lease protected, so the sweep never double refreshes with a request-time refresh),
 *   2. runs the adapter health check when it is due (INTEGRATIONS_HEALTH_INTERVAL_SECONDS) and the rate limiter grants a permit,
 *   3. records the result; three bad checks in a row raise `integration.degraded` (at most one per connection per day);
 *      a check the provider answers with 401/403 forces one refresh, which lands in needs_reauth on invalid_grant.
 * `runLockedSweep` wraps it in a Redis lock (`SET NX PX`, released by compare-and-delete) so only one API process sweeps at a time;
 * without Redis the plugin does not schedule at all. The lock is a courtesy: the per-connection lease keeps a second sweeper harmless.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { getAdapter, listAdapters } from "./adapter.js";
import { SecretBoxError } from "../../lib/secret-box.js";
import { healthIntervalSeconds, redisPrefix, refreshLeadSeconds, sweepBatch } from "./config.js";
import { emitIntegrationEvent } from "./activity.js";
import { getConnection, readTokens, type ConnectionRecord } from "./connections.service.js";
import { clearUnreadableMark, recordRowFailure, refreshConnection } from "./refresh.service.js";
import { getRateLimiter, type RateLimiter } from "./rate-limiter.js";
import type { HealthResult } from "./adapter.js";

type Log = { warn?: (...a: any[]) => void; info?: (...a: any[]) => void; error?: (...a: any[]) => void } | undefined;

export interface SweepResult {
    candidates: number;
    refreshed: number;
    refreshFailed: number;
    needsReauth: number;
    healthChecked: number;
    healthUnhealthy: number;
    healthSkipped: number;
    stoppedEarly: boolean;
}

export interface SweepOptions {
    log?: Log;
    now?: () => Date;
    batch?: number;
    /** stop starting new connections after this many ms (default 240000) */
    budgetMs?: number;
    limiter?: Pick<RateLimiter, "tryAcquire"> | null;
}

const DEGRADED_AFTER_BAD_CHECKS = 3;

export async function recordHealth(conn: ConnectionRecord, result: HealthResult, now: Date, log?: Log): Promise<void> {
    const healthy = result.status === "healthy";
    const res = await execute(
        `UPDATE integration_connections SET next_health_at = NULL, last_health_check_at = ?, last_health_status = ?, last_health_message = ?,
                health_error_count = ${healthy ? "0" : "health_error_count + 1"}
          WHERE workspace_id = ? AND id = ? AND status IN ('active','error')`,
        [now, result.status, result.message ? String(result.message).slice(0, 250) : null, conn.workspaceId, conn.id],
    );
    // A connection that was disconnected, revoked or sent to needs_reauth while the check ran is left alone and raises nothing.
    if (res.affectedRows < 1 || healthy) return;
    const row = await queryOne<any>(`SELECT health_error_count FROM integration_connections WHERE workspace_id = ? AND id = ?`, [conn.workspaceId, conn.id]);
    // From the third bad check in a row on, once per day (the event's source_ref carries the day, so repeats within a day are dropped).
    if (Number(row?.health_error_count ?? 0) >= DEGRADED_AFTER_BAD_CHECKS) {
        await emitIntegrationEvent(conn, "integration.degraded", { payload: { reason: "health_check_failing", status: result.status }, refSuffix: `health:${now.toISOString().slice(0, 10)}`, log });
    }
}

export interface SweepBranch {
    kind: "refresh" | "health";
    /** one SELECT (no surrounding parentheses); `sort_at` is the ordering key */
    select: string;
    params: (string | number | Date)[];
}

/**
 * The candidate query, as a UNION ALL of small branches, each shaped for one index and each with its own LIMIT. One branch per
 * (status, provider) and kind, because `provider IN (a, b, ...)` cannot be ordered from a (status, provider, x) index and filesorted every
 * due row (0.5-0.8 s over 50k-100k due rows with 3-4 adapters); with an equality on both leading columns the index order is the ORDER BY:
 *   refresh-due   status = ? AND provider = ? AND access_token_expires_at <= ?  ORDER BY expiry               -> integration_connections_sweep_idx
 *   health-due    status = ? AND provider = ? AND (last_health_check_at IS NULL OR <= ?)  ORDER BY last_health_check_at -> integration_connections_health_idx
 * (the refresh lead is per adapter, so it is per provider as well). An OR over both due conditions (the first version) made the optimiser
 * range-scan every active row and filesort them; these branches read only rows that are due (plus rows the cheap filters skip). Only
 * providers with an adapter are selected. Merging (see mergeCandidates) keeps the batch semantics: refresh-due rows first, oldest expiry
 * first, then health-due rows oldest check first, at most `batch` in total, a row once.
 */
export function buildSweepBranches(adapters: { provider: string; refreshLeadSeconds?: number }[], now: Date, batch: number): SweepBranch[] {
    if (adapters.length === 0) return [];
    const healthCutoff = new Date(now.getTime() - healthIntervalSeconds() * 1000);
    const common = `AND (next_attempt_at IS NULL OR next_attempt_at <= ?) AND (lock_until IS NULL OR lock_until < ?)`;
    const out: SweepBranch[] = [];
    for (const status of ["active", "error"]) {
        for (const a of adapters) {
            const lead = a.refreshLeadSeconds ?? refreshLeadSeconds();
            out.push({
                kind: "refresh",
                select: `SELECT id, workspace_id, status, 'refresh' AS kind, access_token_expires_at AS sort_at FROM integration_connections
                  WHERE status = ? AND provider = ? AND access_token_expires_at <= ? AND refresh_token_enc IS NOT NULL ${common}
                  ORDER BY access_token_expires_at ASC, id LIMIT ?`,
                params: [status, a.provider, new Date(now.getTime() + lead * 1000), now, now, batch],
            });
            out.push({
                kind: "health",
                select: `SELECT id, workspace_id, status, 'health' AS kind, last_health_check_at AS sort_at FROM integration_connections
                  WHERE status = ? AND provider = ? AND (last_health_check_at IS NULL OR last_health_check_at <= ?) AND (next_health_at IS NULL OR next_health_at <= ?) ${common}
                  ORDER BY last_health_check_at ASC, id LIMIT ?`,
                params: [status, a.provider, healthCutoff, now, now, now, batch],
            });
        }
    }
    return out;
}

type Candidate = { id: string; workspace_id: string; kind: string; sort_at: Date | null; status?: string };

/**
 * Refresh-due rows (oldest expiry first) then health-due rows (never checked first, then oldest check), each row once, at most `batch`.
 * Among rows that tie on the ordering key (typically never-checked ones) an `active` row goes before an `error` one: rows already known
 * to be bad rotate behind healthy ones instead of taking the whole batch, and they still get their turn once the healthy ones are checked.
 */
export function mergeCandidates(rows: Candidate[], batch: number): { id: string; workspace_id: string }[] {
    const at = (r: Candidate) => (r.sort_at ? new Date(r.sort_at).getTime() : -Infinity);
    const rank = (r: Candidate) => (r.status === "error" ? 1 : 0);
    const order = (a: Candidate, b: Candidate) => {
        const ta = at(a), tb = at(b);
        if (ta !== tb) return ta < tb ? -1 : 1; // (-Infinity - -Infinity is NaN, so no subtraction)
        return rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    };
    const picked = new Map<string, { id: string; workspace_id: string }>();
    for (const kind of ["refresh", "health"]) {
        for (const r of rows.filter((x) => x.kind === kind).sort(order)) {
            if (picked.size >= batch) break;
            if (!picked.has(r.id)) picked.set(r.id, { id: r.id, workspace_id: r.workspace_id });
        }
    }
    return [...picked.values()];
}

/** Marks a row to be left alone for a short while after an error that is not its fault, without counting a failure against it. */
async function backOffBriefly(workspaceId: string, id: string, now: Date, ms = 60_000): Promise<void> {
    await execute(`UPDATE integration_connections SET next_attempt_at = ? WHERE workspace_id = ? AND id = ? AND status IN ('active','error')`, [new Date(now.getTime() + ms), workspaceId, id]);
}

export async function runHealthSweep(opts: SweepOptions = {}): Promise<SweepResult> {
    const now = opts.now ?? (() => new Date());
    const log = opts.log;
    const limiter = opts.limiter === undefined ? getRateLimiter() : opts.limiter;
    const out: SweepResult = { candidates: 0, refreshed: 0, refreshFailed: 0, needsReauth: 0, healthChecked: 0, healthUnhealthy: 0, healthSkipped: 0, stoppedEarly: false };
    const t0 = Date.now();
    const budgetMs = opts.budgetMs ?? 240_000;
    const batch = opts.batch ?? sweepBatch();

    // Only providers that have an adapter can be refreshed or checked; rows of any other provider must not occupy the batch.
    const branches = buildSweepBranches(listAdapters(), now(), batch);
    if (branches.length === 0) return out;
    const raw = await query<Candidate>(
        branches.map((b) => `(${b.select})`).join(" UNION ALL "),
        branches.flatMap((b) => b.params),
    );
    const rows = mergeCandidates(raw, batch);
    out.candidates = rows.length;

    for (const row of rows) {
        if (Date.now() - t0 > budgetMs) { out.stoppedEarly = true; break; }
        try {
            // REFRESH step. An exception out of refreshConnection is a failure of this row's refresh and counts against it.
            let r;
            try {
                r = await refreshConnection(row.workspace_id, row.id, { log });
            } catch (err: any) {
                log?.error?.({ connectionId: row.id, err: String(err?.message ?? err).slice(0, 200) }, "[integrations] refresh step threw");
                await recordRowFailure(row.workspace_id, row.id, "refresh_step_failed", { log, now }).catch(() => undefined);
                out.refreshFailed += 1;
                continue;
            }
            if (r.outcome === "refreshed") out.refreshed += 1;
            else if (r.outcome === "failed") out.refreshFailed += 1;
            else if (r.outcome === "needs_reauth") { out.needsReauth += 1; continue; }
            // The row was just marked bad (unreadable credentials): no permit, no health record, no second event.
            if (r.outcome === "failed" && r.reason === "credentials_unreadable") continue;

            // HEALTH step.
            const conn = await getConnection(row.workspace_id, row.id);
            if (!conn || (conn.status !== "active" && conn.status !== "error")) continue;
            const adapter = getAdapter(conn.provider);
            const due = !conn.lastHealthCheckAt || conn.lastHealthCheckAt.getTime() <= now().getTime() - healthIntervalSeconds() * 1000;
            if (!adapter || !due) continue;
            // Read the token first: an unreadable row (a fresh one never went through the decrypt step above) is marked and skipped
            // without spending a permit or recording health.
            let tokens;
            try {
                tokens = await readTokens(conn.workspaceId, conn.id);
            } catch (err) {
                if (!(err instanceof SecretBoxError)) throw err;
                await recordRowFailure(conn.workspaceId, conn.id, "credentials_unreadable", { toError: true, once: true, log, now });
                continue;
            }
            // Readable now: a leftover `credentials_unreadable` mark is cleared (the row is active again) instead of waiting for the next refresh.
            if (conn.lastError === "credentials_unreadable") await clearUnreadableMark(conn.workspaceId, conn.id);
            // A health check is a provider call: it needs a permit like any other, and without a limiter it is not made (fail closed).
            const permit = limiter ? await limiter.tryAcquire(conn.provider, conn.id) : null;
            if (!permit?.allowed) {
                // Remember when to ask again, so rows waiting for a permit do not come back first in every sweep and starve the others.
                const wait = Math.max(permit?.retryAfterMs ?? 0, 60_000);
                await execute(`UPDATE integration_connections SET next_health_at = ? WHERE workspace_id = ? AND id = ?`, [new Date(now().getTime() + wait), conn.workspaceId, conn.id]);
                out.healthSkipped += 1;
                continue;
            }

            let result: HealthResult;
            try {
                result = await adapter.healthCheck({ connection: conn, accessToken: tokens?.accessToken ?? null, signal: AbortSignal.timeout(20_000) });
            } catch (err: any) {
                result = { status: "degraded", message: "health check failed" };
                log?.warn?.({ connectionId: conn.id, provider: conn.provider, err: String(err?.message ?? err).slice(0, 120) }, "[integrations] health check threw");
            }
            out.healthChecked += 1;
            if (result.status !== "healthy") out.healthUnhealthy += 1;
            await recordHealth(conn, result, now(), log);
            if (result.authFailed) {
                const forced = await refreshConnection(conn.workspaceId, conn.id, { force: true, log });
                if (forced.outcome === "needs_reauth") out.needsReauth += 1;
                else if (forced.outcome === "refreshed") out.refreshed += 1;
            }
        } catch (err: any) {
            // Anything else (a database blip between steps, ...) is not this row's fault: log it and leave the row alone for a minute, so it
            // cannot come back first in every sweep, but do not count a failure against it.
            log?.error?.({ connectionId: row.id, err: String(err?.message ?? err).slice(0, 200) }, "[integrations] sweep step failed");
            await backOffBriefly(row.workspace_id, row.id, now()).catch(() => undefined);
        }
    }
    return out;
}

// ---- Redis lock -----------------------------------------------------------------------------------------------------------

export interface LockRedis {
    set(key: string, value: string, ...args: (string | number)[]): Promise<unknown>;
    eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

const UNLOCK_LUA = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;
const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => {
    let t: NodeJS.Timeout;
    p.catch(() => undefined);
    return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error("redis timeout")), ms); })]).finally(() => clearTimeout(t));
};

export const SWEEP_LOCK_KEY = () => `${redisPrefix()}:sweep:lock`;

/** Runs `fn` only if this process wins the lock. Returns null when another process holds it or Redis does not answer. */
export async function withSweepLock<T>(redis: LockRedis, ttlMs: number, fn: () => Promise<T>): Promise<T | null> {
    const token = randomUUID();
    const key = SWEEP_LOCK_KEY();
    try {
        if ((await withTimeout(redis.set(key, token, "PX", ttlMs, "NX"), 2000)) !== "OK") return null;
    } catch { return null; }
    try {
        return await fn();
    } finally {
        await withTimeout(redis.eval(UNLOCK_LUA, 1, key, token), 2000).catch(() => undefined);
    }
}

export interface Scheduler { stop: () => void }

/** First run after `firstDelayMs`, then every `intervalMs`, each under the Redis lock. Timers are unref'd. */
export function startSweepScheduler(redis: LockRedis, o: { log?: Log; intervalMs: number; firstDelayMs: number; budgetMs?: number; run?: (opts: SweepOptions) => Promise<SweepResult> }): Scheduler {
    let stopped = false;
    let timer: NodeJS.Timeout | null = null;
    const budgetMs = o.budgetMs ?? 240_000;
    const tick = async () => {
        if (stopped) return;
        try {
            const res = await withSweepLock(redis, budgetMs + 60_000, () => (o.run ?? runHealthSweep)({ log: o.log, budgetMs }));
            if (res && (res.refreshed || res.refreshFailed || res.needsReauth || res.healthChecked)) o.log?.info?.(res, "[integrations] sweep finished");
        } catch (err: any) {
            o.log?.error?.({ err: String(err?.message ?? err).slice(0, 200) }, "[integrations] sweep failed");
        }
        if (!stopped) { timer = setTimeout(tick, o.intervalMs); timer.unref?.(); }
    };
    timer = setTimeout(tick, o.firstDelayMs);
    timer.unref?.();
    return { stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}
