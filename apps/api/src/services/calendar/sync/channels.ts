/**
 * Google push-notification channels (calendar_watch_channels, migration 50).
 *
 * Lifecycle: a calendar that is selected for availability gets a channel (events.watch). Google never renews it, so before it
 * expires (RENEW_BEFORE_EXPIRY_MS) a NEW channel with a new id is created, and only then the old one is stopped; for a short time
 * both are live. A channel is stopped when the calendar is unselected or the connection is disconnected, and treated as stopped
 * locally when Google no longer accepts our token (it expires by itself within its ttl).
 *
 * Secrets: the per-channel token is generated here, handed to Google, and kept only as a SHA-256 hash. Google's resource id is
 * stored encrypted (it is needed to stop the channel) and hashed (used to verify notifications). The row is written BEFORE the
 * call to Google, because Google may deliver its first `sync` message before the watch call returns.
 *
 * The webhook (handleNotification) trusts nothing in a notification except its headers: it finds the channel by id, checks the
 * token (constant time) and the resource id, ignores stopped or expired channels, ignores a repeated or older message number
 * (replay and out-of-order), rate-limits per channel, and only then marks the calendar as needing a sync. It never calls Google.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { canEncryptSecrets, decryptSecret, encryptSecret } from "../../../lib/secret-box.js";
import { fromDb, isMissingTable, safeEqualHex, sha256Hex, toDb } from "../../booking/common.js";
import { getCalendarProvider, isSyncProvider, ProviderError } from "../provider.js";
import { RENEW_BEFORE_EXPIRY_MS, watchTtlSeconds, webhookAddress } from "./config.js";
import { requestCalendarSync } from "./request.js";
import type { SyncTarget } from "./state.js";

export interface ChannelRow {
    id: string;
    workspaceId: string;
    connectionId: string;
    calendarId: string;
    channelId: string;
    status: "pending" | "active" | "stopping" | "stopped" | "expired" | "failed";
    expiresAt: number | null;
    lastMessageNumber: number;
    hasResource: boolean;
}

const resourceContext = (workspaceId: string, channelId: string) => `calendar_watch_channels/${workspaceId}/${channelId}/resource`;

function toChannel(r: any): ChannelRow {
    const exp = fromDb(r.expires_at);
    return {
        id: r.id,
        workspaceId: r.workspace_id,
        connectionId: r.connection_id,
        calendarId: r.calendar_id,
        channelId: r.channel_id,
        status: r.status,
        expiresAt: Number.isFinite(exp) ? exp : null,
        lastMessageNumber: Number(r.last_message_number),
        hasResource: !!r.resource_id_enc,
    };
}

export async function listChannels(workspaceId: string, calendarId: string, statuses: string[] = ["pending", "active", "stopping"]): Promise<ChannelRow[]> {
    const rows = await query<any>(
        `SELECT * FROM calendar_watch_channels WHERE workspace_id = ? AND calendar_id = ? AND status IN (${statuses.map(() => "?").join(",")}) ORDER BY created_at`,
        [workspaceId, calendarId, ...statuses],
    );
    return rows.map(toChannel);
}

export type CreateResult = { created: true; channelId: string } | { created: false; reason: "disabled" | "no_https" | "encryption_unavailable" | "no_sync_provider" | "failed"; error?: string };

/** Creates a channel for the calendar. Never throws for provider trouble: the result says why nothing was created. */
export async function createChannel(target: SyncTarget, opts: { now?: number; address?: string | null } = {}): Promise<CreateResult> {
    const address = opts.address === undefined ? webhookAddress() : opts.address;
    if (!address) return { created: false, reason: "no_https" };
    if (!canEncryptSecrets()) return { created: false, reason: "encryption_unavailable" };
    let provider;
    try {
        provider = getCalendarProvider(target.conn.provider);
    } catch {
        return { created: false, reason: "no_sync_provider" };
    }
    if (!isSyncProvider(provider)) return { created: false, reason: "no_sync_provider" };

    const channelId = `gp-${randomUUID()}`;
    const token = randomBytes(32).toString("base64url");
    const rowId = randomUUID();
    await execute(
        `INSERT INTO calendar_watch_channels (id, workspace_id, connection_id, calendar_id, channel_id, token_hash, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
        [rowId, target.workspaceId, target.connectionId, target.calendarId, channelId, sha256Hex(token)],
    );
    try {
        const info = await provider.watchEvents(target.conn, target.externalCalendarId, { channelId, token, address, ttlSeconds: watchTtlSeconds() });
        await execute(
            `UPDATE calendar_watch_channels SET status = 'active', resource_id_hash = ?, resource_id_enc = ?, expires_at = ? WHERE workspace_id = ? AND id = ? AND status = 'pending'`,
            [sha256Hex(info.resourceId), encryptSecret(info.resourceId, { context: resourceContext(target.workspaceId, channelId) }), toDb(Date.parse(info.expiresAt)), target.workspaceId, rowId],
        );
        return { created: true, channelId };
    } catch (err) {
        await execute(`UPDATE calendar_watch_channels SET status = 'failed', stopped_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [target.workspaceId, rowId]);
        if (err instanceof ProviderError && err.code === "auth_revoked") throw err; // the caller handles a broken connection
        return { created: false, reason: "failed", error: err instanceof ProviderError ? err.code : "internal_error" };
    }
}

/** Stops one channel at the provider and records it. A channel that cannot be stopped now stays `stopping` and is retried. */
export async function stopChannelRow(target: Pick<SyncTarget, "workspaceId" | "conn">, ch: ChannelRow): Promise<"stopped" | "stopping"> {
    const done = () => execute(`UPDATE calendar_watch_channels SET status = 'stopped', stopped_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [ch.workspaceId, ch.id]);
    if (ch.status === "pending" || !ch.hasResource) {
        await done();
        return "stopped";
    }
    const row = await queryOne<any>(`SELECT resource_id_enc FROM calendar_watch_channels WHERE workspace_id = ? AND id = ?`, [ch.workspaceId, ch.id]);
    let resourceId: string;
    try {
        resourceId = decryptSecret(row.resource_id_enc, { context: resourceContext(ch.workspaceId, ch.channelId) });
    } catch {
        await done(); // unreadable: it cannot be stopped, it will expire
        return "stopped";
    }
    try {
        const provider = getCalendarProvider(target.conn.provider);
        if (!isSyncProvider(provider)) throw new ProviderError("invalid", "no sync provider", false);
        await provider.stopChannel(target.conn, { channelId: ch.channelId, resourceId });
        await done();
        return "stopped";
    } catch (err) {
        if (err instanceof ProviderError && (err.code === "auth_revoked" || err.code === "invalid")) {
            await done(); // without a valid token Google cannot be told; the channel dies at its expiry and its notifications are ignored
            return "stopped";
        }
        await execute(`UPDATE calendar_watch_channels SET status = 'stopping' WHERE workspace_id = ? AND id = ? AND status IN ('active','stopping')`, [ch.workspaceId, ch.id]);
        return "stopping";
    }
}

export async function stopCalendarChannels(target: SyncTarget): Promise<number> {
    let n = 0;
    for (const ch of await listChannels(target.workspaceId, target.calendarId)) {
        await stopChannelRow(target, ch);
        n++;
    }
    return n;
}

/** Marks every channel of a connection stopped without calling Google (its token is gone). */
export async function forgetConnectionChannels(workspaceId: string, connectionId: string): Promise<void> {
    await execute(`UPDATE calendar_watch_channels SET status = 'stopped', stopped_at = NOW(3) WHERE workspace_id = ? AND connection_id = ? AND status IN ('pending','active','stopping')`, [workspaceId, connectionId]);
}

export async function deleteConnectionChannels(workspaceId: string, connectionId: string): Promise<void> {
    await execute(`DELETE FROM calendar_watch_channels WHERE workspace_id = ? AND connection_id = ?`, [workspaceId, connectionId]);
}

export async function deleteCalendarChannels(workspaceId: string, calendarId: string): Promise<void> {
    await execute(`DELETE FROM calendar_watch_channels WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
}

/**
 * Makes sure the calendar has a live channel that does not expire within the renewal margin: creates one when it has none, or a
 * replacement when the live one is about to expire (then stops the old one). Returns what it did.
 */
export async function ensureChannel(target: SyncTarget, now = Date.now()): Promise<"ok" | "created" | "renewed" | "skipped" | "failed"> {
    const live = (await listChannels(target.workspaceId, target.calendarId, ["active", "pending"])).filter((c) => c.status === "pending" ? true : (c.expiresAt ?? 0) > now);
    const healthy = live.some((c) => c.status === "active" && (c.expiresAt ?? 0) - now > RENEW_BEFORE_EXPIRY_MS);
    if (healthy) return "ok";
    const res = await createChannel(target, { now });
    if (!res.created) return res.reason === "failed" ? "failed" : "skipped";
    // the replacement is live: retire what it replaces
    for (const old of live) if (old.channelId !== res.channelId && old.status === "active") await stopChannelRow(target, old);
    return live.some((c) => c.status === "active") ? "renewed" : "created";
}

/** Channels that ran past their expiry without being renewed: recorded as expired (their calendar is re-synced by the caller). */
export async function expireOverdueChannels(): Promise<number> {
    const res = await execute(`UPDATE calendar_watch_channels SET status = 'expired', stopped_at = NOW(3) WHERE status IN ('active','pending') AND expires_at IS NOT NULL AND expires_at < NOW(3)`);
    return res.affectedRows ?? 0;
}

/** Channels left in `stopping` (the stop call failed earlier). */
export async function listStoppingChannels(limit = 100): Promise<ChannelRow[]> {
    const rows = await query<any>(`SELECT * FROM calendar_watch_channels WHERE status = 'stopping' ORDER BY updated_at LIMIT ${Math.min(limit, 500)}`);
    return rows.map(toChannel);
}

/** Active channels that expire within the margin (or already did): the renewal cron's worklist. */
export async function listChannelsDueForRenewal(now = Date.now(), limit = 200): Promise<ChannelRow[]> {
    const rows = await query<any>(
        `SELECT * FROM calendar_watch_channels WHERE status = 'active' AND expires_at < ? ORDER BY expires_at LIMIT ${Math.min(limit, 500)}`,
        [toDb(now + RENEW_BEFORE_EXPIRY_MS)],
    );
    return rows.map(toChannel);
}

// ── the webhook ──────────────────────────────────────────────────────────────────────────────────────────────────

export type NotificationOutcome =
    | { accepted: true; sync: "requested" | "none"; reason?: "sync_message" | "rate_limited" }
    | { accepted: false; reason: "bad_headers" | "unknown_channel" | "bad_token" | "bad_resource" | "inactive" | "expired" | "replay" | "error" };

const CHANNEL_ID_RE = /^[A-Za-z0-9_\-+/=.:]{1,64}$/;

/** A small per-channel limiter (in memory, per process): a verified channel may notify 30 times a minute; the rest are dropped, the sync is already requested. */
const buckets = new Map<string, { count: number; windowStart: number }>();
export const CHANNEL_LIMIT_PER_MINUTE = 30;
export function resetChannelLimiter(): void {
    buckets.clear();
}
function withinChannelLimit(channelId: string, now: number): boolean {
    const b = buckets.get(channelId);
    if (!b || now - b.windowStart >= 60_000) {
        if (buckets.size > 5000) buckets.clear();
        buckets.set(channelId, { count: 1, windowStart: now });
        return true;
    }
    b.count++;
    return b.count <= CHANNEL_LIMIT_PER_MINUTE;
}

const header = (headers: Record<string, unknown>, name: string): string | null => {
    const v = headers[name];
    const s = Array.isArray(v) ? v[0] : v;
    return typeof s === "string" && s.length > 0 && s.length <= 300 ? s : null;
};

/**
 * Handles one Google notification. `headers` are the request headers (lowercase names). Never throws; the route answers 200 for
 * every outcome except an internal error, so a forger learns nothing from the answer.
 */
export async function handleNotification(headers: Record<string, unknown>, now = Date.now()): Promise<NotificationOutcome> {
    const channelId = header(headers, "x-goog-channel-id");
    const token = header(headers, "x-goog-channel-token");
    const resource = header(headers, "x-goog-resource-id");
    const state = header(headers, "x-goog-resource-state");
    const numberRaw = header(headers, "x-goog-message-number");
    if (!channelId || !CHANNEL_ID_RE.test(channelId) || !numberRaw || !/^\d{1,15}$/.test(numberRaw)) return { accepted: false, reason: "bad_headers" };
    const messageNumber = Number(numberRaw);
    try {
        const row = await queryOne<any>(`SELECT * FROM calendar_watch_channels WHERE channel_id = ?`, [channelId]);
        if (!row) return { accepted: false, reason: "unknown_channel" };
        // Both the token and the resource id are compared in constant time, and the token is required: a channel without a valid token never counts.
        if (!token || !safeEqualHex(sha256Hex(token), row.token_hash)) return { accepted: false, reason: "bad_token" };
        if (row.resource_id_hash && !(resource && safeEqualHex(sha256Hex(resource), row.resource_id_hash))) return { accepted: false, reason: "bad_resource" };
        if (row.status !== "active" && row.status !== "pending" && row.status !== "stopping") return { accepted: false, reason: "inactive" };
        const exp = fromDb(row.expires_at);
        if (Number.isFinite(exp) && exp < now) return { accepted: false, reason: "expired" };
        // A repeated or older message number is a replay or an out-of-order delivery: the sync it asks for is already requested or done
        // (message N is sent after every change that message N-1 announced). One conditional UPDATE decides, even for concurrent duplicates.
        const bumped = await execute(
            `UPDATE calendar_watch_channels SET last_message_number = ?, notification_count = notification_count + 1, last_notified_at = NOW(3) WHERE workspace_id = ? AND id = ? AND last_message_number < ?`,
            [messageNumber, row.workspace_id, row.id, messageNumber],
        );
        if ((bumped.affectedRows ?? 0) === 0) return { accepted: false, reason: "replay" };
        if (state === "sync") return { accepted: true, sync: "none", reason: "sync_message" };
        if (!withinChannelLimit(channelId, now)) return { accepted: true, sync: "none", reason: "rate_limited" };
        await requestCalendarSync(row.workspace_id, row.calendar_id);
        return { accepted: true, sync: "requested" };
    } catch (err: any) {
        if (isMissingTable(err)) return { accepted: false, reason: "unknown_channel" };
        return { accepted: false, reason: "error" };
    }
}
