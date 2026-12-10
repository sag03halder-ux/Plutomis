/**
 * Push notifications and incremental sync for Google Calendar (stage K3).
 *
 *  - watchGoogleEvents: POST /calendars/{id}/events/watch with OUR channel id (<= 64 chars), `type: web_hook`, our HTTPS address,
 *    a random per-channel token and `params.ttl`. Google never renews a channel: callers create a new one (new id) before expiry
 *    and stop the old one (sync/channels.ts does that).
 *  - stopGoogleChannel: POST /channels/stop { id, resourceId }. An unknown channel (404) counts as stopped.
 *  - syncGoogleEvents: events.list. Full sync = no syncToken, a time window, all pages; incremental = syncToken, all pages with
 *    exactly the same parameters. The sync token of the LAST page is returned. 410 Gone on an incremental sync is reported as
 *    `gone` (the caller wipes its mirror and runs a full sync).
 *
 * Data minimisation: the `fields` parameter asks Google only for what availability and booking links need. Event titles are
 * not requested at all unless the caller says the owner opted in; descriptions, locations, conference data, creators and
 * attendees' names are never requested. Attendee addresses are requested (to notice that a booking's attendee declined) and
 * handed to the caller transiently; the caller never stores them.
 * Nothing here logs an event body.
 */
import { ProviderError } from "../provider.js";
import type { CalendarConnectionRef, SyncedEvent, SyncPage, SyncRequest, WatchChannelInfo } from "../provider.js";
import type { CallSpec } from "./google.js";
import { wallToUtc } from "../../booking/tz.js";

export interface GoogleApi {
    apiCall(conn: CalendarConnectionRef, spec: CallSpec): Promise<any>;
}

export const DEFAULT_WATCH_TTL_SECONDS = 7 * 24 * 3600;
export const MAX_SYNC_PAGES = 200;
const PAGE_SIZE = "250";

export interface WatchChannel {
    channelId: string;
    resourceId: string;
    expiresAt: string;
}

// ── mapping ──────────────────────────────────────────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function safeZone(tz: string | null | undefined): string {
    if (!tz) return "UTC";
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return tz;
    } catch {
        return "UTC";
    }
}

function instant(t: any, tz: string): { iso: string | null; allDay: boolean } {
    if (typeof t?.dateTime === "string") {
        const ms = Date.parse(t.dateTime);
        return { iso: Number.isFinite(ms) ? new Date(ms).toISOString() : null, allDay: false };
    }
    if (typeof t?.date === "string" && DATE_RE.test(t.date)) {
        // an all-day event starts at midnight of its date in the calendar's own zone
        try {
            return { iso: new Date(wallToUtc(t.date, 0, tz)).toISOString(), allDay: true };
        } catch {
            return { iso: null, allDay: true };
        }
    }
    return { iso: null, allDay: false };
}

/** Maps a Google events resource to a SyncedEvent. Total: unknown or missing fields become safe defaults. */
export function mapSyncedEvent(e: any, calendarTimeZone: string | null, includeTitles: boolean): SyncedEvent | null {
    const id = typeof e?.id === "string" ? e.id : "";
    if (!id) return null;
    const tz = safeZone(calendarTimeZone);
    const status = e?.status === "cancelled" ? "cancelled" : e?.status === "tentative" ? "tentative" : "confirmed";
    const start = instant(e?.start, tz);
    const end = instant(e?.end, tz);
    const eventType = typeof e?.eventType === "string" ? e.eventType.slice(0, 24) : "default";
    const attendees: any[] = Array.isArray(e?.attendees) ? e.attendees : [];
    const selfDeclined = attendees.some((a) => a?.self === true && a?.responseStatus === "declined");
    let transparency: "busy" | "free" = e?.transparency === "transparent" ? "free" : "busy";
    // Working location and birthday entries inform, they do not block (UNVERIFIED in the research, so the rule is explicit here).
    if (eventType === "workingLocation" || eventType === "birthday") transparency = "free";
    // Out of office always blocks time, and a declined event never does.
    if (eventType === "outOfOffice") transparency = "busy";
    if (selfDeclined) transparency = "free";
    return {
        externalEventId: id,
        status,
        startsAt: start.iso,
        endsAt: end.iso ?? start.iso,
        allDay: start.allDay,
        transparency,
        eventType,
        etag: typeof e?.etag === "string" ? e.etag.slice(0, 128) : null,
        updatedAt: typeof e?.updated === "string" && Number.isFinite(Date.parse(e.updated)) ? new Date(e.updated).toISOString() : null,
        summary: includeTitles && typeof e?.summary === "string" ? e.summary.slice(0, 255) : null,
        attendeeResponses: attendees
            .filter((a) => typeof a?.email === "string" && a.email)
            .map((a) => ({ email: String(a.email).trim().toLowerCase(), status: typeof a.responseStatus === "string" ? a.responseStatus : "needsAction" })),
        selfDeclined,
    };
}

// ── sync ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function eventFields(includeTitles: boolean): string {
    const item = ["id", "status", "etag", "updated", "start", "end", "transparency", "eventType", ...(includeTitles ? ["summary"] : []), "attendees(email,responseStatus,self)"];
    return `nextPageToken,nextSyncToken,items(${item.join(",")})`;
}

export async function syncGoogleEvents(api: GoogleApi, conn: CalendarConnectionRef, req: SyncRequest): Promise<SyncPage> {
    const includeTitles = req.includeTitles === true;
    const events: SyncedEvent[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_SYNC_PAGES) throw new ProviderError("invalid", `This calendar has more than ${MAX_SYNC_PAGES * Number(PAGE_SIZE)} events in the sync window`, false);
        // Every page repeats the same parameters; only pageToken changes.
        const query: Record<string, string | undefined> = {
            maxResults: PAGE_SIZE,
            singleEvents: "true",
            fields: eventFields(includeTitles),
            ...(req.syncToken ? { syncToken: req.syncToken } : { ...(req.timeMin ? { timeMin: new Date(req.timeMin).toISOString() } : {}), ...(req.timeMax ? { timeMax: new Date(req.timeMax).toISOString() } : {}) }),
            pageToken,
        };
        let res: any;
        try {
            res = await api.apiCall(conn, { op: "events.list", method: "GET", path: `/calendars/${encodeURIComponent(req.calendarId)}/events`, query });
        } catch (err) {
            if (err instanceof ProviderError && err.status === 410 && req.syncToken) return { events: [], nextSyncToken: null, gone: true };
            throw err;
        }
        for (const raw of Array.isArray(res?.items) ? res.items : []) {
            const mapped = mapSyncedEvent(raw, req.calendarTimeZone, includeTitles);
            if (mapped) events.push(mapped);
        }
        pageToken = typeof res?.nextPageToken === "string" && res.nextPageToken ? res.nextPageToken : undefined;
        if (!pageToken) {
            nextSyncToken = typeof res?.nextSyncToken === "string" && res.nextSyncToken ? res.nextSyncToken : null;
            break;
        }
    }
    return { events, nextSyncToken, gone: false };
}

// ── watch channels ───────────────────────────────────────────────────────────────────────────────────────────────

export async function watchGoogleEvents(
    api: GoogleApi,
    conn: CalendarConnectionRef,
    calendarId: string,
    opts: { channelId: string; token: string; address: string; ttlSeconds?: number },
    nowMs: number,
): Promise<WatchChannelInfo> {
    if (!/^https:\/\//i.test(opts.address)) throw new ProviderError("invalid", "Google only delivers push notifications to an HTTPS address", false);
    if (opts.channelId.length === 0 || opts.channelId.length > 64) throw new ProviderError("invalid", "A channel id is 1 to 64 characters", false);
    if (opts.token.length === 0 || opts.token.length > 256) throw new ProviderError("invalid", "A channel token is 1 to 256 characters", false);
    const ttl = Math.max(60, Math.floor(opts.ttlSeconds ?? DEFAULT_WATCH_TTL_SECONDS));
    const res = await api.apiCall(conn, {
        op: "events.watch",
        method: "POST",
        path: `/calendars/${encodeURIComponent(calendarId)}/events/watch`,
        body: { id: opts.channelId, type: "web_hook", address: opts.address, token: opts.token, params: { ttl: String(ttl) } },
    });
    const resourceId = typeof res?.resourceId === "string" ? res.resourceId : "";
    if (!resourceId) throw new ProviderError("transient", "Google Calendar events.watch returned no resource id", true);
    const exp = Number(res?.expiration);
    const expiresMs = Number.isFinite(exp) && exp > 0 ? exp : nowMs + ttl * 1000;
    return { channelId: typeof res?.id === "string" ? res.id : opts.channelId, resourceId, expiresAt: new Date(expiresMs).toISOString() };
}

export async function stopGoogleChannel(api: GoogleApi, conn: CalendarConnectionRef, channel: { channelId: string; resourceId: string }): Promise<void> {
    try {
        await api.apiCall(conn, { op: "channels.stop", method: "POST", path: "/channels/stop", body: { id: channel.channelId, resourceId: channel.resourceId } });
    } catch (err) {
        if (err instanceof ProviderError && err.code === "not_found") return; // already stopped or expired: the goal is reached
        throw err;
    }
}
