/**
 * Bookings: create, read, list, reschedule, cancel, outcome.
 *
 * Double booking is prevented in layers (research 3.6):
 *  1. idempotency key: a repeated confirm returns the first booking (unique (workspace_id, idempotency_key));
 *  2. a short DB transaction under the per-host lock (locking.ts) checks overlap, holds and the per-day cap and inserts the
 *     booking as `pending`; the unique key on active_start is the backstop;
 *  3. the DB lock is released BEFORE any provider call. Then: fresh free/busy (cache bypassed), then createEvent with an event
 *     id derived from the booking id, so a retry after a lost response cannot create a second event; a `conflict` answer or a
 *     retry that ends in doubt is resolved with getEvent;
 *  4. `pending` rows older than 10 minutes are reconciled by the sweeper (sweeper.ts).
 * Failures never drop a booking silently: auth_revoked and unverifiable states leave it `needs_attention` and notify the host.
 * A lead's meeting is never cancelled because of a provider error.
 * Side effects (activity, links, notifications, hooks) come after the write and never fail it.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { listActivityForEntity, recordActivity } from "../activity.service.js";
import { linkEntities } from "../entity-links.service.js";
import { notify } from "../notify.service.js";
import { liveMeetingChanged } from "../live/events.js";
import { ProviderError, type CreateEventInput, type ProviderEvent } from "../calendar/provider.js";
import {
    ACTIVE_SQL,
    BookingError,
    fromDb,
    invalid,
    isDuplicateKey,
    isoOrNull,
    normalizeEmail,
    notFound,
    sha256Hex,
    toDb,
    withTransaction,
    type BookingActor,
} from "./common.js";
import { fetchBusy, providerFor, resolveHostCalendar, withProviderRetry, type HostCalendar } from "./connection.js";
import "./entity.js";
import { ensureHostLockRow, findBookingConflict, findHolds, lockHost } from "./locking.js";
import { loadMeetingType, type MeetingTypeRow } from "./meeting-types.service.js";
import { assertLeadPerson } from "./refs.js";
import { assertWorkspaceMember, loadHostSchedule } from "./schedules.service.js";
import { effectiveSchedule, isSlotAvailable, slotTokenMatches } from "./slots.service.js";
import { MS, addDaysToDate, localDateOf, presentInstant, wallToUtc } from "./tz.js";

export const PENDING_STALE_MS = 10 * MS.MINUTE;
export const MAX_ATTENDEE_RESCHEDULES = 2;

export type BookingSource = "manual" | "booking_page" | "bot" | "link_only" | "meeting_notes" | "playbook";

export type CreateBookingInput = {
    meetingTypeId: string;
    hostUserId?: string | null;
    startsAt: string;
    attendeeName: string;
    attendeeEmail?: string | null;
    /** the address was given or confirmed by the attendee (or typed by the host); only then is an invite sent */
    attendeeEmailConfirmed?: boolean;
    attendeeTimezone: string;
    leadId?: string | null;
    personId?: string | null;
    notes?: string | null;
    answers?: Record<string, string>;
    source: BookingSource;
    idempotencyKey: string;
    /** when present the slot must be exactly what was offered (signed by computeSlots) */
    offeredSlotToken?: string;
    holdToken?: string;
    /** host or admin books outside availability (still never over another meeting or busy time) */
    overrideAvailability?: boolean;
    actor: BookingActor;
};

export type BookingRow = Record<string, any>;
export type BookingOut = ReturnType<typeof shapeBooking>;
export type BookingResult = { booking: BookingOut; created: boolean; warnings: string[] };

export function shapeBooking(r: BookingRow) {
    let answers: Record<string, string> = {};
    try {
        answers = r.answers_json ? JSON.parse(r.answers_json) : {};
    } catch {
        answers = {};
    }
    return {
        id: r.id as string,
        meeting_type_id: r.meeting_type_id as string,
        host_user_id: r.host_user_id as string,
        lead_id: (r.lead_id ?? null) as string | null,
        person_id: (r.person_id ?? null) as string | null,
        attendee: {
            name: r.attendee_name as string,
            email: (r.attendee_email ?? null) as string | null,
            email_confirmed: Number(r.attendee_email_confirmed) === 1,
            timezone: r.attendee_timezone as string,
            response: (r.attendee_response ?? null) as "accepted" | "declined" | "tentative" | "needs_action" | null,
            response_at: isoOrNull(r.attendee_response_at),
        },
        starts_at: isoOrNull(r.starts_at) as string,
        ends_at: isoOrNull(r.ends_at) as string,
        status: r.status as string,
        status_reason: (r.status_reason ?? null) as string | null,
        source: r.source as string,
        location: { kind: r.location_kind as string, value: (r.location_value ?? null) as string | null },
        meet_url: (r.meet_url ?? null) as string | null,
        external: { provider: (r.external_provider ?? null) as string | null, calendar_id: (r.external_calendar_id ?? null) as string | null, event_id: (r.external_event_id ?? null) as string | null, sync_state: r.external_sync_state as string },
        ics: { uid: r.ics_uid as string, sequence: Number(r.ics_sequence) },
        notes: (r.notes ?? null) as string | null,
        answers,
        outcome: { value: r.outcome as string, notes: (r.outcome_notes ?? null) as string | null, at: isoOrNull(r.outcome_at) },
        reschedule_count: Number(r.reschedule_count),
        cancelled_by: (r.cancelled_by ?? null) as string | null,
        cancelled_at: isoOrNull(r.cancelled_at),
        confirmed_at: isoOrNull(r.confirmed_at),
        created_by: { type: r.created_by_type as string, id: (r.created_by_id ?? null) as string | null, on_behalf_of_user_id: (r.on_behalf_of_user_id ?? null) as string | null },
        version: Number(r.version),
        created_at: isoOrNull(r.created_at) as string,
        updated_at: isoOrNull(r.updated_at) as string,
    };
}

export async function loadBooking(workspaceId: string, id: string): Promise<BookingRow> {
    const row = (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND id = ?`, [workspaceId, id])) as BookingRow | null;
    if (!row) throw notFound("Booking");
    return row;
}

const eventIdFor = (bookingId: string) => bookingId.replace(/-/g, "").toLowerCase();
const startMsOf = (r: BookingRow) => fromDb(r.starts_at);
const endMsOf = (r: BookingRow) => fromDb(r.ends_at);

// ---------------------------------------------------------------------------------------------------------------------
// Hooks: other features (the AI reply loop, follow-ups) can listen without this file importing them.
// ---------------------------------------------------------------------------------------------------------------------

export type BookingHookEvent = "booked" | "rescheduled" | "cancelled" | "needs_attention" | "completed" | "no_show";
export type BookingHookPayload = { workspaceId: string; booking: BookingOut; actor: BookingActor; /** for no_show: follow-ups to this lead should pause */ pauseFollowUps?: boolean };
const hooks = new Map<BookingHookEvent, ((p: BookingHookPayload) => void | Promise<void>)[]>();
export function registerBookingHook(event: BookingHookEvent, fn: (p: BookingHookPayload) => void | Promise<void>): () => void {
    const list = hooks.get(event) ?? [];
    list.push(fn);
    hooks.set(event, list);
    return () => hooks.set(event, (hooks.get(event) ?? []).filter((f) => f !== fn));
}
export async function emitHook(event: BookingHookEvent, payload: BookingHookPayload) {
    for (const fn of hooks.get(event) ?? []) {
        try {
            await fn(payload);
        } catch {
            /* a listener must not fail the booking */
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Side effects: audit row, activity event, links, notifications
// ---------------------------------------------------------------------------------------------------------------------

const ACTIVITY_FOR: Record<string, string> = {
    booked: "meeting_booked",
    rescheduled: "meeting_rescheduled",
    cancelled: "meeting_canceled",
    needs_attention: "meeting_needs_attention",
    completed: "meeting_completed",
    no_show: "meeting_no_show",
};

export async function auditEvent(workspaceId: string, bookingId: string, type: string, actor: BookingActor, ref: string, payload?: Record<string, unknown>) {
    try {
        await execute(
            `INSERT IGNORE INTO booking_events (id, workspace_id, booking_id, event_type, actor_type, actor_id, payload_json, source, source_ref) VALUES (?, ?, ?, ?, ?, ?, ?, 'booking_service', ?)`,
            [randomUUID(), workspaceId, bookingId, type, actor.type, actor.id ?? actor.onBehalfOfUserId ?? null, payload ? JSON.stringify(payload).slice(0, 8000) : null, `${bookingId}:${ref}`],
        );
    } catch {
        /* the audit trail is best effort around the primary write; the write itself already committed */
    }
}

function activityActor(actor: BookingActor, row: BookingRow) {
    if (actor.type === "user" && actor.id) return { actor_type: "user" as const, actor_id: actor.id };
    if (actor.type === "agent") return { actor_type: "agent" as const, actor_id: actor.id ?? "agent", on_behalf_of_user_id: actor.onBehalfOfUserId ?? row.host_user_id };
    if (actor.type === "contact") return { actor_type: "contact" as const, actor_id: actor.id ?? (row.lead_id ? `lead:${row.lead_id}` : "attendee") };
    return { actor_type: "system" as const, actor_id: null };
}

export async function activity(workspaceId: string, row: BookingRow, event: BookingHookEvent, actor: BookingActor, ref: string, payload: Record<string, unknown> = {}) {
    try {
        const also: { type: "lead" | "person"; id: string }[] = [];
        if (row.lead_id) also.push({ type: "lead", id: row.lead_id });
        if (row.person_id) also.push({ type: "person", id: row.person_id });
        await recordActivity(null, {
            workspace_id: workspaceId,
            ...activityActor(actor, row),
            entity: { type: "booking", id: row.id },
            also,
            action: ACTIVITY_FOR[event],
            payload: { starts_at: isoOrNull(row.starts_at), status: row.status, ...payload },
            source: "booking_service",
            source_ref: `${row.id}:${ref}`.slice(0, 191),
        });
    } catch {
        /* never fails the booking */
    }
}

async function linkBooking(workspaceId: string, row: BookingRow, actor: BookingActor) {
    const la = { type: (actor.type === "user" || actor.type === "agent" ? actor.type : "system") as "user" | "agent" | "system", id: actor.id ?? null };
    const targets: { type: "lead" | "person" | "user"; id: string }[] = [];
    if (row.lead_id) targets.push({ type: "lead", id: row.lead_id });
    if (row.person_id) targets.push({ type: "person", id: row.person_id });
    targets.push({ type: "user", id: row.host_user_id });
    for (const to of targets) {
        try {
            await linkEntities(null, { workspace_id: workspaceId, from: { type: "booking", id: row.id }, to, kind: "association", source_ref: "booking_service", actor: la });
        } catch {
            /* a link is a pointer; failing to write one must not fail the booking */
        }
    }
}

async function whenLabel(workspaceId: string, row: BookingRow): Promise<string> {
    try {
        const loaded = await loadHostSchedule(workspaceId, row.host_user_id, null);
        const tz = loaded?.row.timezone ?? "UTC";
        const p = presentInstant(startMsOf(row), tz);
        return `${p.weekday} ${p.date} ${p.time} (${tz})`;
    } catch {
        return new Date(startMsOf(row)).toISOString();
    }
}

export async function tellHost(workspaceId: string, row: BookingRow, actor: BookingActor, type: string, title: string, bodyPrefix: string) {
    liveMeetingChanged(row as any, type); // Live Activity: a move updates the countdown, a cancel ends it (no-op unless LIVE_ACTIVITIES_ENABLED)
    // never notify the person who just did it
    if (actor.type === "user" && actor.id === row.host_user_id) return;
    try {
        await notify(null, {
            workspace_id: workspaceId,
            user_id: row.host_user_id,
            type,
            title,
            body: `${bodyPrefix} ${row.attendee_name}, ${await whenLabel(workspaceId, row)}`,
            entity_type: "booking",
            entity_id: row.id,
            action_url: `/calendar?booking=${row.id}`,
        });
    } catch {
        /* notify never throws, this is belt and braces */
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// State changes with compare-and-set on the status, so the sweeper and a user cannot overwrite each other
// ---------------------------------------------------------------------------------------------------------------------

export async function casUpdate(workspaceId: string, id: string, fromStatuses: string[], set: Record<string, unknown>): Promise<boolean> {
    const cols = Object.keys(set);
    const res = await execute(
        `UPDATE bookings SET ${cols.map((c) => `${c} = ?`).join(", ")}, version = version + 1 WHERE workspace_id = ? AND id = ? AND status IN (${fromStatuses.map(() => "?").join(",")})`,
        [...cols.map((c) => set[c] as any), workspaceId, id, ...fromStatuses],
    );
    return (res.affectedRows ?? 0) > 0;
}

function findKey(workspaceId: string, key: string) {
    return queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND idempotency_key = ?`, [workspaceId, key]) as Promise<BookingRow | null>;
}

async function releaseLeadHolds(workspaceId: string, row: BookingRow, now: number) {
    if (!row.lead_id) return;
    await execute(
        `UPDATE slot_holds SET released_at = ?, release_reason = 'booked', booking_id = ? WHERE workspace_id = ? AND lead_id = ? AND meeting_type_id = ? AND released_at IS NULL AND booking_id IS NULL`,
        [toDb(now), row.id, workspaceId, row.lead_id, row.meeting_type_id],
    );
}

async function hostGapMs(workspaceId: string, mt: MeetingTypeRow, hostUserId: string) {
    const loaded = await loadHostSchedule(workspaceId, hostUserId, mt.schedule_id);
    if (!loaded) return { gapMs: 0, loaded: null as null | Awaited<ReturnType<typeof loadHostSchedule>> };
    const eff = effectiveSchedule(loaded.engine, mt);
    return { gapMs: Math.max(eff.bufferBeforeMin, eff.bufferAfterMin) * MS.MINUTE, loaded };
}

function eventLocation(mt: { location_kind: string }, value: string | null): string | null {
    if (mt.location_kind === "meet") return null;
    return value;
}

function eventInput(row: BookingRow, mt: MeetingTypeRow, calendarId: string, timeZone: string): CreateEventInput {
    const confirmedEmail = row.attendee_email && Number(row.attendee_email_confirmed) === 1 ? (row.attendee_email as string) : null;
    return {
        calendarId,
        eventId: row.external_event_id,
        summary: `${mt.name} with ${row.attendee_name}`.slice(0, 250),
        description: [row.notes ? String(row.notes).slice(0, 2000) : "", `Booked in Plutomis (${row.id})`].filter(Boolean).join("\n\n"),
        startsAt: new Date(startMsOf(row)).toISOString(),
        endsAt: new Date(endMsOf(row)).toISOString(),
        timeZone,
        attendeeEmail: confirmedEmail,
        addMeet: mt.location_kind === "meet",
        // an invite is only sent when an address exists and was confirmed; with none, nothing is emailed from the provider
        sendUpdates: confirmedEmail ? "all" : "none",
        location: eventLocation(mt, row.location_value),
        requestId: row.external_event_id,
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// Settling a booking after the DB part: local confirm, or the provider flow
// ---------------------------------------------------------------------------------------------------------------------

type Settle = { state: "confirmed" | "needs_attention" | "pending" | "conflict"; reason?: string };

async function settle(workspaceId: string, row: BookingRow, mt: MeetingTypeRow, hostCal: HostCalendar | null, opts: { gapMs: number; timeZone: string; recheckBusy: boolean }): Promise<Settle> {
    if (!hostCal || !row.external_event_id) {
        const ok = await casUpdate(workspaceId, row.id, ["pending"], { status: "confirmed", confirmed_at: toDb(Date.now()), external_sync_state: "none" });
        return { state: ok ? "confirmed" : "pending" };
    }
    if (hostCal.status !== "active") return { state: "needs_attention", reason: "calendar_reauth_required" };
    const calendarId = row.external_calendar_id as string;
    const provider = (() => {
        try {
            return providerFor(hostCal);
        } catch {
            return null;
        }
    })();
    if (!provider) return { state: "needs_attention", reason: "provider_not_available" };
    const start = startMsOf(row);
    const end = endMsOf(row);

    if (opts.recheckBusy) {
        try {
            const { busy, incomplete } = await fetchBusy(hostCal, start - opts.gapMs - MS.MINUTE, end + opts.gapMs + MS.MINUTE, { bypassCache: true });
            if (busy.some((b) => b.start < end + opts.gapMs && b.end > start - opts.gapMs)) return { state: "conflict" };
            if (incomplete) return { state: "needs_attention", reason: "provider_unverified" };
        } catch (err) {
            if (err instanceof ProviderError && err.code === "auth_revoked") return { state: "needs_attention", reason: "calendar_auth_revoked" };
            return { state: "needs_attention", reason: "provider_unverified" };
        }
    }

    const input = eventInput(row, mt, calendarId, opts.timeZone);
    let event: ProviderEvent | null = null;
    const readExisting = async () => {
        try {
            return await withProviderRetry(() => provider.getEvent(hostCal.conn, calendarId, row.external_event_id));
        } catch {
            return null;
        }
    };
    try {
        event = await withProviderRetry(() => provider.createEvent(hostCal.conn, input));
    } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        if (err.code === "auth_revoked") return { state: "needs_attention", reason: "calendar_auth_revoked" };
        if (err.code === "conflict" || err.retryable) {
            // an earlier attempt may have succeeded (lost response, duplicate event id): look before deciding
            event = await readExisting();
            if (!event) return err.code === "conflict" ? { state: "needs_attention", reason: "event_id_in_use" } : { state: "pending", reason: "provider_unreachable" };
        } else {
            return { state: "needs_attention", reason: `provider_${err.code}` };
        }
    }
    if (event.status === "cancelled") return { state: "needs_attention", reason: "external_event_cancelled" };
    let meetUrl = event.meetUrl;
    if (input.addMeet && !meetUrl) {
        // the conference is created asynchronously: one read to pick the link up if it is ready
        const fresh = await readExisting();
        meetUrl = fresh?.meetUrl ?? null;
    }
    const ok = await casUpdate(workspaceId, row.id, ["pending", "needs_attention"], {
        status: "confirmed",
        status_reason: null,
        confirmed_at: toDb(Date.now()),
        meet_url: meetUrl,
        external_sync_state: "synced",
    });
    return { state: ok ? "confirmed" : "pending" };
}

async function applySettle(workspaceId: string, row: BookingRow, result: Settle, actor: BookingActor, final: boolean): Promise<{ row: BookingRow; warnings: string[] }> {
    const warnings: string[] = [];
    let state = result.state;
    let reason = result.reason;
    if (state === "pending" && final) {
        state = "needs_attention";
        reason = reason ?? "provider_unreachable";
    }
    if (state === "conflict") {
        // the slot was taken outside Plutomis between the offer and the confirm: this meeting never existed, so cancelling the row is correct
        await casUpdate(workspaceId, row.id, ["pending"], { status: "cancelled", cancelled_by: "system", cancelled_at: toDb(Date.now()), status_reason: "slot_conflict", external_sync_state: "none" });
        await execute(`UPDATE slot_holds SET released_at = ?, release_reason = 'released' WHERE workspace_id = ? AND booking_id = ? AND released_at IS NULL`, [toDb(Date.now()), workspaceId, row.id]);
        await auditEvent(workspaceId, row.id, "conflict_detected", actor, "conflict", { reason: "busy_at_confirm" });
        throw new BookingError(409, "slot_unavailable", "That time was just taken");
    }
    if (state === "needs_attention") {
        await casUpdate(workspaceId, row.id, ["pending", "confirmed"], { status: "needs_attention", status_reason: reason ?? "needs_attention" });
        const fresh = await loadBooking(workspaceId, row.id);
        await auditEvent(workspaceId, row.id, "needs_attention", actor, `needs_attention:${fresh.version}`, { reason });
        await activity(workspaceId, fresh, "needs_attention", actor, `needs_attention:${reason}:${fresh.version}`, { reason });
        await tellHost(workspaceId, fresh, actor, "meeting_needs_attention", "A meeting needs your attention", "Could not finish booking");
        await emitHook("needs_attention", { workspaceId, booking: shapeBooking(fresh), actor });
        warnings.push(reason ?? "needs_attention");
        return { row: fresh, warnings };
    }
    const fresh = await loadBooking(workspaceId, row.id);
    if (state === "confirmed" && fresh.status === "confirmed") {
        await auditEvent(workspaceId, row.id, "confirmed", actor, "confirmed", { external_event_id: fresh.external_event_id ?? null });
        await activity(workspaceId, fresh, "booked", actor, "booked", { source: fresh.source });
        await tellHost(workspaceId, fresh, actor, "meeting_booked", "New meeting booked", "Meeting booked with");
        await emitHook("booked", { workspaceId, booking: shapeBooking(fresh), actor });
    } else if (state === "pending") {
        warnings.push(reason ?? "provider_pending");
    }
    return { row: fresh, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------
// createBooking
// ---------------------------------------------------------------------------------------------------------------------

export async function createBooking(workspaceId: string, input: CreateBookingInput, deps: { now?: number } = {}): Promise<BookingResult> {
    const now = deps.now ?? Date.now();
    const name = String(input.attendeeName ?? "").trim();
    if (!name || name.length > 255) throw invalid("attendee_name", "attendee_name must be 1 to 255 characters");
    let email: string | null = null;
    if (input.attendeeEmail !== undefined && input.attendeeEmail !== null && input.attendeeEmail !== "") {
        email = normalizeEmail(input.attendeeEmail);
        if (!email) throw invalid("attendee_email", "attendee_email must be a valid email address");
    }
    if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 191) throw invalid("idempotency_key", "idempotency_key must be 8 to 191 characters");
    const startMs = Date.parse(input.startsAt);
    if (!Number.isFinite(startMs) || startMs % MS.MINUTE !== 0) throw invalid("starts_at", "starts_at must be a whole minute");

    const existing = await findKey(workspaceId, input.idempotencyKey);
    if (existing) return { booking: shapeBooking(existing), created: false, warnings: [] };

    const mt = await loadMeetingType(workspaceId, input.meetingTypeId);
    if (!Number(mt.is_active)) throw notFound("Meeting type");
    if (mt.link_only_url && input.source !== "link_only") throw new BookingError(409, "link_only", "This meeting type is booked on an external page", { data: { url: mt.link_only_url } });
    const hostUserId = mt.host_user_id ?? input.hostUserId ?? null;
    if (!hostUserId) throw invalid("host_user_id", "host_user_id is required for this meeting type");
    if (input.hostUserId && mt.host_user_id && input.hostUserId !== mt.host_user_id) throw invalid("host_user_id", "host_user_id does not host this meeting type");
    await assertWorkspaceMember(workspaceId, hostUserId);
    await assertLeadPerson(workspaceId, input.leadId, input.personId);

    const isLinkOnlyRecord = input.source === "link_only";
    const force = input.overrideAvailability === true && !isLinkOnlyRecord;
    if (!isLinkOnlyRecord && !force && startMs <= now) throw invalid("starts_at", "starts_at must be in the future");
    if (force && startMs <= now - MS.DAY) throw invalid("starts_at", "starts_at is too far in the past");
    const endMs = startMs + Number(mt.duration_min) * MS.MINUTE;

    // an own hold does not block its own confirm
    let ownHold: { id: string } | null = null;
    if (input.holdToken) {
        ownHold = (await queryOne(
            `SELECT id FROM slot_holds WHERE workspace_id = ? AND token_hash = ? AND host_user_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ?`,
            [workspaceId, sha256Hex(input.holdToken), hostUserId, toDb(now)],
        )) as { id: string } | null;
    }

    if (!force && !isLinkOnlyRecord) {
        const offered = input.offeredSlotToken
            ? slotTokenMatches(input.offeredSlotToken, workspaceId, hostUserId, mt.id, startMs, endMs, now)
            : await isSlotAvailable({ workspaceId, host: hostUserId, meetingType: mt, attendeeTimezone: input.attendeeTimezone, startMs, now, excludeHoldIds: ownHold ? [ownHold.id] : [] });
        if (!offered) throw new BookingError(409, "slot_not_offered", "That time was not offered or is no longer available");
    }

    const { gapMs, loaded } = await hostGapMs(workspaceId, mt, hostUserId);
    const hostCal = isLinkOnlyRecord ? null : await resolveHostCalendar(workspaceId, hostUserId);
    const id = randomUUID();
    const eventId = hostCal ? eventIdFor(id) : null;
    const tz = loaded?.row.timezone ?? "UTC";
    const dayCap = !force && !isLinkOnlyRecord && loaded ? effectiveSchedule(loaded.engine, mt).maxPerDay : null;
    const marginMs = force || isLinkOnlyRecord ? 0 : gapMs;
    const locationValue = mt.location_kind === "meet" ? null : mt.location_value;

    await ensureHostLockRow(workspaceId, hostUserId);
    let racedKey = false;
    try {
        await withTransaction(async (tx) => {
            await lockHost(tx, workspaceId, hostUserId);
            // parallel retries of one request: the first one's row is committed by the time the lock is ours, so answer with it
            const sameKey = await tx.query(`SELECT id FROM bookings WHERE workspace_id = ? AND idempotency_key = ? LIMIT 1`, [workspaceId, input.idempotencyKey]);
            if (sameKey.length > 0) {
                racedKey = true;
                return;
            }
            if (await findBookingConflict(tx, workspaceId, hostUserId, startMs, endMs, marginMs)) throw new BookingError(409, "slot_unavailable", "That time was just taken");
            const holds = await findHolds(tx, workspaceId, hostUserId, startMs, endMs, marginMs, now);
            if (holds.some((h) => !(ownHold && h.id === ownHold.id) && !(input.leadId && h.lead_id === input.leadId))) throw new BookingError(409, "slot_held", "That time is held for someone else");
            if (dayCap !== null) {
                const date = localDateOf(startMs, tz);
                const rows = await tx.query(
                    `SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN (${ACTIVE_SQL}) AND starts_at >= ? AND starts_at < ?`,
                    [workspaceId, hostUserId, toDb(wallToUtc(date, 0, tz)), toDb(wallToUtc(addDaysToDate(date, 1), 0, tz))],
                );
                if (Number(rows[0].n) >= dayCap) throw new BookingError(409, "day_full", "The host has no more meetings available that day");
            }
            await tx.query(
                `INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, lead_id, person_id, attendee_name, attendee_email, attendee_email_confirmed, attendee_timezone, starts_at, ends_at,
           status, source, idempotency_key, location_kind, location_value, external_provider, external_calendar_id, external_event_id, ics_uid, notes, answers_json, created_by_type, created_by_id, on_behalf_of_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    id, workspaceId, mt.id, hostUserId, input.leadId ?? null, input.personId ?? null, name, email, email && input.attendeeEmailConfirmed === true ? 1 : 0, input.attendeeTimezone,
                    toDb(startMs), toDb(endMs), input.source, input.idempotencyKey, mt.location_kind, locationValue, hostCal ? hostCal.conn.provider : null, hostCal ? hostCal.writeCalendarId : null, eventId,
                    `${id}@bookings.plutomis`, input.notes ?? null, input.answers && Object.keys(input.answers).length ? JSON.stringify(input.answers) : null,
                    input.actor.type, input.actor.id ?? null, input.actor.type === "agent" ? input.actor.onBehalfOfUserId ?? hostUserId : null,
                ],
            );
            if (ownHold) await tx.query(`UPDATE slot_holds SET booking_id = ?, released_at = ?, release_reason = 'booked' WHERE workspace_id = ? AND id = ?`, [id, toDb(now), workspaceId, ownHold.id]);
            await tx.query(
                `INSERT INTO booking_events (id, workspace_id, booking_id, event_type, actor_type, actor_id, payload_json, source, source_ref) VALUES (?, ?, ?, 'created', ?, ?, ?, 'booking_service', ?)`,
                [randomUUID(), workspaceId, id, input.actor.type, input.actor.id ?? null, JSON.stringify({ source: input.source, starts_at: new Date(startMs).toISOString() }), `${id}:created`],
            );
        });
    } catch (err: any) {
        if (isDuplicateKey(err)) {
            const msg = String(err.sqlMessage ?? err.message ?? "");
            if (msg.includes("bookings_idempotency_uq")) {
                const again = await findKey(workspaceId, input.idempotencyKey);
                if (again) return { booking: shapeBooking(again), created: false, warnings: [] };
            }
            throw new BookingError(409, "slot_unavailable", "That time was just taken");
        }
        throw err;
    }

    if (racedKey) {
        const again = await findKey(workspaceId, input.idempotencyKey);
        if (again) return { booking: shapeBooking(again), created: false, warnings: [] };
    }
    let row = await loadBooking(workspaceId, id);
    await releaseLeadHolds(workspaceId, row, now);
    await linkBooking(workspaceId, row, input.actor);
    const result = await settle(workspaceId, row, mt, hostCal, { gapMs, timeZone: tz, recheckBusy: !force });
    const done = await applySettle(workspaceId, row, result, input.actor, false);
    row = done.row;
    return { booking: shapeBooking(row), created: true, warnings: done.warnings };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------------

export async function getBookingDetail(workspaceId: string, id: string) {
    const row = await loadBooking(workspaceId, id);
    const events = (await query(
        `SELECT id, event_type, actor_type, actor_id, payload_json, created_at FROM booking_events WHERE workspace_id = ? AND booking_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
        [workspaceId, id],
    )) as any[];
    const timeline = await listActivityForEntity(null, { workspace_id: workspaceId, entity: { type: "booking", id }, limit: 50 }).catch(() => []);
    const mt = await queryOne(`SELECT id, name, slug, duration_min FROM meeting_types WHERE workspace_id = ? AND id = ?`, [workspaceId, row.meeting_type_id]);
    return {
        booking: shapeBooking(row),
        meeting_type: mt ? { id: (mt as any).id, name: (mt as any).name, slug: (mt as any).slug, duration_min: Number((mt as any).duration_min) } : null,
        events: events.map((e) => ({ id: e.id, type: e.event_type, actor_type: e.actor_type, actor_id: e.actor_id, payload: safeJson(e.payload_json), at: isoOrNull(e.created_at) })),
        activity: timeline,
    };
}

const safeJson = (s: unknown) => {
    try {
        return s ? JSON.parse(String(s)) : null;
    } catch {
        return null;
    }
};

export type ListBookingsFilter = { range?: "upcoming" | "past" | "needs_outcome" | "all"; status?: string; host_user_id?: string; lead_id?: string; person_id?: string; meeting_type_id?: string; from?: string; to?: string; limit?: number; cursor?: string };

export async function listBookings(workspaceId: string, f: ListBookingsFilter, now = Date.now()) {
    const where: string[] = ["workspace_id = ?"];
    const params: (string | number)[] = [workspaceId];
    if (f.host_user_id) (where.push("host_user_id = ?"), params.push(f.host_user_id));
    if (f.lead_id) (where.push("lead_id = ?"), params.push(f.lead_id));
    if (f.person_id) (where.push("person_id = ?"), params.push(f.person_id));
    if (f.status) (where.push("status = ?"), params.push(f.status));
    if (f.meeting_type_id) (where.push("meeting_type_id = ?"), params.push(f.meeting_type_id));
    const range = f.range ?? "upcoming";
    let desc = false;
    if (f.from && f.to) {
        // the calendar window: everything that overlaps it, oldest first, whatever its status (the caller filters)
        where.push("starts_at < ? AND ends_at > ?");
        params.push(toDb(Date.parse(f.to)), toDb(Date.parse(f.from)));
    } else if (range === "upcoming") (where.push(`ends_at > ? AND status IN (${ACTIVE_SQL})`), params.push(toDb(now)));
    else if (range === "past") (where.push("ends_at <= ?"), params.push(toDb(now)), (desc = true));
    else if (range === "needs_outcome") (where.push("ends_at <= ? AND status = 'confirmed' AND outcome = 'none'"), params.push(toDb(now)), (desc = true));
    else desc = true;
    if (f.cursor) {
        const c = decodeCursor(f.cursor);
        if (!c) throw invalid("cursor", "cursor is not valid");
        where.push(desc ? "(starts_at < ? OR (starts_at = ? AND id < ?))" : "(starts_at > ? OR (starts_at = ? AND id > ?))");
        params.push(toDb(c.s), toDb(c.s), c.id);
    }
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 50), 1), 100);
    const rows = (await query(`SELECT * FROM bookings WHERE ${where.join(" AND ")} ORDER BY starts_at ${desc ? "DESC" : "ASC"}, id ${desc ? "DESC" : "ASC"} LIMIT ${limit + 1}`, params)) as BookingRow[];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
        bookings: page.map(shapeBooking),
        next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify({ s: startMsOf(last), id: last.id })).toString("base64url") : null,
    };
}

function decodeCursor(cursor: string): { s: number; id: string } | null {
    try {
        const c = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        return typeof c.s === "number" && typeof c.id === "string" && c.id.length <= 64 ? c : null;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Patch (notes and attendee details only; moving and cancelling have their own calls)
// ---------------------------------------------------------------------------------------------------------------------

export async function patchBooking(workspaceId: string, id: string, patch: { notes?: string | null; attendee_name?: string; attendee_email?: string | null; attendee_email_confirmed?: boolean; version?: number }, actor: BookingActor) {
    const row = await loadBooking(workspaceId, id);
    if (patch.version !== undefined && patch.version !== Number(row.version)) throw new BookingError(409, "stale", "This booking was changed by someone else", { data: { booking: shapeBooking(row) } });
    const set: Record<string, unknown> = {};
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.attendee_name !== undefined) set.attendee_name = patch.attendee_name;
    if (patch.attendee_email !== undefined) {
        const e = patch.attendee_email === null ? null : normalizeEmail(patch.attendee_email);
        if (patch.attendee_email !== null && !e) throw invalid("attendee_email", "attendee_email must be a valid email address");
        set.attendee_email = e;
        set.attendee_email_confirmed = e && patch.attendee_email_confirmed === true ? 1 : 0;
        // the answer belonged to the old address
        if (e !== (row.attendee_email ?? null)) { set.attendee_response = null; set.attendee_response_at = null; }
    } else if (patch.attendee_email_confirmed !== undefined) {
        set.attendee_email_confirmed = row.attendee_email && patch.attendee_email_confirmed ? 1 : 0;
    }
    if (Object.keys(set).length === 0) return shapeBooking(row);
    const ok = await casUpdate(workspaceId, id, [row.status], set);
    if (!ok) throw new BookingError(409, "stale", "This booking was changed by someone else");
    await auditEvent(workspaceId, id, "updated", actor, `updated:${Number(row.version) + 1}`, { fields: Object.keys(set) });
    return shapeBooking(await loadBooking(workspaceId, id));
}

// ---------------------------------------------------------------------------------------------------------------------
// Reschedule: same row, same external event (so the attendee keeps one calendar entry), SEQUENCE bumped
// ---------------------------------------------------------------------------------------------------------------------

export async function rescheduleBooking(
    workspaceId: string,
    id: string,
    input: { startsAt: string; offeredSlotToken?: string; notifyAttendee?: boolean; overrideAvailability?: boolean; version?: number; actor: BookingActor },
    deps: { now?: number } = {},
): Promise<BookingResult> {
    const now = deps.now ?? Date.now();
    const row = await loadBooking(workspaceId, id);
    if (input.version !== undefined && input.version !== Number(row.version)) throw new BookingError(409, "stale", "This booking was changed by someone else", { data: { booking: shapeBooking(row) } });
    if (row.status !== "confirmed" && row.status !== "needs_attention") throw new BookingError(409, "invalid_state", `A ${row.status} booking cannot be rescheduled`);
    if (input.actor.type === "contact" && Number(row.reschedule_count) >= MAX_ATTENDEE_RESCHEDULES) throw new BookingError(409, "reschedule_limit", "This meeting was already moved twice; ask the host");
    const newStart = Date.parse(input.startsAt);
    if (!Number.isFinite(newStart) || newStart % MS.MINUTE !== 0) throw invalid("starts_at", "starts_at must be a whole minute");
    const duration = endMsOf(row) - startMsOf(row);
    const newEnd = newStart + duration;
    if (newStart === startMsOf(row)) return { booking: shapeBooking(row), created: false, warnings: [] };
    const force = input.overrideAvailability === true;
    if (newStart <= now) throw invalid("starts_at", "starts_at must be in the future");

    const mt = await loadMeetingType(workspaceId, row.meeting_type_id, { includeDeleted: true });
    const hostUserId = row.host_user_id as string;
    if (!force) {
        const offered = input.offeredSlotToken
            ? slotTokenMatches(input.offeredSlotToken, workspaceId, hostUserId, mt.id, newStart, newEnd, now)
            : await isSlotAvailable({ workspaceId, host: hostUserId, meetingType: mt, attendeeTimezone: row.attendee_timezone, startMs: newStart, now, excludeBookingId: row.id });
        if (!offered) throw new BookingError(409, "slot_not_offered", "That time was not offered or is no longer available");
    }
    const { gapMs, loaded } = await hostGapMs(workspaceId, mt, hostUserId);
    const tz = loaded?.row.timezone ?? "UTC";
    const hostCal = row.external_event_id ? await resolveHostCalendar(workspaceId, hostUserId) : null;
    if (hostCal && hostCal.status === "active" && !force) {
        try {
            const { busy } = await fetchBusy(hostCal, newStart - gapMs - MS.MINUTE, newEnd + gapMs + MS.MINUTE, { bypassCache: true });
            const ownStart = startMsOf(row);
            const ownEnd = endMsOf(row);
            const others = busy.filter((b) => !(b.start === ownStart && b.end === ownEnd));
            if (others.some((b) => b.start < newEnd + gapMs && b.end > newStart - gapMs)) throw new BookingError(409, "slot_unavailable", "That time was just taken");
        } catch (err) {
            if (err instanceof BookingError) throw err;
            // provider trouble: the DB part below still protects against double booking; the sync is flagged if it fails
        }
    }
    const dayCap = !force && loaded ? effectiveSchedule(loaded.engine, mt).maxPerDay : null;
    const nextSequence = Number(row.ics_sequence) + 1;

    await ensureHostLockRow(workspaceId, hostUserId);
    try {
        await withTransaction(async (tx) => {
            await lockHost(tx, workspaceId, hostUserId);
            const cur = await tx.query(`SELECT status, version FROM bookings WHERE workspace_id = ? AND id = ? FOR UPDATE`, [workspaceId, id]);
            if (!cur[0] || (cur[0].status !== "confirmed" && cur[0].status !== "needs_attention") || Number(cur[0].version) !== Number(row.version)) {
                throw new BookingError(409, "stale", "This booking was changed by someone else");
            }
            const margin = force ? 0 : gapMs;
            if (await findBookingConflict(tx, workspaceId, hostUserId, newStart, newEnd, margin, id)) throw new BookingError(409, "slot_unavailable", "That time was just taken");
            const holds = await findHolds(tx, workspaceId, hostUserId, newStart, newEnd, margin, now);
            if (holds.some((h) => !(row.lead_id && h.lead_id === row.lead_id))) throw new BookingError(409, "slot_held", "That time is held for someone else");
            if (dayCap !== null) {
                const date = localDateOf(newStart, tz);
                const rows = await tx.query(
                    `SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN (${ACTIVE_SQL}) AND starts_at >= ? AND starts_at < ? AND id <> ?`,
                    [workspaceId, hostUserId, toDb(wallToUtc(date, 0, tz)), toDb(wallToUtc(addDaysToDate(date, 1), 0, tz)), id],
                );
                if (Number(rows[0].n) >= dayCap) throw new BookingError(409, "day_full", "The host has no more meetings available that day");
            }
            await tx.query(
                `UPDATE bookings SET starts_at = ?, ends_at = ?, ics_sequence = ?, reschedule_count = reschedule_count + 1, version = version + 1,
           external_sync_state = ? WHERE workspace_id = ? AND id = ?`,
                [toDb(newStart), toDb(newEnd), nextSequence, row.external_event_id ? "pending_update" : "none", workspaceId, id],
            );
            // the lead picked this time: their other holds for this meeting type are released
            if (row.lead_id) {
                await tx.query(
                    `UPDATE slot_holds SET released_at = ?, release_reason = 'released' WHERE workspace_id = ? AND lead_id = ? AND meeting_type_id = ? AND released_at IS NULL AND booking_id IS NULL`,
                    [toDb(now), workspaceId, row.lead_id, row.meeting_type_id],
                );
            }
            await tx.query(
                `INSERT INTO booking_events (id, workspace_id, booking_id, event_type, actor_type, actor_id, payload_json, source, source_ref) VALUES (?, ?, ?, 'rescheduled', ?, ?, ?, 'booking_service', ?)`,
                [randomUUID(), workspaceId, id, input.actor.type, input.actor.id ?? null, JSON.stringify({ from: new Date(startMsOf(row)).toISOString(), to: new Date(newStart).toISOString(), sequence: nextSequence }), `${id}:rescheduled:${nextSequence}`],
            );
        });
    } catch (err: any) {
        if (isDuplicateKey(err)) throw new BookingError(409, "slot_unavailable", "That time was just taken");
        throw err;
    }

    const warnings: string[] = [];
    let fresh = await loadBooking(workspaceId, id);
    if (hostCal && row.external_event_id) {
        const outcome = await pushUpdate(workspaceId, fresh, hostCal, tz, input.notifyAttendee !== false);
        if (outcome) {
            await casUpdate(workspaceId, id, ["confirmed", "needs_attention"], { status: "needs_attention", status_reason: outcome });
            warnings.push(outcome);
        } else {
            await casUpdate(workspaceId, id, ["confirmed", "needs_attention"], { external_sync_state: "synced" });
        }
        fresh = await loadBooking(workspaceId, id);
    }
    await activity(workspaceId, fresh, "rescheduled", input.actor, `rescheduled:${nextSequence}`, { from: new Date(startMsOf(row)).toISOString(), sequence: nextSequence });
    await tellHost(workspaceId, fresh, input.actor, "meeting_rescheduled", "A meeting was moved", "Meeting moved with");
    if (warnings.length > 0) {
        await auditEvent(workspaceId, id, "needs_attention", input.actor, `needs_attention:${fresh.version}`, { reason: warnings[0] });
        await tellHost(workspaceId, fresh, input.actor, "meeting_needs_attention", "A meeting needs your attention", "Calendar not updated for");
        await emitHook("needs_attention", { workspaceId, booking: shapeBooking(fresh), actor: input.actor });
    }
    await emitHook("rescheduled", { workspaceId, booking: shapeBooking(fresh), actor: input.actor });
    return { booking: shapeBooking(fresh), created: false, warnings };
}

/** Writes the new time to the provider. Returns null on success, or the reason the host must look at it. */
async function pushUpdate(workspaceId: string, row: BookingRow, hostCal: HostCalendar, timeZone: string, notifyAttendee: boolean): Promise<string | null> {
    if (hostCal.status !== "active") return "calendar_reauth_required";
    let provider;
    try {
        provider = providerFor(hostCal);
    } catch {
        return "provider_not_available";
    }
    const confirmedEmail = row.attendee_email && Number(row.attendee_email_confirmed) === 1;
    try {
        await withProviderRetry(() =>
            provider.updateEvent(hostCal.conn, row.external_calendar_id, row.external_event_id, {
                startsAt: new Date(startMsOf(row)).toISOString(),
                endsAt: new Date(endMsOf(row)).toISOString(),
                timeZone,
                sendUpdates: confirmedEmail && notifyAttendee ? "all" : "none",
            }),
        );
        return null;
    } catch (err) {
        if (err instanceof ProviderError) return err.code === "auth_revoked" ? "calendar_auth_revoked" : err.code === "not_found" ? "external_event_missing" : "calendar_not_synced";
        throw err;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Cancel
// ---------------------------------------------------------------------------------------------------------------------

export async function cancelBooking(
    workspaceId: string,
    id: string,
    input: { reason?: string; cancelledBy?: "host" | "attendee" | "system"; notifyAttendee?: boolean; version?: number; actor: BookingActor },
): Promise<BookingResult> {
    const row = await loadBooking(workspaceId, id);
    if (row.status === "cancelled") return { booking: shapeBooking(row), created: false, warnings: [] };
    if (input.version !== undefined && input.version !== Number(row.version)) throw new BookingError(409, "stale", "This booking was changed by someone else", { data: { booking: shapeBooking(row) } });
    if (!["pending", "confirmed", "needs_attention"].includes(row.status)) throw new BookingError(409, "invalid_state", `A ${row.status} booking cannot be cancelled`);
    // a provider problem is never a reason to cancel a lead's meeting
    if (input.actor.type === "system" && /provider|calendar|auth|sync/i.test(input.reason ?? "")) throw invalid("reason", "The system never cancels a meeting because of a calendar problem");
    const cancelledBy = input.cancelledBy ?? (input.actor.type === "contact" ? "attendee" : input.actor.type === "system" ? "system" : "host");
    const external = !!row.external_event_id;
    const ok = await casUpdate(workspaceId, id, [row.status], {
        status: "cancelled",
        cancelled_by: cancelledBy,
        cancelled_at: toDb(Date.now()),
        status_reason: input.reason ? input.reason.slice(0, 255) : null,
        ics_sequence: Number(row.ics_sequence) + 1,
        external_sync_state: external ? "pending_cancel" : "none",
    });
    if (!ok) throw new BookingError(409, "stale", "This booking was changed by someone else");
    await execute(`UPDATE slot_holds SET released_at = ?, release_reason = 'released' WHERE workspace_id = ? AND booking_id = ? AND released_at IS NULL`, [toDb(Date.now()), workspaceId, id]);
    const warnings: string[] = [];
    if (external) {
        const synced = await pushCancel(workspaceId, row, input.notifyAttendee !== false);
        if (synced === "synced") await execute(`UPDATE bookings SET external_sync_state = 'synced' WHERE workspace_id = ? AND id = ? AND status = 'cancelled'`, [workspaceId, id]);
        else if (synced === "no_connection") {
            await execute(`UPDATE bookings SET external_sync_state = 'none' WHERE workspace_id = ? AND id = ? AND status = 'cancelled'`, [workspaceId, id]);
            warnings.push("calendar_not_connected");
        } else warnings.push("calendar_cancel_pending");
    }
    const fresh = await loadBooking(workspaceId, id);
    await auditEvent(workspaceId, id, "cancelled", input.actor, "cancelled", { by: cancelledBy, reason: input.reason ?? null });
    await activity(workspaceId, fresh, "cancelled", input.actor, "cancelled", { by: cancelledBy, reason: input.reason ?? null });
    await tellHost(workspaceId, fresh, input.actor, "meeting_canceled", "A meeting was cancelled", "Meeting cancelled with");
    await emitHook("cancelled", { workspaceId, booking: shapeBooking(fresh), actor: input.actor });
    return { booking: shapeBooking(fresh), created: false, warnings };
}

/** Cancels the external event. "synced" when done (or already gone), "pending" to retry later, "no_connection" when the host has none now. */
export async function pushCancel(workspaceId: string, row: BookingRow, notifyAttendee: boolean): Promise<"synced" | "pending" | "no_connection"> {
    const hostCal = await resolveHostCalendar(workspaceId, row.host_user_id);
    if (!hostCal || hostCal.conn.provider !== row.external_provider) return "no_connection";
    if (hostCal.status !== "active") return "pending";
    let provider;
    try {
        provider = providerFor(hostCal);
    } catch {
        return "pending";
    }
    const confirmedEmail = row.attendee_email && Number(row.attendee_email_confirmed) === 1;
    try {
        await withProviderRetry(() => provider.cancelEvent(hostCal.conn, row.external_calendar_id, row.external_event_id, { sendUpdates: confirmedEmail && notifyAttendee ? "all" : "none" }));
        return "synced";
    } catch (err) {
        if (err instanceof ProviderError && err.code === "not_found") return "synced";
        if (err instanceof ProviderError) return "pending";
        throw err;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Outcome
// ---------------------------------------------------------------------------------------------------------------------

const OUTCOME_STATUS = { held: "completed", no_show: "no_show", rescheduled: "rescheduled" } as const;

export async function recordOutcome(workspaceId: string, id: string, input: { outcome: "held" | "no_show" | "rescheduled"; notes?: string; actor: BookingActor }, now = Date.now()): Promise<BookingOut> {
    const row = await loadBooking(workspaceId, id);
    if (!["confirmed", "needs_attention", "completed", "no_show"].includes(row.status)) throw new BookingError(409, "invalid_state", `A ${row.status} booking has no outcome to record`);
    if (input.outcome !== "rescheduled" && startMsOf(row) > now) throw new BookingError(409, "too_early", "The meeting has not started yet");
    const nextStatus = OUTCOME_STATUS[input.outcome];
    if (row.status === nextStatus && row.outcome === input.outcome && (input.notes ?? null) === (row.outcome_notes ?? null)) return shapeBooking(row);
    const ok = await casUpdate(workspaceId, id, [row.status], { status: nextStatus, status_reason: null, outcome: input.outcome, outcome_notes: input.notes ?? null, outcome_at: toDb(now) });
    if (!ok) throw new BookingError(409, "stale", "This booking was changed by someone else");
    const fresh = await loadBooking(workspaceId, id);
    const event: BookingHookEvent = input.outcome === "held" ? "completed" : input.outcome === "no_show" ? "no_show" : "rescheduled";
    await auditEvent(workspaceId, id, `outcome_${input.outcome}`, input.actor, `outcome:${input.outcome}`, { notes: input.notes ?? null });
    // no_show carries pause_follow_ups so the follow-up scheduler can stop messaging this lead; this file does not touch that code
    await activity(workspaceId, fresh, event, input.actor, `outcome:${input.outcome}`, { outcome: input.outcome, ...(input.outcome === "no_show" ? { pause_follow_ups: true } : {}) });
    await emitHook(event, { workspaceId, booking: shapeBooking(fresh), actor: input.actor, pauseFollowUps: input.outcome === "no_show" });
    return shapeBooking(fresh);
}

// ---------------------------------------------------------------------------------------------------------------------
// Sweeper helpers (used by sweeper.ts)
// ---------------------------------------------------------------------------------------------------------------------

/** One stuck `pending` booking: read the provider by event id; confirm it, retry the create once, or flag it. */
export async function reconcilePending(workspaceId: string, row: BookingRow): Promise<"confirmed" | "needs_attention" | "pending"> {
    const actor: BookingActor = { type: "system" };
    const mt = await loadMeetingType(workspaceId, row.meeting_type_id, { includeDeleted: true });
    const { gapMs, loaded } = await hostGapMs(workspaceId, mt, row.host_user_id);
    const tz = loaded?.row.timezone ?? "UTC";
    const hostCal = row.external_event_id ? await resolveHostCalendar(workspaceId, row.host_user_id) : null;
    let result: Settle;
    if (!row.external_event_id) result = await settle(workspaceId, row, mt, null, { gapMs, timeZone: tz, recheckBusy: false });
    else if (!hostCal || hostCal.status !== "active") result = { state: "needs_attention", reason: hostCal ? "calendar_reauth_required" : "calendar_not_connected" };
    else {
        // getEvent first: if the earlier attempt landed, confirm without creating anything
        let existing: ProviderEvent | null = null;
        try {
            existing = await withProviderRetry(() => providerFor(hostCal).getEvent(hostCal.conn, row.external_calendar_id, row.external_event_id));
        } catch (err) {
            if (err instanceof ProviderError && err.code === "auth_revoked") result = { state: "needs_attention", reason: "calendar_auth_revoked" };
            else result = { state: "needs_attention", reason: "provider_unreachable" };
            return finish(workspaceId, row, result, actor);
        }
        if (existing && existing.status !== "cancelled") {
            const ok = await casUpdate(workspaceId, row.id, ["pending"], { status: "confirmed", confirmed_at: toDb(Date.now()), meet_url: existing.meetUrl, external_sync_state: "synced" });
            result = { state: ok ? "confirmed" : "pending" };
        } else if (existing) result = { state: "needs_attention", reason: "external_event_cancelled" };
        else result = await settle(workspaceId, row, mt, hostCal, { gapMs, timeZone: tz, recheckBusy: true });
    }
    return finish(workspaceId, row, result, actor);
}

async function finish(workspaceId: string, row: BookingRow, result: Settle, actor: BookingActor) {
    try {
        const done = await applySettle(workspaceId, row, result, actor, true);
        return done.row.status === "confirmed" ? "confirmed" : done.row.status === "needs_attention" ? "needs_attention" : "pending";
    } catch (err) {
        if (err instanceof BookingError && err.code === "slot_unavailable") return "needs_attention";
        throw err;
    }
}

/** Retries pending provider writes recorded on a booking (a cancel or a time change that could not be delivered). */
export async function retryExternalSync(workspaceId: string, row: BookingRow): Promise<"synced" | "pending"> {
    if (row.external_sync_state === "pending_cancel") {
        const r = await pushCancel(workspaceId, row, true);
        if (r === "pending") return "pending";
        await execute(`UPDATE bookings SET external_sync_state = ? WHERE workspace_id = ? AND id = ? AND status = 'cancelled'`, [r === "synced" ? "synced" : "none", workspaceId, row.id]);
        return "synced";
    }
    if (row.external_sync_state === "pending_update") {
        const hostCal = await resolveHostCalendar(workspaceId, row.host_user_id);
        if (!hostCal) return "pending";
        const mt = await loadMeetingType(workspaceId, row.meeting_type_id, { includeDeleted: true });
        const { loaded } = await hostGapMs(workspaceId, mt, row.host_user_id);
        const reason = await pushUpdate(workspaceId, row, hostCal, loaded?.row.timezone ?? "UTC", true);
        if (reason) return "pending";
        await execute(`UPDATE bookings SET external_sync_state = 'synced' WHERE workspace_id = ? AND id = ? AND status IN ('confirmed','needs_attention')`, [workspaceId, row.id]);
        // a booking that was flagged only because the calendar could not be updated is healthy again
        await execute(
            `UPDATE bookings SET status = 'confirmed', status_reason = NULL, version = version + 1 WHERE workspace_id = ? AND id = ? AND status = 'needs_attention' AND status_reason IN ('calendar_not_synced','calendar_auth_revoked','calendar_reauth_required','provider_not_available')`,
            [workspaceId, row.id],
        );
        return "synced";
    }
    return "synced";
}
