/**
 * The mirror of Google events (calendar_external_events, migration 50).
 *
 * What is stored: the event id, etag and Google's `updated`, UTC start and end, all-day flag, busy or free, status, event type,
 * and the id of the booking the event belongs to. NOT stored: attendee addresses, descriptions, locations, links, and the
 * title unless the calendar's owner turned show_titles on (and never for an event that is a booking, which has its own record).
 *
 * Ordering: an older version never overwrites a newer one (`updated_remote_at`), so a notification or a page that arrives late
 * is harmless. A cancelled event keeps its row as a tombstone until the purge, so a stale "confirmed" version cannot bring it
 * back. The mirror is a cache for the in-app calendar and for the slot engine when free/busy is unavailable; free/busy stays the
 * source of truth when a booking is confirmed.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import type { SyncedEvent } from "../provider.js";
import { fromDb, marks, toDb, withTransaction } from "../../booking/common.js";
import { MIRROR_DAYS_AHEAD, MIRROR_DAYS_BACK, MIRROR_FRESH_MS } from "./config.js";
import type { SyncTarget } from "./state.js";

const DAY = 24 * 3600_000;
const CHUNK = 100;

export interface MirrorStats {
    inserted: number;
    updated: number;
    removed: number;
    skippedStale: number;
}

const chunks = <T>(list: T[], n: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
    return out;
};

export const windowOf = (now: number) => ({ from: now - MIRROR_DAYS_BACK * DAY, to: now + MIRROR_DAYS_AHEAD * DAY });

/** Applies one sync result to the mirror in a single transaction. `full` replaces the calendar's mirror. */
export async function applyToMirror(target: SyncTarget, events: SyncedEvent[], opts: { full: boolean; now?: number }): Promise<MirrorStats> {
    const now = opts.now ?? Date.now();
    const win = windowOf(now);
    const stats: MirrorStats = { inserted: 0, updated: 0, removed: 0, skippedStale: 0 };
    const ws = target.workspaceId;

    return withTransaction(async (tx) => {
        if (opts.full) {
            const res: any = await tx.query(`DELETE FROM calendar_external_events WHERE workspace_id = ? AND calendar_id = ?`, [ws, target.calendarId]);
            stats.removed += Number(res?.affectedRows ?? 0);
        }
        // the existing rows of the events in this batch (for the ordering check)
        const existing = new Map<string, { id: string; etag: string | null; updated: number | null; status: string; booking_id: string | null }>();
        if (!opts.full) {
            for (const part of chunks(events, 500)) {
                const rows = await tx.query(
                    `SELECT id, external_event_id, etag, updated_remote_at, status, booking_id FROM calendar_external_events WHERE workspace_id = ? AND calendar_id = ? AND external_event_id IN (${marks(part)})`,
                    [ws, target.calendarId, ...part.map((e) => e.externalEventId)],
                );
                for (const r of rows) {
                    const u = fromDb(r.updated_remote_at);
                    existing.set(r.external_event_id, { id: r.id, etag: r.etag ?? null, updated: Number.isFinite(u) ? u : null, status: r.status, booking_id: r.booking_id ?? null });
                }
            }
        }
        // which events are bookings' own events
        const bookingOf = new Map<string, string>();
        for (const part of chunks(events, 500)) {
            const rows = await tx.query(
                `SELECT id, external_event_id FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND external_event_id IN (${marks(part)})`,
                [ws, target.hostUserId, ...part.map((e) => e.externalEventId)],
            );
            for (const r of rows) bookingOf.set(r.external_event_id, r.id);
        }

        const upserts: SyncedEvent[] = [];
        const dropIds: string[] = [];
        for (const e of events) {
            const prev = existing.get(e.externalEventId);
            const incoming = e.updatedAt ? Date.parse(e.updatedAt) : null;
            if (prev && prev.updated !== null && incoming !== null && incoming < prev.updated) {
                stats.skippedStale++;
                continue;
            }
            if (prev && e.etag && prev.etag === e.etag && prev.status === e.status && (prev.booking_id ?? null) === (bookingOf.get(e.externalEventId) ?? null)) {
                continue; // the same version again (a duplicate delivery)
            }
            if (e.status === "cancelled") {
                // a tombstone is only worth keeping for an event we hold
                if (prev) {
                    await tx.query(`UPDATE calendar_external_events SET status = 'cancelled', etag = ?, updated_remote_at = COALESCE(?, updated_remote_at), summary = NULL WHERE workspace_id = ? AND id = ?`, [e.etag, e.updatedAt ? toDb(Date.parse(e.updatedAt)) : null, ws, prev.id]);
                    stats.updated++;
                }
                continue;
            }
            if (!e.startsAt || !e.endsAt) continue;
            const s = Date.parse(e.startsAt);
            const en = Date.parse(e.endsAt);
            if (!Number.isFinite(s) || !Number.isFinite(en)) continue;
            const inWindow = en > win.from && s < win.to;
            if (!inWindow && !bookingOf.has(e.externalEventId)) {
                if (prev) dropIds.push(prev.id); // moved out of the window
                continue;
            }
            upserts.push(e);
        }

        if (dropIds.length > 0) {
            for (const part of chunks(dropIds, 500)) {
                const res: any = await tx.query(`DELETE FROM calendar_external_events WHERE workspace_id = ? AND id IN (${marks(part)})`, [ws, ...part]);
                stats.removed += Number(res?.affectedRows ?? 0);
            }
        }
        for (const part of chunks(upserts, CHUNK)) {
            const values: unknown[] = [];
            const rows = part.map((e) => {
                const bookingId = bookingOf.get(e.externalEventId) ?? null;
                values.push(
                    randomUUID(), ws, target.connectionId, target.calendarId, e.externalEventId, e.etag, e.updatedAt ? toDb(Date.parse(e.updatedAt)) : null,
                    e.status, toDb(Date.parse(e.startsAt as string)), toDb(Date.parse(e.endsAt as string)), e.allDay ? 1 : 0, e.transparency, e.eventType.slice(0, 24),
                    target.showTitles && !bookingId ? e.summary : null, bookingId,
                );
                if (existing.has(e.externalEventId)) stats.updated++;
                else stats.inserted++;
                return "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
            });
            await tx.query(
                `INSERT INTO calendar_external_events (id, workspace_id, connection_id, calendar_id, external_event_id, etag, updated_remote_at, status, starts_at, ends_at, is_all_day, transparency, event_type, summary, booking_id)
                 VALUES ${rows.join(",")}
                 ON DUPLICATE KEY UPDATE etag = VALUES(etag), updated_remote_at = VALUES(updated_remote_at), status = VALUES(status), starts_at = VALUES(starts_at), ends_at = VALUES(ends_at),
                   is_all_day = VALUES(is_all_day), transparency = VALUES(transparency), event_type = VALUES(event_type), summary = VALUES(summary), booking_id = VALUES(booking_id)`,
                values,
            );
        }
        return stats;
    });
}

/** Titles off: forget every stored title of the calendar. */
export async function clearTitles(workspaceId: string, calendarId: string): Promise<void> {
    await execute(`UPDATE calendar_external_events SET summary = NULL WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
}

export async function deleteMirror(workspaceId: string, calendarId: string): Promise<void> {
    await execute(`DELETE FROM calendar_external_events WHERE workspace_id = ? AND calendar_id = ?`, [workspaceId, calendarId]);
}

export async function deleteMirrorForConnection(workspaceId: string, connectionId: string): Promise<void> {
    await execute(`DELETE FROM calendar_external_events WHERE workspace_id = ? AND connection_id = ?`, [workspaceId, connectionId]);
}

/** Daily: remove tombstones older than a week and events entirely outside the window (bookings' own events stay). */
export async function purgeMirror(now = Date.now()): Promise<number> {
    const win = windowOf(now);
    const a: any = await execute(`DELETE FROM calendar_external_events WHERE status = 'cancelled' AND updated_at < DATE_SUB(NOW(3), INTERVAL 7 DAY)`);
    const b: any = await execute(`DELETE FROM calendar_external_events WHERE booking_id IS NULL AND (ends_at < ? OR starts_at > ?)`, [toDb(win.from), toDb(win.to)]);
    return Number(a.affectedRows ?? 0) + Number(b.affectedRows ?? 0);
}

// ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface MirrorBlock {
    id: string;
    calendar_id: string;
    external_event_id: string;
    starts_at: string;
    ends_at: string;
    all_day: boolean;
    status: "confirmed" | "tentative";
    transparency: "busy" | "free";
    event_type: string;
    /** only the calendar's owner, and only when show_titles is on */
    title: string | null;
    /** the booking this Google event belongs to: the calendar page hides the duplicate */
    booking_id: string | null;
    owner_user_id: string;
    is_mine: boolean;
}

/**
 * Blocks for the in-app calendar. Everyone sees their own calendars; owners and admins also see the other members' blocks, as
 * busy time without titles. Cancelled events are never returned.
 */
export async function listMirrorBlocks(workspaceId: string, p: { from: number; to: number; userId: string; role: string; hostUserId?: string | null; limit?: number }): Promise<MirrorBlock[]> {
    const admin = p.role === "owner" || p.role === "admin";
    const scope = p.hostUserId ? p.hostUserId : admin ? null : p.userId;
    if (scope !== null && scope !== p.userId && !admin) return [];
    const rows = await query<any>(
        `SELECT e.id, e.calendar_id, e.external_event_id, e.starts_at, e.ends_at, e.is_all_day, e.status, e.transparency, e.event_type, e.summary, e.booking_id, k.user_id
           FROM calendar_external_events e
           JOIN calendars c ON c.workspace_id = e.workspace_id AND c.id = e.calendar_id
           JOIN calendar_connections k ON k.workspace_id = c.workspace_id AND k.id = c.connection_id
          WHERE e.workspace_id = ? AND e.status <> 'cancelled' AND e.starts_at < ? AND e.ends_at > ? AND c.selected_for_availability = 1 AND k.status = 'active'
            ${scope === null ? "" : "AND k.user_id = ?"}
          ORDER BY e.starts_at, e.id LIMIT ${Math.min(Math.max(p.limit ?? 1000, 1), 2000)}`,
        [workspaceId, toDb(p.to), toDb(p.from), ...(scope === null ? [] : [scope])],
    );
    return rows.map((r) => ({
        id: r.id,
        calendar_id: r.calendar_id,
        external_event_id: r.external_event_id,
        starts_at: new Date(fromDb(r.starts_at)).toISOString(),
        ends_at: new Date(fromDb(r.ends_at)).toISOString(),
        all_day: Number(r.is_all_day) === 1,
        status: r.status,
        transparency: r.transparency,
        event_type: r.event_type,
        title: r.user_id === p.userId ? (r.summary ?? null) : null,
        booking_id: r.booking_id ?? null,
        owner_user_id: r.user_id,
        is_mine: r.user_id === p.userId,
    }));
}

/**
 * Busy intervals from the mirror for the slot engine's fallback, or null when the mirror cannot be trusted: a calendar that is
 * not synced, not "ok", not synced within MIRROR_FRESH_MS, or a window beyond what the mirror holds.
 */
export async function mirrorBusyIfFresh(
    workspaceId: string, connectionId: string, externalCalendarIds: string[], from: number, to: number, now = Date.now(),
): Promise<{ start: number; end: number }[] | null> {
    if (externalCalendarIds.length === 0) return null;
    const win = windowOf(now);
    if (from < win.from || to > win.to) return null;
    let cals: any[];
    try {
        cals = await query<any>(
            `SELECT c.id, c.external_id, s.status, s.last_synced_at FROM calendars c LEFT JOIN calendar_sync_state s ON s.workspace_id = c.workspace_id AND s.calendar_id = c.id
              WHERE c.workspace_id = ? AND c.connection_id = ? AND c.external_id IN (${marks(externalCalendarIds)})`,
            [workspaceId, connectionId, ...externalCalendarIds],
        );
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE") return null;
        throw err;
    }
    const known = new Map(cals.map((c) => [c.external_id, c]));
    for (const id of externalCalendarIds) {
        const c = known.get(id);
        if (!c || c.status !== "ok") return null;
        const last = fromDb(c.last_synced_at);
        if (!Number.isFinite(last) || now - last > MIRROR_FRESH_MS) return null;
    }
    const rows = await query<any>(
        `SELECT starts_at, ends_at FROM calendar_external_events
          WHERE workspace_id = ? AND calendar_id IN (${marks(cals)}) AND status <> 'cancelled' AND transparency = 'busy' AND starts_at < ? AND ends_at > ?`,
        [workspaceId, ...cals.map((c) => c.id), toDb(to), toDb(from)],
    );
    return rows.map((r) => ({ start: fromDb(r.starts_at), end: fromDb(r.ends_at) }));
}
