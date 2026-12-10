/**
 * Calendar meetings the extension may record automatically (pure: no database, no network, no clock except the `nowMs` you pass).
 *
 * An event qualifies when it is on the person's own Google Calendar, has a Google Meet link, is not cancelled, declined or all-day, and
 * has at least one other attendee. A Meet link that belongs to a Plutomis booking is left to the booking. The recording window is from
 * AUTO_WINDOW.beforeMin minutes before the event starts to AUTO_WINDOW.afterMin minutes after it ends.
 *
 * Nothing here keeps the event title or attendee addresses beyond the returned `title` (sent only to the person's own paired browser).
 */
import { createHash } from "node:crypto";
import { meetingKey } from "./meeting-notes.js";

export const AUTO_WINDOW = { beforeMin: 2, afterMin: 15 } as const;
/** How far ahead the list looks. */
export const AUTO_LOOKAHEAD_MS = 4 * 3600_000;

export type CalendarStatus = "ok" | "not_connected" | "needs_reconnect" | "no_event_access" | "unavailable";

/** The few fields of a Google event that are ever requested (see GoogleCalendarProvider.listUpcomingEvents). */
export interface RawCalendarEvent {
    id?: string;
    summary?: string;
    status?: string;
    eventType?: string;
    start?: { dateTime?: string; date?: string };
    end?: { dateTime?: string; date?: string };
    hangoutLink?: string;
    location?: string;
    conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
    organizer?: { self?: boolean };
    attendees?: { email?: string; self?: boolean; responseStatus?: string; resource?: boolean }[];
    attendeesOmitted?: boolean;
}

export interface CalendarMeeting {
    kind: "calendar";
    event_ref: string;
    title: string;
    starts_at: string;
    ends_at: string;
    meeting_key: string;
    can_record_now: boolean;
    opens_at: string;
    closes_at: string;
}

export type SkipReason = "no_id" | "cancelled" | "not_a_meeting" | "all_day" | "bad_time" | "declined" | "solo" | "no_meet_link" | "booked" | "already_over" | "too_far" | "duplicate";

/** The reference stored with a recording: Google's event id, or a hash of it when it is unusually long. Never the title. */
export function eventRef(id: string): string {
    return id.length <= 128 ? id : `h:${createHash("sha256").update(id).digest("hex").slice(0, 40)}`;
}

/** The Google Meet code's key (`meet:abc-defg-hij`) of the event, or null. Only Meet links count. */
export function eventMeetKey(e: RawCalendarEvent): string | null {
    const candidates: unknown[] = [e.hangoutLink, ...(e.conferenceData?.entryPoints ?? []).filter((p) => p?.entryPointType === "video").map((p) => p.uri), e.location];
    for (const c of candidates) {
        const key = meetingKey(typeof c === "string" ? c.trim().split(/\s+/).find((w) => /meet\.google\.com/i.test(w)) ?? c : c);
        if (key?.startsWith("meet:")) return key;
    }
    return null;
}

export function recordingWindow(startMs: number, endMs: number) {
    return { opens_ms: startMs - AUTO_WINDOW.beforeMin * 60_000, closes_ms: endMs + AUTO_WINDOW.afterMin * 60_000 };
}

export function cleanTitle(v: unknown): string {
    const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
    return (s || "Untitled meeting").slice(0, 200);
}

export interface FilterOptions {
    nowMs: number;
    /** The connected account's email: used to recognise the person among the attendees when Google did not flag `self`. */
    selfEmail?: string | null;
    /** Meet keys of Plutomis bookings around now: an event with one of these links is the booking's, not a calendar meeting. */
    bookedKeys?: Iterable<string>;
    /** Also return events whose window already closed or that start later than the look-ahead (the session check wants to say WHY it is refused). */
    includeOutOfWindow?: boolean;
}

export interface FilterResult {
    meetings: CalendarMeeting[];
    skipped: Partial<Record<SkipReason, number>>;
}

function instantOf(t: { dateTime?: string; date?: string } | undefined): { ms: number | null; allDay: boolean } {
    if (t?.dateTime) {
        const ms = Date.parse(t.dateTime);
        return { ms: Number.isFinite(ms) ? ms : null, allDay: false };
    }
    return { ms: null, allDay: !!t?.date };
}

export function filterCalendarEvents(events: RawCalendarEvent[], opts: FilterOptions): FilterResult {
    const booked = new Set(opts.bookedKeys ?? []);
    const self = (opts.selfEmail ?? "").trim().toLowerCase();
    const skipped: FilterResult["skipped"] = {};
    const skip = (r: SkipReason) => void (skipped[r] = (skipped[r] ?? 0) + 1);
    const out: CalendarMeeting[] = [];
    const seenKeys = new Set<string>();
    for (const e of events) {
        if (typeof e?.id !== "string" || !e.id) { skip("no_id"); continue; }
        if (e.status === "cancelled") { skip("cancelled"); continue; }
        // focus time, out of office, working location: not meetings
        if (e.eventType && e.eventType !== "default") { skip("not_a_meeting"); continue; }
        const s = instantOf(e.start);
        const en = instantOf(e.end);
        if (s.allDay || en.allDay) { skip("all_day"); continue; }
        if (s.ms === null || en.ms === null || en.ms <= s.ms) { skip("bad_time"); continue; }
        const attendees = Array.isArray(e.attendees) ? e.attendees : [];
        const isSelf = (a: { email?: string; self?: boolean }) => a.self === true || (!!self && typeof a.email === "string" && a.email.toLowerCase() === self);
        const me = attendees.find(isSelf);
        if (me?.responseStatus === "declined") { skip("declined", ); continue; }
        // solo: nobody but the person (and rooms). Google leaves out the attendee list of very large events: that is not solo.
        const others = attendees.filter((a) => !isSelf(a) && !a.resource);
        if (others.length === 0 && !e.attendeesOmitted) { skip("solo"); continue; }
        const key = eventMeetKey(e);
        if (!key) { skip("no_meet_link"); continue; }
        if (booked.has(key)) { skip("booked"); continue; }
        const w = recordingWindow(s.ms, en.ms);
        if (!opts.includeOutOfWindow) {
            if (opts.nowMs > w.closes_ms) { skip("already_over"); continue; }
            if (opts.nowMs < w.opens_ms - AUTO_LOOKAHEAD_MS) { skip("too_far"); continue; }
        }
        if (seenKeys.has(key)) { skip("duplicate"); continue; }
        seenKeys.add(key);
        out.push({
            kind: "calendar",
            event_ref: eventRef(e.id),
            title: cleanTitle(e.summary),
            starts_at: new Date(s.ms).toISOString(),
            ends_at: new Date(en.ms).toISOString(),
            meeting_key: key,
            can_record_now: opts.nowMs >= w.opens_ms && opts.nowMs <= w.closes_ms,
            opens_at: new Date(w.opens_ms).toISOString(),
            closes_at: new Date(w.closes_ms).toISOString(),
        });
    }
    out.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
    return { meetings: out, skipped };
}

/** Which status a failed Google call means. `status` is the HTTP status when there was one. */
export function statusForProviderFailure(err: { code?: string; status?: number } | null | undefined): CalendarStatus {
    if (err?.code === "auth_revoked" || err?.status === 401) return "needs_reconnect";
    // 403 that is not a rate limit: the grant does not let this app read events on that calendar
    if (err?.status === 403 && err?.code !== "rate_limited") return "no_event_access";
    return "unavailable";
}

/** Merges the statuses of several connections: any working one is `ok`; otherwise the most actionable failure. */
export function mergeStatuses(list: CalendarStatus[]): CalendarStatus {
    if (list.length === 0) return "not_connected";
    if (list.includes("ok")) return "ok";
    for (const s of ["needs_reconnect", "no_event_access", "unavailable"] as const) if (list.includes(s)) return s;
    return "not_connected";
}

/** The granted scopes (space separated, as stored) allow reading events on the person's own calendars. */
export function scopesAllowEvents(scopes: string | null | undefined): boolean {
    if (!scopes) return false;
    const base = "https://www.googleapis.com/auth/";
    const granted = scopes.split(/\s+/).filter(Boolean);
    return ["calendar.events.owned", "calendar.events", "calendar.readonly", "calendar"].some((n) => granted.includes(base + n) || granted.includes(n));
}
