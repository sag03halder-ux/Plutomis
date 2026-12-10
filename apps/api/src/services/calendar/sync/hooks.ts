/**
 * The seam between the connection service (OAuth callback, calendar selection, disconnect) and the sync. The connection service
 * calls `getSyncHooks()`; until `installCalendarSync()` runs (server startup, or a test that wants the real thing) every hook is a no-op,
 * so the connection routes work unchanged without a database for sync tables. Hooks never throw into the caller.
 */
import { execute, query } from "@plutomis/db";
import { deleteConnectionChannels, stopCalendarChannels } from "./channels.js";
import { clearTitles, deleteMirror, deleteMirrorForConnection } from "./mirror.js";
import { requestCalendarSync, setCalendarSyncEnqueuer } from "./request.js";
import type { SyncEnqueuer } from "./request.js";
import { webhookAddress } from "./config.js";
import { deleteState, ensureState, listTargets, loadTarget, markConnectionReconnected, resetSyncToken, syncViewForConnection } from "./state.js";

export interface CalendarSyncView {
    status: "ok" | "syncing" | "pending" | "error" | "needs_reconnect" | "no_access" | "polling";
    lastSyncedAt: string | null;
    error: string | null;
    watching: boolean;
    showTitles: boolean;
}

export interface CalendarSyncHooks {
    /** false until installCalendarSync() ran: the sync fields of the connection routes then read "off". */
    available: boolean;
    /** Sync status per calendar id of one connection (selected calendars always have an entry), or null when the sync is not installed. */
    describe(c: { workspaceId: string; connectionId: string; selectedCalendarIds: string[] }): Promise<Map<string, CalendarSyncView> | null>;
    /** The owner opts event titles in or out for one calendar. */
    setShowTitles(c: { workspaceId: string; calendarId: string; showTitles: boolean }): Promise<void>;
    /** "Sync now": asks for a sync of every selected calendar of the connection. Returns how many. */
    syncNow(c: { workspaceId: string; connectionId: string }): Promise<number>;
    /** After the OAuth callback stored a connection and its calendar list. */
    onConnected(c: { workspaceId: string; connectionId: string }): Promise<void>;
    /** After a calendar was selected or unselected for availability. */
    onSelectionChanged(c: { workspaceId: string; calendarId: string; selected: boolean }): Promise<void>;
    /** The owner turned event titles on or off for a calendar. */
    onTitlesChanged(c: { workspaceId: string; calendarId: string; showTitles: boolean }): Promise<void>;
    /** Before the token is revoked at Google: channels must be stopped while the token still works. */
    beforeDisconnect(c: { workspaceId: string; connectionId: string }): Promise<void>;
    /** After the connection was revoked locally: nothing of its calendars may remain. */
    afterDisconnect(c: { workspaceId: string; connectionId: string }): Promise<void>;
}

const noop: CalendarSyncHooks = {
    available: false,
    describe: async () => null,
    setShowTitles: async () => {},
    syncNow: async () => 0,
    onConnected: async () => {},
    onSelectionChanged: async () => {},
    onTitlesChanged: async () => {},
    beforeDisconnect: async () => {},
    afterDisconnect: async () => {},
};

let current: CalendarSyncHooks = noop;
export const getSyncHooks = (): CalendarSyncHooks => current;
export function setSyncHooksForTests(h: CalendarSyncHooks | null): void {
    current = h ?? noop;
}

export const syncHooks: CalendarSyncHooks = {
    available: true,
    async describe({ workspaceId, connectionId, selectedCalendarIds }) {
        const rows = await syncViewForConnection(workspaceId, connectionId, new Set(selectedCalendarIds), webhookAddress() !== null);
        const titles = await query<any>(`SELECT id, show_titles FROM calendars WHERE workspace_id = ? AND connection_id = ?`, [workspaceId, connectionId]);
        const showTitles = new Map(titles.map((r) => [r.id as string, Number(r.show_titles) === 1]));
        const out = new Map<string, CalendarSyncView>();
        for (const [id, r] of rows) {
            out.set(id, { status: r.status as CalendarSyncView["status"], lastSyncedAt: r.lastSyncedAt, error: r.error, watching: r.watching, showTitles: showTitles.get(id) ?? false });
        }
        for (const [id, v] of showTitles) if (!out.has(id)) out.set(id, { status: "pending", lastSyncedAt: null, error: null, watching: false, showTitles: v });
        return out;
    },
    async setShowTitles({ workspaceId, calendarId, showTitles }) {
        await execute(`UPDATE calendars SET show_titles = ? WHERE workspace_id = ? AND id = ?`, [showTitles ? 1 : 0, workspaceId, calendarId]);
        await this.onTitlesChanged({ workspaceId, calendarId, showTitles });
    },
    async syncNow({ workspaceId, connectionId }) {
        let n = 0;
        for (const t of await listTargets(workspaceId, connectionId)) {
            if (!t.selected) continue;
            await ensureState(workspaceId, connectionId, t.calendarId);
            // a person asking overrides a backoff
            await execute(`UPDATE calendar_sync_state SET next_attempt_at = NULL WHERE workspace_id = ? AND calendar_id = ? AND status <> 'needs_reconnect'`, [workspaceId, t.calendarId]);
            if (await requestCalendarSync(workspaceId, t.calendarId)) n++;
        }
        return n;
    },
    async onConnected({ workspaceId, connectionId }) {
        await markConnectionReconnected(workspaceId, connectionId);
        for (const t of await listTargets(workspaceId, connectionId)) {
            if (!t.selected) continue;
            await ensureState(workspaceId, connectionId, t.calendarId);
            await requestCalendarSync(workspaceId, t.calendarId);
        }
    },
    async onSelectionChanged({ workspaceId, calendarId, selected }) {
        const t = await loadTarget(workspaceId, calendarId);
        if (!t) return;
        if (selected) {
            await ensureState(workspaceId, t.connectionId, calendarId);
            await requestCalendarSync(workspaceId, calendarId);
            return;
        }
        await stopCalendarChannels(t);
        // rows whose stop failed stay (status stopping) for the cron to retry; the rest go
        await deleteStoppedChannels(workspaceId, calendarId);
        await deleteMirror(workspaceId, calendarId);
        await deleteState(workspaceId, calendarId);
    },
    async onTitlesChanged({ workspaceId, calendarId, showTitles }) {
        if (!showTitles) {
            await clearTitles(workspaceId, calendarId);
            return;
        }
        // titles are not even requested from Google while the switch is off: a full sync fetches them
        await resetSyncToken(workspaceId, calendarId);
        await requestCalendarSync(workspaceId, calendarId);
    },
    async beforeDisconnect({ workspaceId, connectionId }) {
        for (const t of await listTargets(workspaceId, connectionId)) await stopCalendarChannels(t);
    },
    async afterDisconnect({ workspaceId, connectionId }) {
        await deleteConnectionChannels(workspaceId, connectionId);
        await deleteMirrorForConnection(workspaceId, connectionId);
        await execute(`DELETE FROM calendar_sync_state WHERE workspace_id = ? AND connection_id = ?`, [workspaceId, connectionId]);
    },
};

async function deleteStoppedChannels(workspaceId: string, calendarId: string) {
    await execute(`DELETE FROM calendar_watch_channels WHERE workspace_id = ? AND calendar_id = ? AND status IN ('stopped','failed','expired','pending')`, [workspaceId, calendarId]);
}

/** Server startup: switch the real sync on (hooks and, when a queue exists, the debounced job). */
export function installCalendarSync(enqueue?: SyncEnqueuer | null): void {
    current = wrapHooks(syncHooks);
    setCalendarSyncEnqueuer(enqueue ?? null);
}

/** Hooks never throw into the connection service: a sync problem must not break connecting, selecting or disconnecting. */
function wrapHooks(h: CalendarSyncHooks): CalendarSyncHooks {
    const safe = <A>(fn: (a: A) => Promise<void>) => async (a: A) => {
        try {
            await fn(a);
        } catch {
            /* the cron repairs what a hook could not do */
        }
    };
    return {
        available: true,
        describe: async (c) => {
            try {
                return await h.describe(c);
            } catch {
                return null;
            }
        },
        setShowTitles: (c) => h.setShowTitles(c),
        syncNow: async (c) => {
            try {
                return await h.syncNow(c);
            } catch {
                return 0;
            }
        },
        onConnected: safe(h.onConnected),
        onSelectionChanged: safe(h.onSelectionChanged),
        onTitlesChanged: safe(h.onTitlesChanged),
        beforeDisconnect: safe(h.beforeDisconnect),
        afterDisconnect: safe(h.afterDisconnect),
    };
}
