/**
 * Calendar meetings for automatic recording: reads the person's own Google calendar (through the connector that already exists, with the
 * scopes it already has), keeps the answer for a minute, and filters it with the pure rules in lib/meeting-calendar.ts.
 *
 * The scopes are not widened. `calendar.events.owned` is believed to let events.list return every event on calendars the person owns
 * (their invitations included). That has NOT been checked against a real account: if Google answers 403 the status is `no_event_access`
 * and the person is asked to reconnect, nothing fails.
 */
import { query } from "@plutomis/db";
import { AUTO_LOOKAHEAD_MS, AUTO_WINDOW, filterCalendarEvents, mergeStatuses, scopesAllowEvents, statusForProviderFailure, type CalendarMeeting, type CalendarStatus, type RawCalendarEvent } from "../../lib/meeting-calendar.js";
import { getCalendarProvider, isMeetingsProvider, ProviderError, type CalendarConnectionRef } from "../calendar/provider.js";
import { isMissingTable } from "../booking/common.js";

const CACHE_TTL_MS = 60_000;
type CacheEntry = { at: number; events: RawCalendarEvent[] };
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<RawCalendarEvent[]>>();

/** Tests only. */
export function clearCalendarMeetingsCache(): void {
    cache.clear();
    inflight.clear();
}

interface ConnRow {
    ref: CalendarConnectionRef;
    status: string;
    scopes: string | null;
}

async function connectionsOf(workspaceId: string, userId: string): Promise<ConnRow[]> {
    try {
        const rows = await query<any>(
            `SELECT id, workspace_id, user_id, provider, account_email, status, scopes FROM calendar_connections WHERE workspace_id = ? AND user_id = ? AND provider = 'google' ORDER BY (status = 'active') DESC, connected_at DESC LIMIT 3`,
            [workspaceId, userId],
        );
        return rows.map((r) => ({ ref: { id: r.id, workspaceId: r.workspace_id, userId: r.user_id, provider: "google" as const, accountEmail: r.account_email }, status: String(r.status), scopes: r.scopes ?? null }));
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}

export interface CalendarLookup {
    status: CalendarStatus;
    meetings: CalendarMeeting[];
}

export interface LookupOptions {
    now?: number;
    /** Skip the one-minute cache (session creation re-checks against Google) and also return events whose window is closed or not yet open. */
    strict?: boolean;
    /** Meet keys of Plutomis bookings: events with these links are the booking's. */
    bookedKeys?: Iterable<string>;
}

async function fetchEvents(conn: CalendarConnectionRef, timeMinMs: number, timeMaxMs: number, now: number, fresh: boolean): Promise<RawCalendarEvent[]> {
    const provider = getCalendarProvider(conn.provider);
    if (!isMeetingsProvider(provider)) throw new ProviderError("invalid", "This calendar provider cannot list events", false);
    if (!fresh) {
        const hit = cache.get(conn.id);
        if (hit && now - hit.at < CACHE_TTL_MS) return hit.events;
        const running = inflight.get(conn.id);
        if (running) return running;
    }
    const flight = provider.listUpcomingEvents(conn, { timeMin: new Date(timeMinMs).toISOString(), timeMax: new Date(timeMaxMs).toISOString() });
    if (fresh) return flight;
    const tracked = flight.then((events) => {
        cache.set(conn.id, { at: now, events });
        return events;
    });
    inflight.set(conn.id, tracked);
    tracked.then(() => inflight.delete(conn.id), () => inflight.delete(conn.id));
    return tracked;
}

/** The calendar meetings of this person that could be recorded, and why there are none when there are none. */
export async function calendarMeetingsFor(workspaceId: string, userId: string, opts: LookupOptions = {}): Promise<CalendarLookup> {
    const now = opts.now ?? Date.now();
    const conns = await connectionsOf(workspaceId, userId);
    if (conns.length === 0) return { status: "not_connected", meetings: [] };
    const statuses: CalendarStatus[] = [];
    const meetings: CalendarMeeting[] = [];
    // the list looks from 15 minutes back (an event that just ended can still be inside its window) to 4 hours ahead; a strict check looks further back
    const timeMin = now - (opts.strict ? 3 * 3600_000 : AUTO_WINDOW.afterMin * 60_000);
    const timeMax = now + AUTO_LOOKAHEAD_MS;
    for (const c of conns) {
        if (c.status !== "active") {
            statuses.push("needs_reconnect");
            continue;
        }
        if (!scopesAllowEvents(c.scopes)) {
            statuses.push("no_event_access");
            continue;
        }
        try {
            const events = await fetchEvents(c.ref, timeMin, timeMax, now, !!opts.strict);
            const { meetings: found } = filterCalendarEvents(events, { nowMs: now, selfEmail: c.ref.accountEmail, bookedKeys: opts.bookedKeys, includeOutOfWindow: !!opts.strict });
            meetings.push(...found);
            statuses.push("ok");
        } catch (err: any) {
            if (err instanceof ProviderError) statuses.push(statusForProviderFailure(err));
            else throw err;
        }
    }
    // one meeting seen through two connections is one meeting
    const seen = new Set<string>();
    const unique = meetings.filter((m) => (seen.has(m.event_ref) ? false : (seen.add(m.event_ref), true))).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
    return { status: mergeStatuses(statuses), meetings: unique };
}
