/**
 * computeSlots: the DB-backed wrapper around the pure slot engine (slot-engine.ts).
 *
 * Inputs it gathers: the host's schedule, busy time from the host's calendar provider (free/busy over the selected
 * calendars, 30 second cache), the host's active bookings and active slot holds. Provider failure degrades to local data
 * and marks the result `provider_degraded`, except `auth_revoked` (or a connection that is not active): availability is
 * then UNKNOWN, so no slots are returned rather than slots that may be busy (research 3.14).
 * Every returned slot carries a signed `slot_token` proving it was offered; createBooking can require it.
 */
import { query } from "@plutomis/db";
import { ProviderError } from "../calendar/provider.js";
import { ACTIVE_SQL, BookingError, fromDb, invalid, signToken, toDb, verifyToken } from "./common.js";
import { fetchBusy, mirrorFallbackBusy, resolveHostCalendar, type HostCalendar } from "./connection.js";
import { loadMeetingType, type MeetingTypeRow } from "./meeting-types.service.js";
import { loadHostSchedule } from "./schedules.service.js";
import { computeSlotsPure, type EngineSchedule, type Interval } from "./slot-engine.js";
import { MS, assertIanaTimeZone, presentInstant, type LocalPresentation } from "./tz.js";

export const MAX_RANGE_DAYS = 62;
export const SLOT_TOKEN_TTL_MS = 24 * 60 * MS.MINUTE;

export type SlotOut = {
    starts_at: string;
    ends_at: string;
    slot_token: string;
    attendee_local: LocalPresentation;
    host_local: LocalPresentation;
};

export type SlotsResult =
    | { mode: "link_only"; url: string; slots: []; provider_degraded: false }
    | {
          mode: "slots";
          slots: SlotOut[];
          provider_degraded: boolean;
          degraded_reason?: "provider_error" | "auth_revoked" | "incomplete" | "no_schedule";
          /** `mirror`: free/busy was unreachable and the slots were computed from the synced copy of the host's calendar (stage K3) */
          degraded_source?: "mirror";
          host_timezone: string | null;
          attendee_timezone: string;
      };

export type ComputeSlotsParams = {
    workspaceId: string;
    /** the host's user id */
    host: string;
    meetingType: MeetingTypeRow;
    from: Date | string | number;
    to: Date | string | number;
    attendeeTimezone: string;
    now?: number;
    /** reschedule: this booking's own time does not block the new slot */
    excludeBookingId?: string;
    /** a hold the caller owns does not block its own confirm */
    excludeHoldIds?: string[];
    bypassCache?: boolean;
    limit?: number;
    sign?: boolean;
    /** use this host calendar instead of resolving one (the caller already did) */
    hostCalendar?: HostCalendar | null;
};

const ms = (v: Date | string | number) => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v));

/** Meeting type overrides win over the schedule's own buffer and notice values. */
export function effectiveSchedule(engine: EngineSchedule, mt: MeetingTypeRow): EngineSchedule {
    return {
        ...engine,
        bufferBeforeMin: mt.buffer_before_min ?? engine.bufferBeforeMin,
        bufferAfterMin: mt.buffer_after_min ?? engine.bufferAfterMin,
        minNoticeMin: mt.min_notice_min ?? engine.minNoticeMin,
    };
}

export async function loadOccupied(workspaceId: string, hostUserId: string, from: number, to: number, now: number, opts: { excludeBookingId?: string; excludeHoldIds?: string[] } = {}) {
    const bookingRows = (await query(
        `SELECT id, starts_at, ends_at FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN (${ACTIVE_SQL}) AND starts_at < ? AND ends_at > ?`,
        [workspaceId, hostUserId, toDb(to), toDb(from)],
    )) as any[];
    const holdRows = (await query(
        `SELECT id, starts_at, ends_at FROM slot_holds WHERE workspace_id = ? AND host_user_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ? AND starts_at < ? AND ends_at > ?`,
        [workspaceId, hostUserId, toDb(now), toDb(to), toDb(from)],
    )) as any[];
    const toInterval = (r: any): Interval => ({ start: fromDb(r.starts_at), end: fromDb(r.ends_at) });
    const excludedHolds = new Set(opts.excludeHoldIds ?? []);
    return {
        bookings: bookingRows.filter((r) => r.id !== opts.excludeBookingId).map(toInterval),
        holds: holdRows.filter((r) => !excludedHolds.has(r.id)).map(toInterval),
        excludedBooking: opts.excludeBookingId ? bookingRows.filter((r) => r.id === opts.excludeBookingId).map(toInterval) : [],
    };
}

export async function computeSlots(p: ComputeSlotsParams): Promise<SlotsResult> {
    const mt = p.meetingType;
    if (mt.link_only_url) return { mode: "link_only", url: mt.link_only_url, slots: [], provider_degraded: false };
    const attendeeTz = assertIanaTimeZone(p.attendeeTimezone, "attendee_timezone");
    const from = ms(p.from);
    const to = ms(p.to);
    const now = p.now ?? Date.now();
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw invalid("to", "to must be after from");
    if (to - from > MAX_RANGE_DAYS * 24 * 60 * MS.MINUTE) throw invalid("to", `The range may not exceed ${MAX_RANGE_DAYS} days`);

    const loaded = await loadHostSchedule(p.workspaceId, p.host, mt.schedule_id);
    if (!loaded) return { mode: "slots", slots: [], provider_degraded: false, degraded_reason: "no_schedule", host_timezone: null, attendee_timezone: attendeeTz };
    const schedule = effectiveSchedule(loaded.engine, mt);

    let degraded = false;
    let reason: "provider_error" | "auth_revoked" | "incomplete" | undefined;
    let source: "mirror" | undefined;
    let busy: Interval[] = [];
    const hostCal = p.hostCalendar === undefined ? await resolveHostCalendar(p.workspaceId, p.host) : p.hostCalendar;
    const margin = Math.max(schedule.bufferBeforeMin, schedule.bufferAfterMin) * MS.MINUTE + MS.DAY;
    if (hostCal) {
        if (hostCal.status !== "active") {
            return { mode: "slots", slots: [], provider_degraded: true, degraded_reason: "auth_revoked", host_timezone: schedule.timezone, attendee_timezone: attendeeTz };
        }
        try {
            const result = await fetchBusy(hostCal, from - margin, to + margin, { bypassCache: p.bypassCache, now });
            busy = result.busy;
            if (result.incomplete) {
                degraded = true;
                reason = "incomplete";
            }
        } catch (err) {
            if (err instanceof ProviderError && err.code === "auth_revoked") {
                return { mode: "slots", slots: [], provider_degraded: true, degraded_reason: "auth_revoked", host_timezone: schedule.timezone, attendee_timezone: attendeeTz };
            }
            degraded = true;
            reason = "provider_error";
            // the synced copy of the calendar is a better stand-in than no external busy time at all
            const mirrored = await mirrorFallbackBusy(hostCal, from - margin, to + margin, now);
            if (mirrored) {
                busy = mirrored;
                source = "mirror";
            }
        }
    }

    const occupied = await loadOccupied(p.workspaceId, p.host, from - margin, to + margin, now, { excludeBookingId: p.excludeBookingId, excludeHoldIds: p.excludeHoldIds });
    if (occupied.excludedBooking.length > 0) {
        // the booking being moved has its own event in the provider's busy list: it must not block its own new time
        busy = busy.filter((b) => !occupied.excludedBooking.some((e) => e.start === b.start && e.end === b.end));
    }

    const raw = computeSlotsPure({
        now,
        from,
        to,
        schedule,
        durationMin: Number(mt.duration_min),
        stepMin: Number(mt.slot_step_min),
        busy,
        bookings: occupied.bookings,
        holds: occupied.holds,
        limit: p.limit,
    });
    const expiry = now + SLOT_TOKEN_TTL_MS;
    const slots: SlotOut[] = raw.map((s) => ({
        starts_at: new Date(s.start).toISOString(),
        ends_at: new Date(s.end).toISOString(),
        slot_token: p.sign === false ? "" : signSlot(p.workspaceId, p.host, mt.id, s.start, s.end, expiry),
        attendee_local: presentInstant(s.start, attendeeTz),
        host_local: presentInstant(s.start, schedule.timezone),
    }));
    return { mode: "slots", slots, provider_degraded: degraded, ...(reason ? { degraded_reason: reason } : {}), ...(source ? { degraded_source: source } : {}), host_timezone: schedule.timezone, attendee_timezone: attendeeTz };
}

// ---------------------------------------------------------------------------------------------------------------------
// Offered slot tokens
// ---------------------------------------------------------------------------------------------------------------------

export function signSlot(workspaceId: string, hostUserId: string, meetingTypeId: string, startMs: number, endMs: number, expiresAtMs: number): string {
    return signToken({ k: "slot", w: workspaceId, h: hostUserId, m: meetingTypeId, s: startMs, e: endMs, x: expiresAtMs });
}

/** True when the token is genuine, unexpired and names exactly this workspace, host, meeting type and interval. */
export function slotTokenMatches(token: string | undefined, workspaceId: string, hostUserId: string, meetingTypeId: string, startMs: number, endMs: number, now = Date.now()): boolean {
    if (!token) return false;
    const payload = verifyToken(token, "slot", now);
    return !!payload && payload.w === workspaceId && payload.h === hostUserId && payload.m === meetingTypeId && payload.s === startMs && payload.e === endMs;
}

/** Is this exact start currently offerable? Used when the caller has no offered_slot_token. */
export async function isSlotAvailable(p: Omit<ComputeSlotsParams, "from" | "to" | "sign" | "limit"> & { startMs: number }): Promise<boolean> {
    const { startMs, ...rest } = p;
    const result = await computeSlots({ ...rest, from: startMs, to: startMs + 60_000, sign: false, limit: 5 });
    return result.mode === "slots" && result.slots.some((s) => Date.parse(s.starts_at) === startMs);
}

/** Entry point for a meeting type: link-only mode returns the external URL, otherwise the slots. */
export async function getBookingEntry(workspaceId: string, meetingTypeId: string, params: { from: string | number | Date; to: string | number | Date; attendeeTimezone: string; now?: number }): Promise<SlotsResult> {
    const mt = await loadMeetingType(workspaceId, meetingTypeId);
    if (!Number(mt.is_active)) throw new BookingError(404, "not_found", "Meeting type not found");
    if (mt.link_only_url) return { mode: "link_only", url: mt.link_only_url, slots: [], provider_degraded: false };
    if (!mt.host_user_id) throw invalid("meeting_type_id", "This meeting type has no host");
    return computeSlots({ workspaceId, host: mt.host_user_id, meetingType: mt, ...params });
}
