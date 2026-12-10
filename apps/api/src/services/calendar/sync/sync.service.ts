/**
 * runCalendarSync: one synchronisation of one calendar with Google.
 *
 *   1. take the lease (one worker per calendar), clear the "requested" marker;
 *   2. list changes: incremental with the stored sync token, or a full sync (no token yet, a weekly refresh, or after 410 Gone);
 *   3. write the mirror (one transaction), then apply the events to the owner's bookings (booking-link.ts);
 *   4. only then store the new sync token. A failure anywhere leaves the token alone, so the same changes are delivered again
 *      and every step is idempotent;
 *   5. if a notification arrived meanwhile (the marker is set again), go round once more (at most 3 rounds).
 *
 * Failures never lose data and never cancel a meeting: auth_revoked pauses the connection (broken.ts), a 403 on events marks the
 * calendar `no_access` (the narrow events scope only reads calendars the user owns; free/busy still covers the others), other
 * errors back off exponentially (1 minute doubling to 30). The cron retries them.
 */
import { randomUUID } from "node:crypto";
import { getCalendarProvider, isSyncProvider, ProviderError } from "../provider.js";
import type { CalendarSyncProvider, SyncPage } from "../provider.js";
import { publish } from "../../realtime.service.js";
import { applyEventsToBookings } from "./booking-link.js";
import type { LinkStats } from "./booking-link.js";
import { handleConnectionBroken } from "./broken.js";
import { ensureChannel } from "./channels.js";
import { backoffSeconds, FULL_RESYNC_AFTER_DAYS, MIRROR_DAYS_AHEAD, MIRROR_DAYS_BACK } from "./config.js";
import { applyToMirror } from "./mirror.js";
import type { MirrorStats } from "./mirror.js";
import { claimSync, completeSync, ensureState, failSync, getState, loadTarget, resetSyncToken } from "./state.js";

const DAY = 24 * 3600_000;
const MAX_ROUNDS = 3;

export type SyncOutcome =
    | { status: "ok"; rounds: number; full: boolean; events: number; mirror: MirrorStats; bookings: LinkStats }
    | { status: "skipped"; reason: "no_calendar" | "not_selected" | "connection_inactive" | "no_sync_provider" | "locked" }
    | { status: "error" | "needs_reconnect" | "no_access"; error: string; retryInSeconds: number | null };

export interface SyncDeps {
    now?: () => number;
    provider?: CalendarSyncProvider;
    random?: () => number;
    log?: { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };
    /** Tests: force a full sync. */
    forceFull?: boolean;
}

export const errorCode = (err: unknown): { status: "error" | "needs_reconnect" | "no_access"; code: string; retry: "backoff" | "daily" | "never" } => {
    if (err instanceof ProviderError) {
        if (err.code === "auth_revoked") return { status: "needs_reconnect", code: "auth_revoked", retry: "never" };
        if (err.code === "invalid" && err.status === 403) return { status: "no_access", code: "no_event_access", retry: "daily" };
        if (err.code === "invalid") return { status: "error", code: "provider_rejected", retry: "backoff" };
        if (err.code === "not_found") return { status: "error", code: "calendar_not_found", retry: "backoff" };
        if (err.code === "rate_limited") return { status: "error", code: "rate_limited", retry: "backoff" };
        return { status: "error", code: "provider_unavailable", retry: "backoff" };
    }
    return { status: "error", code: "internal_error", retry: "backoff" };
};

export async function runCalendarSync(workspaceId: string, calendarId: string, deps: SyncDeps = {}): Promise<SyncOutcome> {
    const target = await loadTarget(workspaceId, calendarId);
    if (!target) return { status: "skipped", reason: "no_calendar" };
    if (!target.selected) return { status: "skipped", reason: "not_selected" };
    if (target.connectionStatus !== "active") return { status: "skipped", reason: "connection_inactive" };
    let provider: CalendarSyncProvider;
    try {
        const p = deps.provider ?? getCalendarProvider(target.conn.provider);
        if (!isSyncProvider(p)) return { status: "skipped", reason: "no_sync_provider" };
        provider = p;
    } catch {
        return { status: "skipped", reason: "no_sync_provider" };
    }
    const nowFn = deps.now ?? Date.now;
    await ensureState(workspaceId, target.connectionId, calendarId);
    const owner = randomUUID();
    if (!(await claimSync(workspaceId, calendarId, owner))) return { status: "skipped", reason: "locked" };

    try {
        let rounds = 0;
        let last: Extract<SyncOutcome, { status: "ok" }> | null = null;
        for (;;) {
            rounds++;
            last = { ...(await syncRound(target, provider, owner, nowFn(), deps)), rounds };
            if (rounds >= MAX_ROUNDS) break;
            const st = await getState(workspaceId, calendarId);
            // a notification arrived while we worked: go once more. claimSync clears the marker again.
            if (!st || st.syncRequestedAt === null || !(await claimSync(workspaceId, calendarId, owner))) break;
        }
        void publish(workspaceId, { type: "calendar.changed", audience: [target.hostUserId], calendar_id: calendarId }).catch(() => {});
        // Push notifications are an accelerator, never a requirement: a failure here is retried by the renewal cron.
        try {
            await ensureChannel(target, nowFn());
        } catch (err) {
            if (err instanceof ProviderError && err.code === "auth_revoked") {
                await handleConnectionBroken({ workspaceId, connectionId: target.connectionId, userId: target.hostUserId, accountEmail: target.conn.accountEmail }, deps.log);
            }
        }
        return last;
    } catch (err) {
        const info = errorCode(err);
        const failures = ((await getState(workspaceId, calendarId))?.consecutiveFailures ?? 0) + 1;
        const retryInSeconds = info.retry === "never" ? null : info.retry === "daily" ? 24 * 3600 : backoffSeconds(failures, deps.random);
        deps.log?.warn?.({ calendarId, code: info.code }, "[CALENDAR] sync failed");
        await failSync(workspaceId, calendarId, owner, { status: info.status, error: info.code, retryInSeconds });
        if (info.status === "needs_reconnect") {
            await handleConnectionBroken({ workspaceId, connectionId: target.connectionId, userId: target.hostUserId, accountEmail: target.conn.accountEmail }, deps.log);
        }
        return { status: info.status, error: info.code, retryInSeconds };
    }
}

async function syncRound(target: NonNullable<Awaited<ReturnType<typeof loadTarget>>>, provider: CalendarSyncProvider, owner: string, now: number, deps: SyncDeps) {
    const ws = target.workspaceId;
    const state = await getState(ws, target.calendarId);
    const stale = state?.lastFullSyncAt == null || now - state.lastFullSyncAt > FULL_RESYNC_AFTER_DAYS * DAY;
    let full = deps.forceFull === true || !state?.syncToken || stale;
    const request = () => ({
        calendarId: target.externalCalendarId,
        calendarTimeZone: target.timeZone,
        includeTitles: target.showTitles && (target.accessRole === "owner" || target.accessRole === "writer"),
        timeMin: new Date(now - MIRROR_DAYS_BACK * DAY).toISOString(),
        timeMax: new Date(now + MIRROR_DAYS_AHEAD * DAY).toISOString(),
    });

    let page: SyncPage = await provider.syncEvents(target.conn, { ...request(), syncToken: full ? null : (state?.syncToken ?? null) });
    if (page.gone) {
        // 410: the token is no longer valid (or the calendar's access rules changed). Forget it and read everything again.
        await resetSyncToken(ws, target.calendarId);
        full = true;
        page = await provider.syncEvents(target.conn, { ...request(), syncToken: null });
        if (page.gone) throw new ProviderError("transient", "Google answered 410 to a full sync", true, 410);
    }
    if (!page.nextSyncToken) throw new ProviderError("transient", "Google sent no sync token", true);

    const mirror = await applyToMirror(target, page.events, { full, now });
    const bookings = await applyEventsToBookings(target, provider, page.events, { full, now });
    await completeSync(ws, target.calendarId, owner, page.nextSyncToken, full);
    return { status: "ok" as const, full, events: page.events.length, mirror, bookings };
}
