/**
 * Between the booking core and a calendar provider.
 *
 * The core never talks to Google: it asks `resolveHostCalendar` which connection (if any) a host has and calls the
 * provider interface (services/calendar/provider.ts). A host without a connection works in LOCAL mode: the booking is
 * recorded in Plutomis, an ICS is available, nothing is written to an external calendar.
 *
 * The default resolver reads the connection tables of the Google connector (calendar_connections and calendars, migration 45).
 * A missing table means "no connection" (local mode); any other SQL error
 * surfaces, because silently falling back to local mode would hide external conflicts. Tests and other connectors can
 * replace it with `setHostCalendarResolver`.
 */
import { query } from "@plutomis/db";
import { getCalendarProvider, ProviderError, type BusyInterval, type CalendarConnectionRef, type CalendarProvider, type ProviderName } from "../calendar/provider.js";
import { supportsAvailability } from "../calendar/config.js";
import { mirrorBusyIfFresh } from "../calendar/sync/mirror.js";
import { fromDb, isMissingTable } from "./common.js";
import type { Interval } from "./slot-engine.js";

export type HostCalendar = {
    /** 'active' is usable; anything else (needs_reauth, revoked, error, paused) means availability is unknown */
    status: string;
    conn: CalendarConnectionRef;
    /** calendars whose busy time blocks slots */
    checkCalendarIds: string[];
    /** the calendar new events are written to */
    writeCalendarId: string;
};

export type HostCalendarResolver = (workspaceId: string, hostUserId: string) => Promise<HostCalendar | null>;

const defaultResolver: HostCalendarResolver = async (workspaceId, hostUserId) => {
    let connections: any[];
    try {
        connections = (await query(
            `SELECT id, workspace_id, user_id, provider, account_email, status FROM calendar_connections
         WHERE workspace_id = ? AND user_id = ? AND provider = 'google'
         ORDER BY (status = 'active') DESC, connected_at DESC LIMIT 1`,
            [workspaceId, hostUserId],
        )) as any[];
    } catch (err) {
        if (isMissingTable(err)) return null;
        throw err;
    }
    const c = connections[0];
    if (!c) return null;
    const calendars = (await query(
        `SELECT external_id, selected_for_availability, selected_for_booking, is_primary FROM calendars WHERE workspace_id = ? AND connection_id = ?`,
        [workspaceId, c.id],
    )) as any[];
    const checkCalendarIds = calendars.filter((x) => Number(x.selected_for_availability) === 1 && supportsAvailability(String(x.external_id))).map((x) => String(x.external_id));
    const write = calendars.find((x) => Number(x.selected_for_booking) === 1) ?? calendars.find((x) => Number(x.is_primary) === 1);
    const writeCalendarId = String(write?.external_id ?? "primary");
    if (!checkCalendarIds.includes(writeCalendarId)) checkCalendarIds.push(writeCalendarId);
    return {
        status: String(c.status),
        conn: { id: c.id, workspaceId: c.workspace_id, userId: c.user_id, provider: c.provider as ProviderName, accountEmail: c.account_email },
        checkCalendarIds,
        writeCalendarId,
    };
};

let resolver: HostCalendarResolver = defaultResolver;
export function setHostCalendarResolver(next: HostCalendarResolver | null): void {
    resolver = next ?? defaultResolver;
}
export const resolveHostCalendar: HostCalendarResolver = (workspaceId, hostUserId) => resolver(workspaceId, hostUserId);

export function providerFor(hostCal: HostCalendar): CalendarProvider {
    return getCalendarProvider(hostCal.conn.provider);
}

// ---------------------------------------------------------------------------------------------------------------------
// Retry with backoff for provider calls. Only retryable ProviderErrors are retried; everything else is thrown at once.
// ---------------------------------------------------------------------------------------------------------------------

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let sleep: (ms: number) => Promise<void> = defaultSleep;
/** Tests only: replace the backoff sleep (pass null to restore). */
export function setBackoffSleep(fn: ((ms: number) => Promise<void>) | null): void {
    sleep = fn ?? defaultSleep;
}

export async function withProviderRetry<T>(fn: () => Promise<T>, attempts = 3, delays = [250, 1000]): Promise<T> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
        try {
            return await fn();
        } catch (err) {
            last = err;
            if (!(err instanceof ProviderError) || !err.retryable || i === attempts - 1) throw err;
            await sleep(delays[Math.min(i, delays.length - 1)]);
        }
    }
    throw last;
}

// ---------------------------------------------------------------------------------------------------------------------
// Free/busy with a short-lived cache. Confirming always bypasses the cache.
// ---------------------------------------------------------------------------------------------------------------------

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 500;
const CACHE_BUCKET_MS = 5 * 60_000;
const cache = new Map<string, { at: number; busy: Interval[]; missing: boolean }>();
export const clearBusyCache = () => cache.clear();

const toInterval = (b: BusyInterval): Interval => ({ start: Date.parse(b.start), end: Date.parse(b.end) });

export type BusyResult = { busy: Interval[]; /** a requested calendar was missing from the answer */ incomplete: boolean };

/** Busy intervals over [from, to) from every checked calendar; throws ProviderError on provider failure (after retries). */
export async function fetchBusy(hostCal: HostCalendar, from: number, to: number, opts: { bypassCache?: boolean; now?: number } = {}): Promise<BusyResult> {
    const now = opts.now ?? Date.now();
    // widen the window to 5 minute boundaries: a superset answers the same question, and nearby calls share one cache entry
    from = Math.floor(from / CACHE_BUCKET_MS) * CACHE_BUCKET_MS;
    to = Math.ceil(to / CACHE_BUCKET_MS) * CACHE_BUCKET_MS;
    const key = `${hostCal.conn.id}|${[...hostCal.checkCalendarIds].sort().join(",")}|${from}|${to}`;
    if (!opts.bypassCache) {
        const hit = cache.get(key);
        if (hit && now - hit.at < CACHE_TTL_MS) return { busy: hit.busy, incomplete: hit.missing };
    }
    const provider = providerFor(hostCal);
    const answer = await withProviderRetry(() =>
        provider.freeBusy(hostCal.conn, { calendarIds: hostCal.checkCalendarIds, timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString() }),
    );
    const busy: Interval[] = [];
    let missing = false;
    for (const id of hostCal.checkCalendarIds) {
        const list = answer[id];
        if (!Array.isArray(list)) {
            missing = true;
            continue;
        }
        for (const b of list) {
            const i = toInterval(b);
            if (Number.isFinite(i.start) && Number.isFinite(i.end)) busy.push(i);
        }
    }
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, { at: now, busy, missing });
    return { busy, incomplete: missing };
}

/**
 * Fallback for when free/busy cannot be reached: the busy time of the host's mirrored calendars (migration 50, kept fresh by push
 * notifications and a 15 minute poll), or null when any checked calendar is not synced, not "ok", older than 30 minutes, or the window is
 * outside what the mirror holds. Only ever used to OFFER slots with `provider_degraded: true`; confirming a booking always asks free/busy
 * afresh and, if that is unreachable, leaves the booking `needs_attention` instead of confirming on cached data.
 */
export async function mirrorFallbackBusy(hostCal: HostCalendar, from: number, to: number, now = Date.now()): Promise<Interval[] | null> {
    try {
        return await mirrorBusyIfFresh(hostCal.conn.workspaceId, hostCal.conn.id, hostCal.checkCalendarIds, from, to, now);
    } catch {
        return null;
    }
}

export { fromDb };
