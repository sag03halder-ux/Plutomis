/**
 * Persistence of the sync state (calendar_sync_state, migration 50) and the lookup of what a sync needs to know about a
 * calendar. Every statement carries workspace_id. Times that must agree with each other use the database clock (NOW(3)),
 * the same clock that writes created_at and updated_at.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb } from "../../booking/common.js";
import type { CalendarConnectionRef, ProviderName } from "../provider.js";
import { LOCK_MS } from "./config.js";

export type SyncStatus = "pending" | "ok" | "error" | "needs_reconnect" | "no_access";

export interface SyncTarget {
    workspaceId: string;
    connectionId: string;
    /** calendars.id */
    calendarId: string;
    /** the calendar's id at the provider (for Google an address or "primary") */
    externalCalendarId: string;
    timeZone: string | null;
    accessRole: string;
    isPrimary: boolean;
    showTitles: boolean;
    selected: boolean;
    /** the connection's owner, who is also the host of the bookings on this calendar */
    hostUserId: string;
    connectionStatus: "active" | "revoked" | "error";
    conn: CalendarConnectionRef;
}

export interface SyncStateRow {
    id: string;
    workspaceId: string;
    connectionId: string;
    calendarId: string;
    syncToken: string | null;
    status: SyncStatus;
    lastError: string | null;
    consecutiveFailures: number;
    lastSyncedAt: number | null;
    lastFullSyncAt: number | null;
    syncRequestedAt: number | null;
    nextAttemptAt: number | null;
    lockedUntil: number | null;
}

const ms = (v: unknown) => {
    const n = fromDb(v);
    return Number.isFinite(n) ? n : null;
};

function toTarget(r: any): SyncTarget {
    return {
        workspaceId: r.workspace_id,
        connectionId: r.connection_id,
        calendarId: r.id,
        externalCalendarId: r.external_id,
        timeZone: r.time_zone ?? null,
        accessRole: r.access_role,
        isPrimary: Number(r.is_primary) === 1,
        showTitles: Number(r.show_titles) === 1,
        selected: Number(r.selected_for_availability) === 1,
        hostUserId: r.user_id,
        connectionStatus: r.conn_status,
        conn: { id: r.connection_id, workspaceId: r.workspace_id, userId: r.user_id, provider: r.provider as ProviderName, accountEmail: r.account_email },
    };
}

const TARGET_SQL = `SELECT c.id, c.workspace_id, c.connection_id, c.external_id, c.time_zone, c.access_role, c.is_primary, c.show_titles, c.selected_for_availability,
        k.user_id, k.provider, k.account_email, k.status AS conn_status
   FROM calendars c JOIN calendar_connections k ON k.workspace_id = c.workspace_id AND k.id = c.connection_id`;

export async function loadTarget(workspaceId: string, calendarId: string): Promise<SyncTarget | null> {
    const row = await queryOne<any>(`${TARGET_SQL} WHERE c.workspace_id = ? AND c.id = ?`, [workspaceId, calendarId]);
    return row ? toTarget(row) : null;
}

export async function listTargets(workspaceId: string, connectionId: string): Promise<SyncTarget[]> {
    const rows = await query<any>(`${TARGET_SQL} WHERE c.workspace_id = ? AND c.connection_id = ? ORDER BY c.is_primary DESC, c.id`, [workspaceId, connectionId]);
    return rows.map(toTarget);
}

function toState(r: any): SyncStateRow {
    return {
        id: r.id,
        workspaceId: r.workspace_id,
        connectionId: r.connection_id,
        calendarId: r.calendar_id,
        syncToken: r.sync_token ?? null,
        status: r.status,
        lastError: r.last_error ?? null,
        consecutiveFailures: Number(r.consecutive_failures),
        lastSyncedAt: ms(r.last_synced_at),
        lastFullSyncAt: ms(r.last_full_sync_at),
        syncRequestedAt: ms(r.sync_requested_at),
        nextAttemptAt: ms(r.next_attempt_at),
        lockedUntil: ms(r.locked_until),
    };
}

export async function getState(workspaceId: string, calendarId: string): Promise<SyncStateRow | null> {
    const row = await queryOne<any>(`SELECT * FROM calendar_sync_state WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
    return row ? toState(row) : null;
}

export async function ensureState(workspaceId: string, connectionId: string, calendarId: string): Promise<void> {
    await execute(`INSERT IGNORE INTO calendar_sync_state (id, workspace_id, connection_id, calendar_id) VALUES (?, ?, ?, ?)`, [randomUUID(), workspaceId, connectionId, calendarId]);
}

export async function deleteState(workspaceId: string, calendarId: string): Promise<void> {
    await execute(`DELETE FROM calendar_sync_state WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
}

/** Marks that a sync is wanted. Durable: the cron picks it up even if the queue never ran. Returns whether the calendar has a state row. */
export async function markSyncRequested(workspaceId: string, calendarId: string): Promise<boolean> {
    const res = await execute(`UPDATE calendar_sync_state SET sync_requested_at = NOW(3) WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
    return (res.affectedRows ?? 0) > 0;
}

/** Takes the lease. Exactly one of any number of concurrent callers gets true. Clears the "requested" marker: a request that arrives while the sync runs sets it again. */
export async function claimSync(workspaceId: string, calendarId: string, owner: string): Promise<boolean> {
    const res = await execute(
        `UPDATE calendar_sync_state
            SET locked_until = DATE_ADD(NOW(3), INTERVAL ? SECOND), lock_owner = ?, last_attempt_at = NOW(3), sync_requested_at = NULL
          WHERE workspace_id = ? AND calendar_id = ? AND (locked_until IS NULL OR locked_until < NOW(3))`,
        [Math.floor(LOCK_MS / 1000), owner, workspaceId, calendarId],
    );
    return (res.affectedRows ?? 0) === 1;
}

export async function completeSync(workspaceId: string, calendarId: string, owner: string, syncToken: string, full: boolean): Promise<void> {
    await execute(
        `UPDATE calendar_sync_state
            SET sync_token = ?, status = 'ok', last_error = NULL, consecutive_failures = 0, last_synced_at = NOW(3), next_attempt_at = NULL,
                locked_until = NULL, lock_owner = NULL${full ? ", last_full_sync_at = NOW(3)" : ""}
          WHERE workspace_id = ? AND calendar_id = ? AND lock_owner = ?`,
        [syncToken, workspaceId, calendarId, owner],
    );
}

export async function failSync(
    workspaceId: string, calendarId: string, owner: string,
    f: { status: Exclude<SyncStatus, "ok" | "pending">; error: string; retryInSeconds: number | null; clearToken?: boolean },
): Promise<void> {
    await execute(
        `UPDATE calendar_sync_state
            SET status = ?, last_error = ?, consecutive_failures = consecutive_failures + 1,
                next_attempt_at = ${f.retryInSeconds === null ? "NULL" : "DATE_ADD(NOW(3), INTERVAL ? SECOND)"},
                locked_until = NULL, lock_owner = NULL${f.clearToken ? ", sync_token = NULL" : ""}
          WHERE workspace_id = ? AND calendar_id = ? AND lock_owner = ?`,
        [f.status, f.error.slice(0, 250), ...(f.retryInSeconds === null ? [] : [Math.max(1, Math.floor(f.retryInSeconds))]), workspaceId, calendarId, owner],
    );
}

/** Forget the token so the next sync is a full one. */
export async function resetSyncToken(workspaceId: string, calendarId: string): Promise<void> {
    await execute(`UPDATE calendar_sync_state SET sync_token = NULL WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
}

export async function markConnectionNeedsReconnect(workspaceId: string, connectionId: string): Promise<void> {
    await execute(
        `UPDATE calendar_sync_state SET status = 'needs_reconnect', last_error = 'auth_revoked', next_attempt_at = NULL, locked_until = NULL, lock_owner = NULL
          WHERE workspace_id = ? AND connection_id = ?`,
        [workspaceId, connectionId],
    );
}

/** A reconnect clears the broken state so polling and channels resume. The sync token is dropped: changes made while we were blind are found by a full sync. */
export async function markConnectionReconnected(workspaceId: string, connectionId: string): Promise<void> {
    await execute(
        `UPDATE calendar_sync_state SET status = 'pending', last_error = NULL, consecutive_failures = 0, next_attempt_at = NULL, sync_requested_at = NOW(3), reauth_notified_at = NULL, sync_token = NULL
          WHERE workspace_id = ? AND connection_id = ? AND status = 'needs_reconnect'`,
        [workspaceId, connectionId],
    );
}

/**
 * One "needs reconnect" notice per connection per day. The first state row of the connection (lowest id) is the claim: the
 * conditional UPDATE on that single row is atomic, so concurrent workers send one notice between them.
 */
export async function claimReauthNotice(workspaceId: string, connectionId: string): Promise<boolean> {
    const first = await queryOne<any>(`SELECT id FROM calendar_sync_state WHERE workspace_id = ? AND connection_id = ? ORDER BY id LIMIT 1`, [workspaceId, connectionId]);
    if (!first) return true; // nothing to remember the notice in; better one notice too many than none
    const res = await execute(
        `UPDATE calendar_sync_state SET reauth_notified_at = NOW(3)
          WHERE workspace_id = ? AND id = ? AND (reauth_notified_at IS NULL OR reauth_notified_at < DATE_SUB(NOW(3), INTERVAL 1 DAY))`,
        [workspaceId, first.id],
    );
    return (res.affectedRows ?? 0) > 0;
}

export interface SyncViewRow {
    calendarId: string;
    status: SyncStatus | "syncing" | "polling" | "off";
    lastSyncedAt: string | null;
    error: string | null;
    watching: boolean;
}

/** What the connection and calendar routes show: one entry per calendar of the connection. */
export async function syncViewForConnection(workspaceId: string, connectionId: string, selectedIds: Set<string>, webhookConfigured: boolean): Promise<Map<string, SyncViewRow>> {
    const rows = await query<any>(
        `SELECT s.calendar_id, s.status, s.last_synced_at, s.last_error, (s.locked_until IS NOT NULL AND s.locked_until > NOW(3)) AS running,
                (SELECT COUNT(*) FROM calendar_watch_channels w WHERE w.workspace_id = s.workspace_id AND w.calendar_id = s.calendar_id AND w.status = 'active' AND w.expires_at > NOW(3)) AS channels
           FROM calendar_sync_state s WHERE s.workspace_id = ? AND s.connection_id = ?`,
        [workspaceId, connectionId],
    );
    const out = new Map<string, SyncViewRow>();
    for (const r of rows) {
        const last = ms(r.last_synced_at);
        const watching = Number(r.channels) > 0;
        let status: SyncViewRow["status"] = r.status;
        if (Number(r.running) === 1) status = "syncing";
        else if (r.status === "ok" && !watching && !webhookConfigured) status = "polling";
        out.set(r.calendar_id, { calendarId: r.calendar_id, status, lastSyncedAt: last === null ? null : new Date(last).toISOString(), error: r.last_error ?? null, watching });
    }
    for (const id of selectedIds) if (!out.has(id)) out.set(id, { calendarId: id, status: "pending", lastSyncedAt: null, error: null, watching: false });
    return out;
}
