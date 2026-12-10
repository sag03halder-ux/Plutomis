/**
 * What a change made in Google Calendar means for bookings (stage K3).
 *
 * A booking is linked to its Google event by `bookings.external_event_id`. After every sync the changed events are compared with
 * the bookings of the calendar's owner:
 *
 *   deleted in Google          the booking is cancelled (cancelled_by `external`), unless the meeting is already over (audit only).
 *   moved in Google            the booking takes the new time (ics_sequence + 1), with an audit event, an activity event and a
 *                              notification. It becomes `needs_attention` when the new time collides with another booking or
 *                              hold of the host (`external_moved_conflict`), or when the attendee cannot have been told by
 *                              Google (no confirmed email address: `external_moved_notify_attendee`). With a confirmed email
 *                              the invitation copy in the attendee's calendar moves with the event, so the booking stays confirmed.
 *   attendee declined          `needs_attention` (`external_attendee_declined`); cleared again if the attendee changes the answer.
 *   a new busy event overlaps  `needs_attention` (`external_conflict`); cleared when the overlap is gone. A meeting is never
 *                              cancelled automatically because of an overlap.
 *   all-day / untimed change   `needs_attention` (`external_event_changed`), times untouched.
 *
 * Idempotence: the version of the event that was applied is stored on the booking (external_etag, external_updated_at). The same
 * etag again (a duplicate notification) and an older `updated` (a late one) are ignored; audit and activity rows carry the etag in
 * their source_ref, so even a replay after a crash writes nothing twice. Bookings that are being written by Plutomis itself
 * (pending, pending_update, pending_cancel) are skipped, and before a suspected move is applied the event is read again, so a sync
 * that raced with our own reschedule can never revert it.
 * Nothing here ever cancels a meeting because of a provider or sync error.
 */
import { execute, query } from "@plutomis/db";
import type { CalendarSyncProvider, SyncedEvent } from "../provider.js";
import { fromDb, isDuplicateKey, marks, toDb } from "../../booking/common.js";
import type { BookingActor } from "../../booking/common.js";
import { activity, auditEvent, casUpdate, emitHook, loadBooking, shapeBooking, tellHost } from "../../booking/bookings.service.js";
import type { BookingRow } from "../../booking/bookings.service.js";
import { MIRROR_DAYS_AHEAD } from "./config.js";
import type { SyncTarget } from "./state.js";

const SYSTEM: BookingActor = { type: "system" };
const DAY = 24 * 3600_000;
const MINUTE = 60_000;
/** A booking younger than this may still be in the middle of its own create; its event is not judged yet. */
const SETTLE_MS = 2 * MINUTE;

export const REASON = {
    movedConflict: "external_moved_conflict",
    movedNotify: "external_moved_notify_attendee",
    declined: "external_attendee_declined",
    conflict: "external_conflict",
    changed: "external_event_changed",
    cancelled: "cancelled_in_google",
} as const;

export interface LinkStats {
    linked: number;
    moved: number;
    cancelled: number;
    declined: number;
    conflicts: number;
    cleared: number;
    duplicates: number;
    stale: number;
}

const emptyStats = (): LinkStats => ({ linked: 0, moved: 0, cancelled: 0, declined: 0, conflicts: 0, cleared: 0, duplicates: 0, stale: 0 });

const startMs = (b: BookingRow) => fromDb(b.starts_at);
const endMs = (b: BookingRow) => fromDb(b.ends_at);
const dbOrNull = (iso: string | null) => (iso && Number.isFinite(Date.parse(iso)) ? toDb(Date.parse(iso)) : null);
const versionKey = (e: { etag: string | null; updatedAt: string | null }) => (e.etag ?? e.updatedAt ?? "v").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60);

async function recordVersion(workspaceId: string, bookingId: string, e: SyncedEvent) {
    // not a user-visible change: no version bump
    await execute(`UPDATE bookings SET external_etag = ?, external_updated_at = ? WHERE workspace_id = ? AND id = ?`, [e.etag, dbOrNull(e.updatedAt), workspaceId, bookingId]);
}

/** Google's `responseStatus` in the words the booking stores. Anything unknown counts as "no answer yet". */
export function storedResponse(status: string | null | undefined): "accepted" | "declined" | "tentative" | "needs_action" | null {
    if (!status) return null;
    if (status === "accepted" || status === "declined" || status === "tentative") return status;
    return "needs_action";
}

/** Keeps the attendee's answer on the booking. Like the version, this is not a user-visible change: no version bump. */
async function recordResponse(workspaceId: string, row: BookingRow, answer: string | null, now: number): Promise<void> {
    const next = storedResponse(answer);
    if (!next || next === (row.attendee_response ?? null)) return;
    await execute(`UPDATE bookings SET attendee_response = ?, attendee_response_at = ? WHERE workspace_id = ? AND id = ?`, [next, toDb(now), workspaceId, row.id]);
}

/** True when another active booking or an active hold of someone else touches [start, end). */
async function overlapsOthers(workspaceId: string, row: BookingRow, start: number, end: number, now: number): Promise<boolean> {
    const b = await query<any>(
        `SELECT id FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN ('pending','confirmed','needs_attention') AND id <> ? AND starts_at < ? AND ends_at > ? LIMIT 1`,
        [workspaceId, row.host_user_id, row.id, toDb(end), toDb(start)],
    );
    if (b.length > 0) return true;
    const h = await query<any>(
        `SELECT lead_id FROM slot_holds WHERE workspace_id = ? AND host_user_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ? AND starts_at < ? AND ends_at > ?`,
        [workspaceId, row.host_user_id, toDb(now), toDb(end), toDb(start)],
    );
    return h.some((x) => !(row.lead_id && x.lead_id === row.lead_id));
}

async function flagAttention(workspaceId: string, row: BookingRow, reason: string, ref: string, payload: Record<string, unknown>, title: string, prefix: string): Promise<boolean> {
    const ok = await casUpdate(workspaceId, row.id, ["confirmed"], { status: "needs_attention", status_reason: reason });
    if (!ok) return false;
    const fresh = await loadBooking(workspaceId, row.id);
    await auditEvent(workspaceId, row.id, "needs_attention", SYSTEM, `${ref}:attention`, { reason, ...payload });
    await activity(workspaceId, fresh, "needs_attention", SYSTEM, `${ref}:attention`, { reason, ...payload });
    await tellHost(workspaceId, fresh, SYSTEM, "meeting_needs_attention", title, prefix);
    await emitHook("needs_attention", { workspaceId, booking: shapeBooking(fresh), actor: SYSTEM });
    return true;
}

// ── deleted ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function handleDeleted(workspaceId: string, row: BookingRow, e: { etag: string | null; updatedAt: string | null }, now: number, stats: LinkStats): Promise<void> {
    const ref = `deleted:${versionKey(e)}`;
    if (endMs(row) <= now) {
        // the meeting already happened: keep the booking (it may still need an outcome), only note the deletion
        await auditEvent(workspaceId, row.id, "external_deleted", SYSTEM, ref, { after_end: true });
        return;
    }
    const ok = await casUpdate(workspaceId, row.id, [row.status], {
        status: "cancelled",
        cancelled_by: "external",
        cancelled_at: toDb(now),
        status_reason: REASON.cancelled,
        ics_sequence: Number(row.ics_sequence) + 1,
        external_sync_state: "synced",
        external_etag: e.etag,
        external_updated_at: dbOrNull(e.updatedAt),
    });
    if (!ok) return;
    await execute(`UPDATE slot_holds SET released_at = ?, release_reason = 'released' WHERE workspace_id = ? AND booking_id = ? AND released_at IS NULL`, [toDb(now), workspaceId, row.id]);
    const fresh = await loadBooking(workspaceId, row.id);
    await auditEvent(workspaceId, row.id, "cancelled", SYSTEM, "cancelled", { by: "external", reason: REASON.cancelled });
    await activity(workspaceId, fresh, "cancelled", SYSTEM, "cancelled", { by: "external", reason: REASON.cancelled });
    await tellHost(workspaceId, fresh, SYSTEM, "meeting_canceled", "A meeting was cancelled in Google Calendar", "Cancelled in Google Calendar:");
    await emitHook("cancelled", { workspaceId, booking: shapeBooking(fresh), actor: SYSTEM });
    stats.cancelled++;
}

// ── moved ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function handleMoved(workspaceId: string, row: BookingRow, to: { start: number; end: number }, e: SyncedEvent, now: number, stats: LinkStats): Promise<void> {
    const from = { start: startMs(row), end: endMs(row) };
    const ref = `moved:${versionKey(e)}`;
    const conflict = await overlapsOthers(workspaceId, row, to.start, to.end, now);
    const reachable = !!row.attendee_email && Number(row.attendee_email_confirmed) === 1;
    let status = row.status as string;
    let reason: string | null = row.status_reason ?? null;
    if (conflict) {
        status = "needs_attention";
        reason = REASON.movedConflict;
    } else if (!reachable) {
        status = "needs_attention";
        reason = REASON.movedNotify;
    }
    const set: Record<string, unknown> = {
        starts_at: toDb(to.start),
        ends_at: toDb(to.end),
        ics_sequence: Number(row.ics_sequence) + 1,
        external_sync_state: "synced",
        external_etag: e.etag,
        external_updated_at: dbOrNull(e.updatedAt),
        status,
        status_reason: reason,
    };
    let applied = false;
    try {
        applied = await casUpdate(workspaceId, row.id, [row.status], set);
    } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        // another active booking of this host starts at exactly the new time: keep our row's time, flag it, say what Google has
        delete set.starts_at;
        delete set.ends_at;
        delete set.ics_sequence;
        set.status = "needs_attention";
        set.status_reason = REASON.movedConflict;
        applied = await casUpdate(workspaceId, row.id, [row.status], set);
        status = "needs_attention";
        reason = REASON.movedConflict;
    }
    if (!applied) return;
    const fresh = await loadBooking(workspaceId, row.id);
    const payload = { from: new Date(from.start).toISOString(), to: new Date(to.start).toISOString(), conflict, attendee_reachable: reachable };
    await auditEvent(workspaceId, row.id, "moved_externally", SYSTEM, ref, payload);
    await activity(workspaceId, fresh, "rescheduled", SYSTEM, ref, { ...payload, by: "external" });
    await tellHost(workspaceId, fresh, SYSTEM, "meeting_rescheduled", "A meeting was moved in Google Calendar", "Moved in Google Calendar:");
    if (status === "needs_attention" && row.status !== "needs_attention") {
        await auditEvent(workspaceId, row.id, "needs_attention", SYSTEM, `${ref}:attention`, { reason });
        await activity(workspaceId, fresh, "needs_attention", SYSTEM, `${ref}:attention`, { reason });
        await tellHost(workspaceId, fresh, SYSTEM, "meeting_needs_attention", "A moved meeting needs your attention", conflict ? "Moved onto another meeting:" : "Tell the attendee about the new time:");
        await emitHook("needs_attention", { workspaceId, booking: shapeBooking(fresh), actor: SYSTEM });
    }
    await emitHook("rescheduled", { workspaceId, booking: shapeBooking(fresh), actor: SYSTEM });
    stats.moved++;
}

// ── one booking against its event ───────────────────────────────────────────────────────────────────────────────

async function applyToBooking(target: SyncTarget, provider: CalendarSyncProvider, row: BookingRow, e: SyncedEvent, now: number, stats: LinkStats): Promise<void> {
    const ws = target.workspaceId;
    // Plutomis is still writing this booking, or it is over: nothing to compare
    if (row.status !== "confirmed" && row.status !== "needs_attention") return;
    if (row.external_sync_state === "pending_update" || row.external_sync_state === "pending_cancel") return;
    // the same or an older version of the event than the one already applied
    const appliedAt = row.external_updated_at ? fromDb(row.external_updated_at) : NaN;
    if (e.etag && e.etag === row.external_etag) {
        stats.duplicates++;
        return;
    }
    if (e.updatedAt && Number.isFinite(appliedAt) && Date.parse(e.updatedAt) < appliedAt) {
        stats.stale++;
        return;
    }
    stats.linked++;

    if (e.status === "cancelled") {
        await handleDeleted(ws, row, e, now, stats);
        return;
    }

    let current = row;
    // 1. time
    if (e.allDay || !e.startsAt || !e.endsAt) {
        if (current.status === "confirmed") await flagAttention(ws, current, REASON.changed, `changed:${versionKey(e)}`, { all_day: e.allDay }, "A meeting changed in Google Calendar", "Changed in Google Calendar:");
    } else {
        const s = Date.parse(e.startsAt);
        const en = Date.parse(e.endsAt);
        if (s !== startMs(current) || en !== endMs(current)) {
            // read the event again: a sync that raced with our own reschedule must never revert it
            const fresh = await provider.getEvent(target.conn, target.externalCalendarId, current.external_event_id);
            if (!fresh || fresh.status === "cancelled") {
                await handleDeleted(ws, current, e, now, stats);
                return;
            }
            const fs = Date.parse(fresh.startsAt);
            const fe = Date.parse(fresh.endsAt);
            if (Number.isFinite(fs) && Number.isFinite(fe) && (fs !== startMs(current) || fe !== endMs(current))) {
                // our own row may have changed while we looked: take the row as it is now
                current = await loadBooking(ws, current.id);
                if (current.external_sync_state === "pending_update" || current.external_sync_state === "pending_cancel") return;
                if (fs !== startMs(current) || fe !== endMs(current)) await handleMoved(ws, current, { start: fs, end: fe }, e, now, stats);
                current = await loadBooking(ws, current.id);
            }
        }
    }
    if (current.status === "cancelled") return;

    // 2. the attendee's answer
    const attendee = current.attendee_email ? String(current.attendee_email).toLowerCase() : null;
    const answer = attendee ? e.attendeeResponses.find((a) => a.email === attendee)?.status ?? null : null;
    await recordResponse(ws, current, answer, now);
    if (answer === "declined") {
        await auditEvent(ws, current.id, "attendee_declined", SYSTEM, `declined:${versionKey(e)}`, {});
        if (current.status === "confirmed") {
            if (await flagAttention(ws, current, REASON.declined, `declined:${versionKey(e)}`, {}, "An attendee declined a meeting", "Declined in Google Calendar:")) stats.declined++;
        }
    } else if (current.status === "needs_attention" && current.status_reason === REASON.declined) {
        if (await casUpdate(ws, current.id, ["needs_attention"], { status: "confirmed", status_reason: null })) {
            await auditEvent(ws, current.id, "attendee_response_changed", SYSTEM, `answer:${versionKey(e)}`, { answer });
            stats.cleared++;
        }
    }
    await recordVersion(ws, current.id, e);
}

// ── entry point ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Applies a batch of synced events (already written to the mirror) to the owner's bookings. `full` means the batch is a complete
 * list of the window, so a linked booking whose event is missing from it is checked at the provider (a deletion that happened while
 * the sync token was lost is invisible otherwise).
 */
export async function applyEventsToBookings(target: SyncTarget, provider: CalendarSyncProvider, events: SyncedEvent[], opts: { full: boolean; now?: number }): Promise<LinkStats> {
    const now = opts.now ?? Date.now();
    const ws = target.workspaceId;
    const stats = emptyStats();
    const byId = new Map(events.map((e) => [e.externalEventId, e]));

    // 1. events that ARE bookings
    const linked = new Map<string, BookingRow>();
    const ids = [...byId.keys()];
    for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        const rows = await query<BookingRow>(`SELECT * FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND external_event_id IN (${marks(part)})`, [ws, target.hostUserId, ...part]);
        for (const r of rows) linked.set(r.external_event_id, r);
    }
    for (const [eventId, row] of linked) await applyToBooking(target, provider, row, byId.get(eventId) as SyncedEvent, now, stats);

    // 2. a full list: bookings of this calendar that the list does not contain
    if (opts.full) {
        const calendarIds = target.isPrimary ? [target.externalCalendarId, "primary"] : [target.externalCalendarId];
        const open = await query<BookingRow>(
            `SELECT * FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND external_calendar_id IN (${marks(calendarIds)}) AND external_event_id IS NOT NULL
                AND status IN ('confirmed','needs_attention') AND external_sync_state IN ('synced','none') AND ends_at > ? AND starts_at < ? AND created_at < DATE_SUB(NOW(3), INTERVAL ? SECOND)`,
            [ws, target.hostUserId, ...calendarIds, toDb(now), toDb(now + MIRROR_DAYS_AHEAD * DAY), Math.floor(SETTLE_MS / 1000)],
        );
        for (const row of open) {
            if (byId.has(row.external_event_id)) continue;
            const fresh = await provider.getEvent(target.conn, target.externalCalendarId, row.external_event_id);
            if (!fresh || fresh.status === "cancelled") await handleDeleted(ws, row, { etag: fresh?.etag ?? null, updatedAt: null }, now, stats);
        }
    }

    // 3. new or changed events of other people that now overlap a confirmed meeting
    const busy = events.filter((e) => e.status !== "cancelled" && e.transparency === "busy" && e.startsAt && e.endsAt && !linked.has(e.externalEventId));
    if (busy.length > 0) {
        const bookings = await query<BookingRow>(
            `SELECT * FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status = 'confirmed' AND ends_at > ? AND starts_at < ?`,
            [ws, target.hostUserId, toDb(now), toDb(now + MIRROR_DAYS_AHEAD * DAY)],
        );
        for (const b of bookings) {
            const hit = busy.find((e) => Date.parse(e.startsAt as string) < endMs(b) && Date.parse(e.endsAt as string) > startMs(b));
            if (!hit) continue;
            const lo = Math.max(Date.parse(hit.startsAt as string), startMs(b));
            const hi = Math.min(Date.parse(hit.endsAt as string), endMs(b));
            if (await flagAttention(ws, b, REASON.conflict, `conflict:${hit.externalEventId}:${versionKey(hit)}`, { external_event_id: hit.externalEventId, overlap_from: new Date(lo).toISOString(), overlap_to: new Date(hi).toISOString() }, "Another event overlaps a meeting", "Calendar conflict for")) stats.conflicts++;
        }
    }

    // 4. conflicts that no longer exist
    stats.cleared += await clearResolvedConflicts(target, now);
    return stats;
}

/** Bookings flagged `external_conflict` whose overlapping event is gone, moved or declined go back to confirmed. */
export async function clearResolvedConflicts(target: SyncTarget, now = Date.now()): Promise<number> {
    const ws = target.workspaceId;
    const flagged = await query<BookingRow>(`SELECT * FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status = 'needs_attention' AND status_reason = ?`, [ws, target.hostUserId, REASON.conflict]);
    let cleared = 0;
    for (const b of flagged) {
        const still = await query<any>(
            `SELECT e.id FROM calendar_external_events e JOIN calendars c ON c.workspace_id = e.workspace_id AND c.id = e.calendar_id
              WHERE e.workspace_id = ? AND c.connection_id = ? AND e.status <> 'cancelled' AND e.transparency = 'busy' AND e.booking_id IS NULL AND e.starts_at < ? AND e.ends_at > ? LIMIT 1`,
            [ws, target.connectionId, toDb(endMs(b)), toDb(startMs(b))],
        );
        if (still.length > 0) continue;
        if (await casUpdate(ws, b.id, ["needs_attention"], { status: "confirmed", status_reason: null })) {
            await auditEvent(ws, b.id, "conflict_cleared", SYSTEM, `conflict_cleared:${Number(b.version)}`, {});
            cleared++;
        }
    }
    return cleared;
}
