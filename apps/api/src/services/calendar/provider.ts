/**
 * The calendar provider contract. Booking code (slots, bookings, holds) only talks to this interface, never to Google
 * directly, so the real Google connector, a fake for tests and later Microsoft are interchangeable.
 * All instants are ISO 8601 strings in UTC ("2026-11-03T14:00:00.000Z"); time zones are IANA ids ("Europe/Berlin"), never offsets.
 */

export type ProviderName = "google" | "fake";

/** What a provider call needs to know about the connection; tokens are resolved by the provider from the encrypted store. */
export interface CalendarConnectionRef {
    id: string;
    workspaceId: string;
    userId: string;
    provider: ProviderName;
    accountEmail: string;
}

export interface ProviderCalendar {
    id: string;
    summary: string;
    primary: boolean;
    timeZone: string | null;
    accessRole: "owner" | "writer" | "reader" | "freeBusyReader" | string;
}

export interface BusyInterval {
    start: string;
    end: string;
}

export interface CreateEventInput {
    calendarId: string;
    /** Deterministic id derived from the booking id, so a retry after a lost response cannot create a second event. */
    eventId: string;
    summary: string;
    description?: string;
    startsAt: string;
    endsAt: string;
    timeZone: string;
    /** Exactly one attendee at most: the lead, only after the address was given and confirmed. */
    attendeeEmail?: string | null;
    addMeet: boolean;
    sendUpdates: "all" | "none";
    location?: string | null;
    /** Idempotency key for the conference request. */
    requestId: string;
}

export interface UpdateEventPatch {
    summary?: string;
    description?: string;
    startsAt?: string;
    endsAt?: string;
    timeZone?: string;
    sendUpdates?: "all" | "none";
}

export interface ProviderEvent {
    externalEventId: string;
    htmlLink: string | null;
    meetUrl: string | null;
    etag: string | null;
    status: "confirmed" | "tentative" | "cancelled";
    startsAt: string;
    endsAt: string;
    attendeeEmails: string[];
}

export type ProviderErrorCode = "auth_revoked" | "rate_limited" | "conflict" | "not_found" | "transient" | "invalid";

export class ProviderError extends Error {
    code: ProviderErrorCode;
    retryable: boolean;
    /** The HTTP status the provider answered with, when there was one (sync needs 410 Gone apart from 404). */
    status?: number;
    constructor(code: ProviderErrorCode, message: string, retryable = code === "rate_limited" || code === "transient", status?: number) {
        super(message);
        this.name = "ProviderError";
        this.code = code;
        this.retryable = retryable;
        if (status !== undefined) this.status = status;
    }
}

export interface CalendarProvider {
    readonly name: ProviderName;
    listCalendars(conn: CalendarConnectionRef): Promise<ProviderCalendar[]>;
    /** Busy intervals per calendar id for [timeMin, timeMax). */
    freeBusy(conn: CalendarConnectionRef, input: { calendarIds: string[]; timeMin: string; timeMax: string }): Promise<Record<string, BusyInterval[]>>;
    /** Must be idempotent on `eventId`: a second call with the same id returns the existing event (or a `conflict` error the caller resolves with getEvent). */
    createEvent(conn: CalendarConnectionRef, input: CreateEventInput): Promise<ProviderEvent>;
    updateEvent(conn: CalendarConnectionRef, calendarId: string, eventId: string, patch: UpdateEventPatch): Promise<ProviderEvent>;
    cancelEvent(conn: CalendarConnectionRef, calendarId: string, eventId: string, opts: { sendUpdates: "all" | "none" }): Promise<void>;
    getEvent(conn: CalendarConnectionRef, calendarId: string, eventId: string): Promise<ProviderEvent | null>;
}

// ── Two-way sync capability (stage K3) ───────────────────────────────────────────────────────────────────────────────
// Optional: a provider that can push-notify and list changes implements CalendarSyncProvider. The booking core never uses it.

/** One event as the sync reads it. Attendee addresses are carried only so the caller can compare them with a booking's attendee; they are never stored. */
export interface SyncedEvent {
    externalEventId: string;
    status: "confirmed" | "tentative" | "cancelled";
    /** UTC instants; null for a cancelled tombstone that Google sent without times. */
    startsAt: string | null;
    endsAt: string | null;
    allDay: boolean;
    transparency: "busy" | "free";
    eventType: string;
    etag: string | null;
    /** Google's `updated` (ISO UTC), the ordering key. */
    updatedAt: string | null;
    /** Only filled for the calendar owner's own opt-in; the caller decides whether to store it. */
    summary: string | null;
    attendeeResponses: { email: string; status: string }[];
    /** The calendar owner declined this event (so it does not block time). */
    selfDeclined: boolean;
}

export interface SyncRequest {
    /** The calendar's id on the provider (for Google, an address or "primary"). */
    calendarId: string;
    /** null = full sync. */
    syncToken: string | null;
    /** Full sync only: the window to mirror. A sync token cannot be combined with a window. */
    timeMin?: string;
    timeMax?: string;
    /** For all-day events: the calendar's own IANA zone. */
    calendarTimeZone: string | null;
    /** Ask for event titles. Default false: titles are not even requested from the provider unless the owner opted in. */
    includeTitles?: boolean;
}

export interface SyncPage {
    events: SyncedEvent[];
    /** The token for the next incremental sync, from the LAST page. null when the provider did not send one. */
    nextSyncToken: string | null;
    /** The token was refused (Google answered 410): the caller wipes its mirror and runs a full sync. */
    gone: boolean;
}

export interface WatchChannelInfo {
    channelId: string;
    /** The provider's id for the watched resource (needed to stop the channel). */
    resourceId: string;
    /** ISO UTC expiry chosen by the provider. */
    expiresAt: string;
}

export interface CalendarSyncProvider extends CalendarProvider {
    syncEvents(conn: CalendarConnectionRef, req: SyncRequest): Promise<SyncPage>;
    watchEvents(conn: CalendarConnectionRef, calendarId: string, opts: { channelId: string; token: string; address: string; ttlSeconds?: number }): Promise<WatchChannelInfo>;
    stopChannel(conn: CalendarConnectionRef, channel: { channelId: string; resourceId: string }): Promise<void>;
    /** Forces a token refresh now (the daily health check): throws auth_revoked when the grant is gone. */
    checkAuth(conn: CalendarConnectionRef): Promise<void>;
}

export function isSyncProvider(p: CalendarProvider | null | undefined): p is CalendarSyncProvider {
    const x = p as any;
    return !!x && typeof x.syncEvents === "function" && typeof x.watchEvents === "function" && typeof x.stopChannel === "function" && typeof x.checkAuth === "function";
}

// ── Reading upcoming events (automatic meeting recording) ─────────────────────────────────────────────────────────────
// Optional: a provider that can list the events of the person's own calendar for a short window. Only the fields meeting recording needs
// are requested (id, title, times, attendee flags, meeting link); nothing is stored by the caller.

export interface UpcomingEventsRequest {
    /** "primary" unless a caller knows better. */
    calendarId?: string;
    timeMin: string;
    timeMax: string;
}

export interface CalendarMeetingsProvider extends CalendarProvider {
    listUpcomingEvents(conn: CalendarConnectionRef, req: UpcomingEventsRequest): Promise<import("../../lib/meeting-calendar.js").RawCalendarEvent[]>;
}

export function isMeetingsProvider(p: CalendarProvider | null | undefined): p is CalendarMeetingsProvider {
    return !!p && typeof (p as any).listUpcomingEvents === "function";
}

const registry = new Map<ProviderName, CalendarProvider>();

export function registerCalendarProvider(provider: CalendarProvider): void {
    registry.set(provider.name, provider);
}

export function getCalendarProvider(name: ProviderName): CalendarProvider {
    const p = registry.get(name);
    if (!p) throw new ProviderError("invalid", `No calendar provider registered for ${name}`, false);
    return p;
}

/** Tests only. */
export function clearCalendarProviders(): void {
    registry.clear();
}
