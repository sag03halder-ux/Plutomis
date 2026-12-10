/**
 * The scheduling tools (stage B3/K6). Server side and deterministic: the model never calls them and never supplies a time, a link, an address
 * or an id. The turn planner (lib/bot-scheduling.ts) decides which tool a turn needs from the lead's words with hard rules, the parameters
 * come from stored state, and every result is filled into the message through placeholders.
 *
 *   propose_slots  read only: calls the slot engine for the campaign's default meeting type and returns 2 or 3 signed slots in the lead's zone
 *   book_slot      creates a booking through the booking core, source `bot`, idempotency key from conversation and turn; refuses without a
 *                  confirmed address unless the caller explicitly asks for a local-only booking (no attendee, no invite)
 *   reschedule     moves the lead's own booking (looked up by lead and workspace, never by an id from text)
 *   cancel         cancels the lead's own booking
 *   share_link     the link-only fallback
 *
 * Every tool returns a `ToolCallLog` row so the turn, the review card and the sandbox can show what was called.
 */
import { createHash } from "node:crypto";
import { queryOne } from "@plutomis/db";
import { constraintToWindows, type DateConstraint } from "../../../lib/bot-dates.js";
import { slotLabel, type OfferedSlot } from "../../../lib/bot-scheduling.js";
import { BookingError } from "../../booking/common.js";
import { cancelBooking, createBooking, loadBooking, rescheduleBooking, shapeBooking, type BookingOut } from "../../booking/bookings.service.js";
import { loadMeetingType, type MeetingTypeRow } from "../../booking/meeting-types.service.js";
import { computeSlots, MAX_RANGE_DAYS } from "../../booking/slots.service.js";
import { localDateOf, localParts, MS } from "../../booking/tz.js";
import type { ProposeResult, ToolCallLog } from "./types.js";

export class SchedulingToolError extends Error {
    constructor(public code: "email_not_confirmed" | "slot_taken" | "booking_not_found" | "booking_failed" | "not_allowed", message: string, public detail?: Record<string, unknown>) {
        super(message);
        this.name = "SchedulingToolError";
    }
}

const SEARCH_DAYS = 21;
const SLOT_SEARCH_LIMIT = 400;

/** at most `count` slots, spread over different days, with a spread of times of the day; never two slots less than two hours apart on one day */
export function pickDiverse<T extends { start: number }>(slots: T[], count: number, tz: string): T[] {
    if (slots.length <= count && slots.length <= 1) return slots.slice(0, count);
    const sorted = [...slots].sort((a, b) => a.start - b.start);
    const byDay = new Map<string, T[]>();
    for (const s of sorted) {
        const day = localDateOf(s.start, tz);
        (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(s);
    }
    const days = [...byDay.keys()];
    const targets = [600, 900, 690];
    const picked: T[] = [];
    for (let i = 0; i < Math.min(count, days.length); i++) {
        const list = byDay.get(days[i]!)!;
        const target = targets[i % targets.length]!;
        const minutes = (s: T) => {
            const p = localParts(s.start, tz);
            return p.hour * 60 + p.minute;
        };
        picked.push(list.reduce((best, s) => (Math.abs(minutes(s) - target) < Math.abs(minutes(best) - target) ? s : best), list[0]!));
    }
    // fewer days than slots wanted: add more from the same days, at least two hours apart
    for (const s of sorted) {
        if (picked.length >= count) break;
        if (picked.includes(s)) continue;
        if (picked.every((p) => Math.abs(p.start - s.start) >= 2 * 3_600_000)) picked.push(s);
    }
    return picked.sort((a, b) => a.start - b.start).slice(0, count);
}

export type ProposeArgs = {
    workspaceId: string;
    meetingType: MeetingTypeRow;
    tz: string;
    constraint: DateConstraint | null;
    excludeStarts: string[];
    count: number;
    language: string | null;
    now?: number;
    excludeBookingId?: string | null;
};

/** Calls the slot engine for the meeting type and returns the best 2 or 3 slots inside what the lead asked for (or the next open ones). */
export async function proposeSlots(a: ProposeArgs): Promise<{ result: ProposeResult; log: ToolCallLog }> {
    const started = Date.now();
    const now = a.now ?? Date.now();
    const mt = a.meetingType;
    const params = { meeting_type_id: mt.id, timezone: a.tz, count: a.count, constraint: a.constraint ? { from: a.constraint.startDate, to: a.constraint.endDate, time_from: a.constraint.timeFrom, time_to: a.constraint.timeTo, weekdays: a.constraint.weekdays } : null, excluded: a.excludeStarts.length };
    if (mt.link_only_url) {
        const result: ProposeResult = { mode: "link_only", url: mt.link_only_url };
        return { result, log: { tool: "propose_slots", params, ok: true, result: { mode: "link_only" }, ms: Date.now() - started } };
    }
    if (!mt.host_user_id) throw new SchedulingToolError("not_allowed", "The meeting type has no host");
    const excluded = new Set(a.excludeStarts.map((s) => Date.parse(s)));

    const search = async (windows: [number, number][]) => {
        const from = Math.min(...windows.map((w) => w[0]));
        const to = Math.min(Math.max(...windows.map((w) => w[1])), from + MAX_RANGE_DAYS * MS.DAY);
        const res = await computeSlots({ workspaceId: a.workspaceId, host: mt.host_user_id!, meetingType: mt, from, to, attendeeTimezone: a.tz, now, limit: SLOT_SEARCH_LIMIT, excludeBookingId: a.excludeBookingId ?? undefined });
        if (res.mode !== "slots") return { slots: [] as { start: number; end: number; token: string }[], degraded: false, reason: undefined as string | undefined };
        const inside = res.slots
            .map((s) => ({ start: Date.parse(s.starts_at), end: Date.parse(s.ends_at), token: s.slot_token }))
            .filter((s) => !excluded.has(s.start) && windows.some(([x, y]) => s.start >= x && s.start < y));
        return { slots: inside, degraded: res.provider_degraded, reason: res.degraded_reason };
    };

    let widened = false;
    let windows = a.constraint ? constraintToWindows(a.constraint, now, { fallbackDays: SEARCH_DAYS, maxDays: 90 }) : [];
    let found = windows.length > 0 ? await search(windows) : { slots: [], degraded: false, reason: undefined as string | undefined };
    if (found.slots.length === 0 && (a.constraint || windows.length === 0)) {
        widened = !!a.constraint;
        windows = [[now, now + SEARCH_DAYS * MS.DAY]];
        const wide = await search(windows);
        found = { slots: wide.slots, degraded: found.degraded || wide.degraded, reason: wide.reason ?? found.reason };
    }
    const picked = pickDiverse(found.slots, a.count, a.tz);
    const slots: OfferedSlot[] = picked.map((s) => ({ starts_at: new Date(s.start).toISOString(), ends_at: new Date(s.end).toISOString(), slot_token: s.token, label: slotLabel(s.start, a.tz, a.language) }));
    const result: ProposeResult = { mode: "slots", slots, widened, degraded: found.degraded, ...(found.reason ? { reason: found.reason } : {}) };
    return { result, log: { tool: "propose_slots", params, ok: true, result: { slots: slots.map((s) => s.starts_at), widened, degraded: found.degraded, reason: found.reason ?? null }, ms: Date.now() - started } };
}

// ---------------------------------------------------------------------------------------------------------------------------------

/** Idempotency key of a booking made from a conversation turn: the same turn can never book twice. */
export function bookingKey(workspaceId: string, leadId: string, turnId: string, suffix = "book"): string {
    const base = `bot:${suffix}:${leadId}:${turnId}`;
    return base.length <= 191 ? base : `bot:${suffix}:${createHash("sha256").update(`${workspaceId}:${leadId}:${turnId}`).digest("hex")}`;
}

export type BookSlotArgs = {
    workspaceId: string;
    leadId: string;
    personId?: string | null;
    meetingTypeId: string;
    slot: { starts_at: string; slot_token?: string | null };
    attendeeName: string;
    /** the address the lead gave AND confirmed; null books locally */
    confirmedEmail: string | null;
    /** an explicit local-only booking (no attendee, no invite). Without it a missing confirmed address is an error. */
    allowWithoutEmail?: boolean;
    timezone: string;
    key: string;
    now?: number;
};

const SLOT_TAKEN_CODES = new Set(["slot_unavailable", "slot_not_offered", "slot_held", "day_full"]);

export async function bookSlot(a: BookSlotArgs): Promise<{ booking: BookingOut; created: boolean; warnings: string[]; log: ToolCallLog }> {
    const started = Date.now();
    const params = { meeting_type_id: a.meetingTypeId, starts_at: a.slot.starts_at, timezone: a.timezone, invite: !!a.confirmedEmail, key: a.key };
    if (!a.confirmedEmail && !a.allowWithoutEmail) {
        throw new SchedulingToolError("email_not_confirmed", "No invite and no booking before the lead confirmed an email address", params);
    }
    const mt = await loadMeetingType(a.workspaceId, a.meetingTypeId);
    const base = {
        meetingTypeId: mt.id,
        hostUserId: mt.host_user_id,
        startsAt: a.slot.starts_at,
        attendeeName: (a.attendeeName || "Guest").slice(0, 255),
        attendeeEmail: a.confirmedEmail,
        attendeeEmailConfirmed: !!a.confirmedEmail,
        attendeeTimezone: a.timezone,
        leadId: a.leadId,
        personId: a.personId ?? null,
        notes: "Booked by the AI bot after the lead agreed in chat.",
        source: "bot" as const,
        idempotencyKey: a.key,
        actor: { type: "agent" as const, id: "bot", onBehalfOfUserId: mt.host_user_id },
    };
    const attempt = (token?: string | null) => createBooking(a.workspaceId, { ...base, ...(token ? { offeredSlotToken: token } : {}) }, { now: a.now });
    try {
        let res;
        try {
            res = await attempt(a.slot.slot_token);
        } catch (err) {
            // an expired token is not a taken slot: look at the slot itself once
            if (err instanceof BookingError && err.code === "slot_not_offered" && a.slot.slot_token) res = await attempt(null);
            else throw err;
        }
        const log: ToolCallLog = { tool: "book_slot", params, ok: true, result: { booking_id: res.booking.id, status: res.booking.status, created: res.created, warnings: res.warnings, invite: !!a.confirmedEmail }, ms: Date.now() - started };
        return { booking: res.booking, created: res.created, warnings: res.warnings, log };
    } catch (err) {
        if (err instanceof BookingError && SLOT_TAKEN_CODES.has(err.code)) throw new SchedulingToolError("slot_taken", "The slot was taken between the offer and the confirmation", { code: err.code, ...params });
        if (err instanceof BookingError) throw new SchedulingToolError("booking_failed", err.message, { code: err.code, ...params });
        throw err;
    }
}

/** The lead's own booking, or null. Looked up by workspace and lead, never by an id that came from text. */
async function ownBooking(workspaceId: string, leadId: string, bookingId: string): Promise<BookingOut> {
    const row = (await queryOne(`SELECT id FROM bookings WHERE workspace_id = ? AND id = ? AND lead_id = ? LIMIT 1`, [workspaceId, bookingId, leadId])) as { id: string } | null;
    if (!row) throw new SchedulingToolError("booking_not_found", "That booking does not belong to this lead");
    return shapeBooking(await loadBooking(workspaceId, bookingId));
}

export async function rescheduleSlot(a: { workspaceId: string; leadId: string; bookingId: string; slot: { starts_at: string; slot_token?: string | null }; now?: number }): Promise<{ booking: BookingOut; log: ToolCallLog }> {
    const started = Date.now();
    const current = await ownBooking(a.workspaceId, a.leadId, a.bookingId);
    const params = { booking_id: a.bookingId, from: current.starts_at, to: a.slot.starts_at };
    const actor = { type: "agent" as const, id: "bot", onBehalfOfUserId: current.host_user_id };
    const attempt = (token?: string | null) => rescheduleBooking(a.workspaceId, a.bookingId, { startsAt: a.slot.starts_at, ...(token ? { offeredSlotToken: token } : {}), notifyAttendee: true, actor }, { now: a.now });
    try {
        let res;
        try {
            res = await attempt(a.slot.slot_token);
        } catch (err) {
            if (err instanceof BookingError && err.code === "slot_not_offered" && a.slot.slot_token) res = await attempt(null);
            else throw err;
        }
        return { booking: res.booking, log: { tool: "reschedule", params, ok: true, result: { booking_id: res.booking.id, status: res.booking.status, starts_at: res.booking.starts_at }, ms: Date.now() - started } };
    } catch (err) {
        if (err instanceof BookingError && SLOT_TAKEN_CODES.has(err.code)) throw new SchedulingToolError("slot_taken", "The new slot was taken", { code: err.code, ...params });
        if (err instanceof BookingError) throw new SchedulingToolError("booking_failed", err.message, { code: err.code, ...params });
        throw err;
    }
}

export async function cancelOwnBooking(a: { workspaceId: string; leadId: string; bookingId: string }): Promise<{ booking: BookingOut; log: ToolCallLog }> {
    const started = Date.now();
    const current = await ownBooking(a.workspaceId, a.leadId, a.bookingId);
    const params = { booking_id: a.bookingId, starts_at: current.starts_at };
    try {
        const res = await cancelBooking(a.workspaceId, a.bookingId, { reason: "Cancelled by the lead in chat", cancelledBy: "attendee", notifyAttendee: true, actor: { type: "agent", id: "bot", onBehalfOfUserId: current.host_user_id } });
        return { booking: res.booking, log: { tool: "cancel", params, ok: true, result: { booking_id: res.booking.id, status: res.booking.status }, ms: Date.now() - started } };
    } catch (err) {
        if (err instanceof BookingError) throw new SchedulingToolError("booking_failed", err.message, { code: err.code, ...params });
        throw err;
    }
}

export const shareLinkLog = (url: string): ToolCallLog => ({ tool: "share_link", params: {}, ok: true, result: { link: url.replace(/^(https?:\/\/[^/]+).*/, "$1/...") } });
