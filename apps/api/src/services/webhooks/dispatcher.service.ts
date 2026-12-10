/**
 * The outbound webhook dispatcher (migration 220). It is a DB-polling loop, deliberately not a queue job and not in cron-scheduler.ts:
 *
 *   fan-out   reads NEW rows of activity_events (by created_at, then id: never occurred_at, which a producer can set to any date) and, for
 *             every active endpoint of the same workspace whose subscription matches, inserts one webhook_deliveries row. INSERT IGNORE on
 *             the unique (endpoint_id, event_id) makes it idempotent, so a replay, a crash between two steps or two API instances are harmless.
 *             Events are read once they are `settleSeconds` old so a slow insert cannot commit behind the cursor. Events older than
 *             `maxBacklogSeconds` are skipped (turning the dispatcher on, or back on, never floods an endpoint with history), and an
 *             endpoint never receives events from before it was created.
 *   deliver   takes due rows (status pending, next_attempt_at passed), claims each with a short lock so two instances never send the same
 *             row, POSTs the JSON signed with HMAC-SHA256 (lib/webhook-signing.ts) through the public-address guard, and records the outcome:
 *             delivered, or a retry with exponential backoff, or failed after the last attempt. Consecutive failures count on the endpoint;
 *             at the limit it is switched off (active = 0) with a reason a person can read.
 *
 *   catch-up  an event can COMMIT after the cursor has moved past its created_at (created_at is taken when the insert starts, a slow or
 *             long transaction commits later). The forward scan would never see it, so every `catchUpIntervalSeconds` a second scan re-reads the
 *             last `catchUpOverlapSeconds` behind the cursor; the unique key makes the repeat free of duplicates. A commit later than the overlap is
 *             still missed (documented).
 *   limits    a dead endpoint cannot hold the loop: due rows are capped per endpoint per batch, an endpoint's rows go one after another and stop at
 *             its first failure, and different endpoints are sent in parallel. A healthy endpoint then keeps draining its own backlog within
 *             the tick (batch after batch) until the tick budget (`tickBudgetMs`) or the pass cap ends it, so a big import is not throttled to one
 *             batch per poll; an endpoint that failed or is still waiting on a timeout never delays the others.
 *   retention delivered and failed rows are deleted after WEBHOOK_DELIVERY_RETENTION_DAYS, at most once a day, from this loop.
 *
 * All times come from the database clock (NOW(3)), never the application clock, so every comparison uses one clock. The loop only runs when
 * OUTBOUND_WEBHOOKS_ENABLED=true (startDispatcher is a no-op otherwise).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { envFlag } from "../../lib/public-api-keys.js";
import { postPublicJson, type FetchPolicy } from "../../lib/public-fetch.js";
import {
    ATTEMPT_HEADER, EVENT_ID_HEADER, EVENT_TYPE_HEADER, SIGNATURE_HEADER, TEST_EVENT_TYPE, TIMESTAMP_HEADER,
    buildEventBody, buildTestBody, disableAfterFailures, matchesSubscription, maxAttempts, retryDelaySeconds, signatureHeaderValue, webhookEventName,
} from "../../lib/webhook-signing.js";
import { endpointSecret, parseEventTypes, type EndpointRow } from "./endpoints.service.js";

type Log = { warn?: (...a: any[]) => void; info?: (...a: any[]) => void; error?: (...a: any[]) => void };

export const webhooksEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => envFlag("OUTBOUND_WEBHOOKS_ENABLED", env);

export interface DispatcherConfig {
    /** activity events read per fan-out pass */
    eventBatch: number;
    /** deliveries sent per pass */
    deliveryBatch: number;
    /** how many are in flight at once */
    concurrency: number;
    maxAttempts: number;
    disableAfter: number;
    /** an event must be at least this old before it is fanned out */
    settleSeconds: number;
    /** events older than this are never fanned out */
    maxBacklogSeconds: number;
    /** how long a claimed delivery is locked (must exceed the request timeout) */
    lockSeconds: number;
    /** how far behind the cursor the catch-up scan looks (0 turns it off) */
    catchUpOverlapSeconds: number;
    /** how often the catch-up scan runs */
    catchUpIntervalSeconds: number;
    /** due rows taken per endpoint per batch */
    perEndpointBatch: number;
    /** a healthy endpoint keeps draining batches within one tick for at most this long (0: one batch per tick) */
    tickBudgetMs: number;
    /** and at most this many batches per endpoint per tick */
    tickMaxPasses: number;
    /** catch-up pages per run (a longer window resumes on the next run) */
    catchUpMaxPasses: number;
    /** delivered and failed rows older than this many days are deleted */
    retentionDays: number;
    requestTimeoutMs: number;
    /** the address guard the POST uses; tests pass a looser one to reach a local receiver */
    policy?: FetchPolicy;
    userAgent: string;
}

const num = (name: string, fallback: number, min: number, max: number, env: NodeJS.ProcessEnv): number => {
    const n = Number(env[name]);
    return Number.isFinite(n) && n >= min ? Math.min(Math.trunc(n), max) : fallback;
};

export function dispatcherConfig(env: NodeJS.ProcessEnv = process.env): DispatcherConfig {
    return {
        eventBatch: num("WEBHOOK_EVENT_BATCH", 200, 1, 2000, env),
        deliveryBatch: num("WEBHOOK_DELIVERY_BATCH", 200, 1, 2000, env),
        concurrency: num("WEBHOOK_CONCURRENCY", 5, 1, 50, env),
        maxAttempts: maxAttempts(env),
        disableAfter: disableAfterFailures(env),
        settleSeconds: num("WEBHOOK_SETTLE_SECONDS", 2, 0, 60, env),
        maxBacklogSeconds: num("WEBHOOK_MAX_BACKLOG_SECONDS", 3600, 60, 7 * 86400, env),
        lockSeconds: 60,
        catchUpOverlapSeconds: num("WEBHOOK_CATCHUP_OVERLAP_SECONDS", 60, 0, 3600, env),
        catchUpIntervalSeconds: num("WEBHOOK_CATCHUP_INTERVAL_SECONDS", 20, 1, 3600, env),
        perEndpointBatch: num("WEBHOOK_PER_ENDPOINT_BATCH", 25, 1, 200, env),
        tickBudgetMs: num("WEBHOOK_TICK_BUDGET_MS", 4000, 0, 60_000, env),
        tickMaxPasses: num("WEBHOOK_TICK_MAX_PASSES", 40, 1, 1000, env),
        catchUpMaxPasses: num("WEBHOOK_CATCHUP_MAX_PASSES", 50, 1, 1000, env),
        retentionDays: num("WEBHOOK_DELIVERY_RETENTION_DAYS", 30, 1, 3650, env),
        requestTimeoutMs: num("WEBHOOK_TIMEOUT_MS", 10_000, 1000, 30_000, env),
        // brand-neutral on purpose; a deployment can name itself
        userAgent: String(env.WEBHOOK_USER_AGENT ?? "").trim().slice(0, 100) || "Webhook-Dispatcher/1.0",
    };
}

// ---------------------------------------------------------------------------------------------------- fan-out

type StateRow = { cursor_created_at: Date; cursor_event_id: string };

const EVENT_COLUMNS = `id, workspace_id, actor_type, actor_id, entity_type, entity_id, action, payload_json, occurred_at, created_at, source`;

/**
 * One delivery row per (matching active endpoint of the event's workspace, event). Idempotent: INSERT IGNORE on the unique key.
 * With `skipExisting` (the catch-up scan, which re-reads events that were almost all fanned out already) the pairs that exist are found with one
 * SELECT per page and only the missing pairs are inserted, so a repeat scan costs reads, not one INSERT per pair.
 */
async function insertDeliveries(events: any[], opts: { skipExisting?: boolean } = {}): Promise<void> {
    const workspaces = [...new Set(events.map((e) => e.workspace_id as string))];
    const endpoints = (await query(
        `SELECT id, workspace_id, event_types, created_at FROM webhook_endpoints WHERE active = 1 AND workspace_id IN (${workspaces.map(() => "?").join(",")})`,
        workspaces,
    )) as { id: string; workspace_id: string; event_types: string; created_at: Date }[];
    const byWorkspace = new Map<string, { id: string; types: string[]; createdAt: number }[]>();
    for (const e of endpoints) {
        const list = byWorkspace.get(e.workspace_id) ?? [];
        list.push({ id: e.id, types: parseEventTypes(e.event_types), createdAt: new Date(e.created_at).getTime() });
        byWorkspace.set(e.workspace_id, list);
    }
    const pairs: { endpointId: string; ev: any; name: string }[] = [];
    for (const ev of events) {
        const name = webhookEventName(ev.action, ev.entity_type);
        for (const ep of byWorkspace.get(ev.workspace_id) ?? []) {
            if (ep.createdAt > new Date(ev.created_at).getTime()) continue; // the endpoint did not exist yet
            if (!matchesSubscription(name, ep.types)) continue;
            pairs.push({ endpointId: ep.id, ev, name });
        }
    }
    let missing = pairs;
    if (opts.skipExisting && pairs.length > 0) {
        const endpointIds = [...new Set(pairs.map((x) => x.endpointId))];
        const eventIds = [...new Set(pairs.map((x) => x.ev.id as string))];
        const have = new Set<string>();
        for (let i = 0; i < eventIds.length; i += 500) {
            const chunk = eventIds.slice(i, i + 500);
            const rows = (await query(
                `SELECT endpoint_id, event_id FROM webhook_deliveries WHERE endpoint_id IN (${endpointIds.map(() => "?").join(",")}) AND event_id IN (${chunk.map(() => "?").join(",")})`,
                [...endpointIds, ...chunk],
            )) as { endpoint_id: string; event_id: string }[];
            for (const r of rows) have.add(`${r.endpoint_id}|${r.event_id}`);
        }
        missing = pairs.filter((x) => !have.has(`${x.endpointId}|${x.ev.id}`));
    }
    for (const { endpointId, ev, name } of missing) {
        await execute(
            `INSERT IGNORE INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, next_attempt_at) VALUES (?, ?, ?, ?, ?, NOW(3))`,
            [randomUUID(), ev.workspace_id, endpointId, ev.id, name.slice(0, 96)],
        );
    }
}

/** One forward fan-out pass. Returns how many events it looked at (0: nothing new). */
export async function fanOutOnce(cfg: DispatcherConfig): Promise<number> {
    const state = (await queryOne(`SELECT cursor_created_at, cursor_event_id FROM webhook_dispatch_state WHERE id = 1 LIMIT 1`)) as StateRow | null;
    if (!state) {
        // first run ever: start from now, so enabling the dispatcher never replays history
        await execute(`INSERT IGNORE INTO webhook_dispatch_state (id, cursor_created_at, cursor_event_id) VALUES (1, NOW(3), '')`);
        return 0;
    }
    // never reach back further than the backlog limit: after the dispatcher was off for a while, old events are not sent
    const floor = (await queryOne(`SELECT (NOW(3) - INTERVAL ? SECOND) AS floor`, [cfg.maxBacklogSeconds])) as { floor: Date };
    let fromAt = state.cursor_created_at;
    let fromId = state.cursor_event_id;
    if (floor.floor.getTime() > fromAt.getTime()) { fromAt = floor.floor; fromId = ""; }

    const events = (await query(
        `SELECT ${EVENT_COLUMNS}
       FROM activity_events
       WHERE created_at >= ? AND (created_at > ? OR id > ?) AND created_at <= NOW(3) - INTERVAL ? SECOND
       ORDER BY created_at, id LIMIT ?`,
        [fromAt, fromAt, fromId, cfg.settleSeconds, cfg.eventBatch],
    )) as any[];
    if (events.length === 0) return 0;
    await insertDeliveries(events);
    const last = events[events.length - 1];
    // optimistic advance: a second instance that read the same position does the (idempotent) work again, and only one of them moves the cursor
    await execute(
        `UPDATE webhook_dispatch_state SET cursor_created_at = ?, cursor_event_id = ? WHERE id = 1 AND cursor_created_at = ? AND cursor_event_id = ?`,
        [last.created_at, last.id, state.cursor_created_at, state.cursor_event_id],
    );
    return events.length;
}

/** Where a catch-up run stopped, so the next run resumes there instead of starting at the window start again (a window longer than one run). */
export interface CatchUpProgress { afterAt: Date | null; afterId: string }
export const newCatchUpProgress = (): CatchUpProgress => ({ afterAt: null, afterId: "" });

/**
 * The catch-up scan: events whose created_at is behind the cursor but within the overlap window. They were skipped by the forward scan only if
 * they committed after the cursor passed them. Pages by (created_at, id) with `eventBatch` events a page and at most `catchUpMaxPasses` pages a
 * run; when the window is longer than that, `progress` keeps the position and the next run resumes there, so the tail of a big window is
 * reached (without `progress` every call starts at the window start). Pairs that already have a delivery are found with one SELECT a page and
 * not inserted again. The cursor is never moved by this scan. Returns how many events it looked at.
 */
export async function catchUpOnce(cfg: DispatcherConfig, progress: CatchUpProgress = newCatchUpProgress()): Promise<number> {
    if (cfg.catchUpOverlapSeconds <= 0) return 0;
    const state = (await queryOne(`SELECT cursor_created_at FROM webhook_dispatch_state WHERE id = 1 LIMIT 1`)) as { cursor_created_at: Date } | null;
    if (!state) return 0;
    let looked = 0;
    for (let pass = 0; pass < cfg.catchUpMaxPasses; pass++) {
        const events = (await query(
            progress.afterAt
                ? `SELECT ${EVENT_COLUMNS} FROM activity_events WHERE created_at >= GREATEST(?, NOW(3) - INTERVAL ? SECOND) AND (created_at > ? OR id > ?) AND created_at <= ? ORDER BY created_at, id LIMIT ?`
                : `SELECT ${EVENT_COLUMNS} FROM activity_events WHERE created_at >= NOW(3) - INTERVAL ? SECOND AND created_at <= ? ORDER BY created_at, id LIMIT ?`,
            progress.afterAt
                ? [progress.afterAt, cfg.catchUpOverlapSeconds, progress.afterAt, progress.afterId, state.cursor_created_at, cfg.eventBatch]
                : [cfg.catchUpOverlapSeconds, state.cursor_created_at, cfg.eventBatch],
        )) as any[];
        if (events.length === 0) { progress.afterAt = null; progress.afterId = ""; break; }
        await insertDeliveries(events, { skipExisting: true });
        looked += events.length;
        const last = events[events.length - 1];
        if (events.length < cfg.eventBatch) { progress.afterAt = null; progress.afterId = ""; break; } // reached the tail of the window
        progress.afterAt = last.created_at;
        progress.afterId = last.id;
    }
    return looked;
}

// ---------------------------------------------------------------------------------------------------- delivery

export interface SendOutcome {
    ok: boolean;
    status: number | null;
    error: string | null;
    durationMs: number;
}

/** Signs and POSTs one body. Never throws. */
export async function sendSigned(
    endpoint: Pick<EndpointRow, "id" | "url" | "secret_enc">,
    body: string,
    meta: { eventId: string; eventType: string; attempt: number },
    cfg: DispatcherConfig,
): Promise<SendOutcome> {
    const started = Date.now();
    let secret: string;
    try {
        secret = endpointSecret(endpoint);
    } catch {
        return { ok: false, status: null, error: "signing secret could not be read (rotate the secret)", durationMs: 0 };
    }
    const ts = Math.floor(Date.now() / 1000);
    const res = await postPublicJson(
        endpoint.url,
        body,
        {
            timeoutMs: cfg.requestTimeoutMs,
            headers: {
                "content-type": "application/json",
                "user-agent": cfg.userAgent,
                [SIGNATURE_HEADER]: signatureHeaderValue(secret, ts, body),
                [TIMESTAMP_HEADER]: String(ts),
                [EVENT_ID_HEADER]: meta.eventId,
                [EVENT_TYPE_HEADER]: meta.eventType,
                [ATTEMPT_HEADER]: String(meta.attempt),
            },
        },
        cfg.policy,
    );
    return { ok: res.ok, status: res.status, error: res.ok ? null : (res.error ?? "failed"), durationMs: Date.now() - started };
}

/** The test ping: sent now, signed like a real event, not stored in the delivery history and not counted as a failure. */
export async function sendTestPing(endpoint: EndpointRow, cfg: DispatcherConfig = dispatcherConfig()): Promise<SendOutcome & { eventId: string }> {
    const eventId = randomUUID();
    const body = buildTestBody(endpoint.workspace_id, eventId);
    const outcome = await sendSigned(endpoint, body, { eventId, eventType: TEST_EVENT_TYPE, attempt: 1 }, cfg);
    return { ...outcome, eventId };
}

async function claim(id: string, cfg: DispatcherConfig): Promise<boolean> {
    const res = await execute(
        `UPDATE webhook_deliveries SET locked_until = NOW(3) + INTERVAL ? SECOND
       WHERE id = ? AND status = 'pending' AND next_attempt_at <= NOW(3) AND (locked_until IS NULL OR locked_until < NOW(3))`,
        [cfg.lockSeconds, id],
    );
    return (res.affectedRows ?? 0) > 0;
}

async function deliverOne(d: any, cfg: DispatcherConfig, log?: Log): Promise<"delivered" | "retry" | "failed" | "parked" | "skipped"> {
    if (!(await claim(d.id, cfg))) return "skipped";
    const endpoint = (await queryOne(`SELECT * FROM webhook_endpoints WHERE id = ? AND workspace_id = ? LIMIT 1`, [d.endpoint_id, d.workspace_id])) as EndpointRow | null;
    if (!endpoint || !endpoint.active) {
        await execute(`UPDATE webhook_deliveries SET status = 'failed', last_error = 'endpoint is off or deleted', locked_until = NULL WHERE id = ?`, [d.id]);
        return "parked";
    }
    const event = (await queryOne(
        `SELECT id, workspace_id, actor_type, actor_id, entity_type, entity_id, action, payload_json, occurred_at, created_at, source
       FROM activity_events WHERE id = ? AND workspace_id = ? LIMIT 1`,
        [d.event_id, d.workspace_id],
    )) as any;
    if (!event) {
        await execute(`UPDATE webhook_deliveries SET status = 'failed', last_error = 'event no longer exists', locked_until = NULL WHERE id = ?`, [d.id]);
        return "parked";
    }
    const entities = ((await query(
        `SELECT entity_type AS type, entity_id AS id FROM activity_event_entities WHERE event_id = ? AND workspace_id = ? ORDER BY entity_type, entity_id LIMIT 25`,
        [d.event_id, d.workspace_id],
    )) as { type: string; id: string }[]);
    const attempt = Number(d.attempt) + 1;
    const outcome = await sendSigned(endpoint, buildEventBody(event, entities), { eventId: d.event_id, eventType: d.event_type, attempt }, cfg);

    if (outcome.ok) {
        await execute(
            `UPDATE webhook_deliveries SET status = 'delivered', attempt = ?, last_status_code = ?, last_error = NULL, delivered_at = NOW(3), locked_until = NULL WHERE id = ?`,
            [attempt, outcome.status, d.id],
        );
        await execute(`UPDATE webhook_endpoints SET consecutive_failures = 0, last_success_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [endpoint.id, endpoint.workspace_id]);
        return "delivered";
    }

    const error = (outcome.error ?? "failed").slice(0, 500);
    const giveUp = attempt >= cfg.maxAttempts;
    if (giveUp) {
        await execute(`UPDATE webhook_deliveries SET status = 'failed', attempt = ?, last_status_code = ?, last_error = ?, locked_until = NULL WHERE id = ?`, [attempt, outcome.status, error, d.id]);
    } else {
        await execute(
            `UPDATE webhook_deliveries SET attempt = ?, last_status_code = ?, last_error = ?, locked_until = NULL, next_attempt_at = NOW(3) + INTERVAL ? SECOND WHERE id = ?`,
            [attempt, outcome.status, error, retryDelaySeconds(attempt), d.id],
        );
    }
    await execute(`UPDATE webhook_endpoints SET consecutive_failures = consecutive_failures + 1, last_failure_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [endpoint.id, endpoint.workspace_id]);
    const off = await execute(
        `UPDATE webhook_endpoints SET active = 0, disabled_at = NOW(3), disabled_reason = ?
       WHERE id = ? AND workspace_id = ? AND active = 1 AND consecutive_failures >= ?`,
        [`Turned off automatically after ${cfg.disableAfter} failed deliveries in a row. Last error: ${error}`.slice(0, 255), endpoint.id, endpoint.workspace_id, cfg.disableAfter],
    );
    if ((off.affectedRows ?? 0) > 0) log?.warn?.({ endpointId: endpoint.id, workspaceId: endpoint.workspace_id }, "[WEBHOOKS] endpoint turned off after repeated failures");
    return giveUp ? "failed" : "retry";
}

const DUE_COLUMNS = `id, workspace_id, endpoint_id, event_id, event_type, attempt`;
const DUE_WHERE = `status = 'pending' AND next_attempt_at <= NOW(3) AND (locked_until IS NULL OR locked_until < NOW(3))`;

/**
 * Sends the due rows. The first batch of every endpoint comes from one query: at most `perEndpointBatch` rows per endpoint (SQL window), so one
 * endpoint with a long queue cannot crowd out the rest. Each endpoint is then a lane. Lanes run in parallel (`concurrency` at a time). A lane
 * sends its rows one after another and STOPS AT ITS FIRST FAILURE, so a dead endpoint costs one timeout per tick, not one per row. A lane whose
 * batch was all delivered and full asks for its own next batch and goes on, while the tick budget (`tickBudgetMs`, 0 = one batch only) and the
 * pass cap (`tickMaxPasses`) allow (the budget is also checked before every row, so a slow receiver ends the lane too): a healthy endpoint with a big backlog drains within the tick. Lanes are independent: a failed or hanging
 * endpoint never delays another endpoint's continuation. Returns how many deliveries it tried.
 */
export async function deliverDue(cfg: DispatcherConfig, log?: Log): Promise<number> {
    const started = Date.now();
    const first = (await query(
        `SELECT ${DUE_COLUMNS} FROM (
         SELECT ${DUE_COLUMNS}, next_attempt_at, ROW_NUMBER() OVER (PARTITION BY endpoint_id ORDER BY next_attempt_at, id) AS rn
           FROM webhook_deliveries WHERE ${DUE_WHERE}
       ) t WHERE rn <= ? ORDER BY next_attempt_at, id LIMIT ?`,
        [cfg.perEndpointBatch, cfg.deliveryBatch],
    )) as any[];
    const lanes = new Map<string, any[]>();
    for (const d of first) {
        const g = lanes.get(d.endpoint_id) ?? [];
        g.push(d);
        lanes.set(d.endpoint_id, g);
    }
    const queue = [...lanes.entries()];
    let next = 0;
    let tried = 0;
    const runLane = async (endpointId: string, firstRows: any[]) => {
        let rows = firstRows;
        for (let pass = 1; rows.length > 0; pass++) {
            let allDelivered = true;
            for (const d of rows) {
                // the budget is checked before EVERY row (not only between batches): a receiver that answers 2xx slowly cannot hold the tick. The lane
                // stops here and its remaining rows stay pending and unclaimed for the next tick; the tick is bounded by the budget plus one request timeout.
                if (cfg.tickBudgetMs > 0 && Date.now() - started >= cfg.tickBudgetMs) return;
                const r = await deliverOne(d, cfg, log).catch((err: any) => {
                    log?.error?.({ err: err?.message, deliveryId: d.id }, "[WEBHOOKS] delivery crashed");
                    return "skipped" as const;
                });
                if (r !== "skipped" && r !== "parked") tried++;
                if (r === "retry" || r === "failed") { allDelivered = false; break; } // this endpoint failed: leave the rest for a later tick
                if (r === "skipped") allDelivered = false;                              // another instance holds a row: do not race it
            }
            const more = allDelivered && rows.length >= cfg.perEndpointBatch && cfg.tickBudgetMs > 0 && pass < cfg.tickMaxPasses && Date.now() - started < cfg.tickBudgetMs;
            if (!more) return;
            rows = (await query(
                `SELECT ${DUE_COLUMNS} FROM webhook_deliveries WHERE endpoint_id = ? AND ${DUE_WHERE} ORDER BY next_attempt_at, id LIMIT ?`,
                [endpointId, cfg.perEndpointBatch],
            )) as any[];
        }
    };
    const worker = async () => {
        while (next < queue.length) {
            const [endpointId, rows] = queue[next++]!;
            await runLane(endpointId, rows);
        }
    };
    await Promise.all(Array.from({ length: Math.min(cfg.concurrency, queue.length) }, worker));
    return tried;
}

/** Deletes delivered and failed rows older than the retention. Pending rows are never touched. Returns how many it deleted. */
export async function purgeOldDeliveries(cfg: DispatcherConfig): Promise<number> {
    let total = 0;
    for (let i = 0; i < 200; i++) {
        const res = await execute(
            `DELETE FROM webhook_deliveries WHERE status IN ('delivered', 'failed') AND updated_at < NOW(3) - INTERVAL ? DAY LIMIT 5000`,
            [cfg.retentionDays],
        );
        const n = res.affectedRows ?? 0;
        total += n;
        if (n < 5000) break;
    }
    return total;
}

export interface TickSchedule { catchUpAt: number; purgeAt: number; catchUp?: CatchUpProgress }

/** One full tick: fan out what is new (a few passes at most), catch up when due, deliver what is due, purge once a day. */
export async function dispatchTick(cfg: DispatcherConfig, log?: Log, sched: TickSchedule = { catchUpAt: 0, purgeAt: 0 }): Promise<{ events: number; deliveries: number }> {
    let events = 0;
    for (let pass = 0; pass < 5; pass++) {
        const n = await fanOutOnce(cfg);
        events += n;
        if (n < cfg.eventBatch) break;
    }
    const now = Date.now();
    if (now - sched.catchUpAt >= cfg.catchUpIntervalSeconds * 1000) {
        sched.catchUpAt = now;
        sched.catchUp ??= newCatchUpProgress();
        await catchUpOnce(cfg, sched.catchUp);
    }
    const deliveries = await deliverDue(cfg, log);
    if (now - sched.purgeAt >= 24 * 3600 * 1000) {
        sched.purgeAt = now;
        try {
            const purged = await purgeOldDeliveries(cfg);
            if (purged > 0) log?.info?.({ purged, retentionDays: cfg.retentionDays }, "[WEBHOOKS] old deliveries purged");
        } catch (err: any) {
            log?.warn?.({ err: err?.message }, "[WEBHOOKS] delivery purge failed");
        }
    }
    return { events, deliveries };
}

/**
 * Starts the polling loop and returns a stop function. A no-op (returns a no-op stop) unless OUTBOUND_WEBHOOKS_ENABLED=true. One tick at a time per
 * process; a database error (migration 220 not applied yet, say) is logged at most once a minute and the loop carries on.
 */
export function startDispatcher(log: Log, env: NodeJS.ProcessEnv = process.env): () => void {
    if (!webhooksEnabled(env)) return () => {};
    const cfg = dispatcherConfig(env);
    const intervalMs = num("WEBHOOK_DISPATCH_INTERVAL_MS", 5000, 500, 60_000, env);
    let running = false;
    let lastError = 0;
    const sched: TickSchedule = { catchUpAt: 0, purgeAt: 0 };
    const timer = setInterval(async () => {
        if (running) return;
        running = true;
        try {
            await dispatchTick(cfg, log, sched);
        } catch (err: any) {
            if (Date.now() - lastError > 60_000) {
                lastError = Date.now();
                log.error?.({ err: err?.message }, "[WEBHOOKS] dispatcher tick failed");
            }
        } finally {
            running = false;
        }
    }, intervalMs);
    timer.unref?.();
    log.info?.({ intervalMs }, "[WEBHOOKS] outbound webhook dispatcher started");
    return () => clearInterval(timer);
}
