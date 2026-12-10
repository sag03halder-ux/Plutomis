/**
 * The crons of the Google sync (cron-definitions.ts):
 *
 *   cron:calendar-sync          every minute  retries failed syncs when their backoff is over, runs requested syncs the queue missed,
 *                                             and polls every calendar that has not synced for 15 minutes (the net under lost notifications).
 *   cron:calendar-watch-renew   every 30 min  creates a replacement channel for every channel that expires within 48 hours (then stops the old
 *                                             one), records channels that ran out, re-syncs their calendars, retries stops that failed, and
 *                                             creates channels for calendars that have none.
 *   cron:calendar-token-health  hourly        refreshes each active connection once a day (spread over the day by connection id) so a revoked
 *                                             grant or the six-month idle rule is noticed early; a broken one is marked and the owner is told.
 *   cron:calendar-mirror-purge  daily         removes old tombstones and events outside the window.
 * Every function is idempotent, tolerates one failing row, and skips connections that are not active.
 */
import { execute, query } from "@plutomis/db";
import { getCalendarProvider, isSyncProvider, ProviderError } from "../provider.js";
import { handleConnectionBroken } from "./broken.js";
import { ensureChannel, expireOverdueChannels, listChannelsDueForRenewal, listStoppingChannels, stopChannelRow } from "./channels.js";
import { FALLBACK_POLL_MS, REQUEST_GRACE_MS, syncEnabled, webhookAddress } from "./config.js";
import { purgeMirror } from "./mirror.js";
import { requestCalendarSync } from "./request.js";
import { loadTarget } from "./state.js";
import { runCalendarSync } from "./sync.service.js";
import type { SyncDeps } from "./sync.service.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
    let i = 0;
    await Promise.all(
        Array.from({ length: Math.min(size, items.length) }, async () => {
            while (i < items.length) {
                const item = items[i++];
                try {
                    await fn(item);
                } catch {
                    /* one row must not stop the rest */
                }
            }
        }),
    );
}

/** Selected calendars of active Google connections that have no sync state yet (connected before the sync existed). */
export async function ensureSyncStates(): Promise<number> {
    const res = await execute(
        `INSERT IGNORE INTO calendar_sync_state (id, workspace_id, connection_id, calendar_id)
         SELECT UUID(), c.workspace_id, c.connection_id, c.id FROM calendars c
           JOIN calendar_connections k ON k.workspace_id = c.workspace_id AND k.id = c.connection_id
          WHERE c.selected_for_availability = 1 AND k.status = 'active' AND k.provider = 'google'`,
    );
    return res.affectedRows ?? 0;
}

export async function runCalendarSyncCron(opts: { log?: Log; limit?: number; concurrency?: number; deps?: SyncDeps } = {}) {
    const result = { due: 0, ok: 0, failed: 0, skipped: 0 };
    if (!syncEnabled()) return result;
    await ensureSyncStates();
    const due = await query<any>(
        `SELECT s.workspace_id, s.calendar_id FROM calendar_sync_state s
           JOIN calendars c ON c.workspace_id = s.workspace_id AND c.id = s.calendar_id
           JOIN calendar_connections k ON k.workspace_id = c.workspace_id AND k.id = c.connection_id
          WHERE k.status = 'active' AND k.provider = 'google' AND c.selected_for_availability = 1 AND s.status <> 'needs_reconnect'
            AND (s.locked_until IS NULL OR s.locked_until < NOW(3))
            AND (s.next_attempt_at IS NULL OR s.next_attempt_at <= NOW(3))
            AND ( s.status IN ('pending','error','no_access')
                  OR (s.sync_requested_at IS NOT NULL AND s.sync_requested_at < DATE_SUB(NOW(3), INTERVAL ? SECOND))
                  OR s.last_synced_at IS NULL OR s.last_synced_at < DATE_SUB(NOW(3), INTERVAL ? SECOND) )
          ORDER BY RAND() LIMIT ${Math.min(opts.limit ?? 50, 200)}`,
        [Math.floor(REQUEST_GRACE_MS / 1000), Math.floor(FALLBACK_POLL_MS / 1000)],
    );
    result.due = due.length;
    await pool(due, opts.concurrency ?? 4, async (r) => {
        const out = await runCalendarSync(r.workspace_id, r.calendar_id, { log: opts.log, ...opts.deps });
        if (out.status === "ok") result.ok++;
        else if (out.status === "skipped") result.skipped++;
        else result.failed++;
    });
    opts.log?.info?.(result, "calendar-sync cron done");
    return result;
}

export async function runWatchRenewal(opts: { log?: Log; now?: number } = {}) {
    const now = opts.now ?? Date.now();
    const result = { expired: 0, renewed: 0, created: 0, stopped: 0, failed: 0 };
    if (!syncEnabled()) return result;

    // channels that ran out: notifications may have been missed in the gap, so the calendar is synced
    const overdue = await query<any>(`SELECT DISTINCT workspace_id, calendar_id FROM calendar_watch_channels WHERE status IN ('active','pending') AND expires_at IS NOT NULL AND expires_at < NOW(3)`);
    result.expired = await expireOverdueChannels();
    for (const r of overdue) await requestCalendarSync(r.workspace_id, r.calendar_id).catch(() => {});

    const tally = (what: string) => {
        if (what === "renewed") result.renewed++;
        else if (what === "created") result.created++;
        else if (what === "failed") result.failed++;
    };
    const handle = async (workspaceId: string, calendarId: string) => {
        const target = await loadTarget(workspaceId, calendarId);
        if (!target || !target.selected || target.connectionStatus !== "active") return;
        try {
            tally(await ensureChannel(target, now));
        } catch (err) {
            if (err instanceof ProviderError && err.code === "auth_revoked") {
                await handleConnectionBroken({ workspaceId, connectionId: target.connectionId, userId: target.hostUserId, accountEmail: target.conn.accountEmail }, opts.log);
            } else result.failed++;
        }
    };

    for (const ch of await listChannelsDueForRenewal(now)) await handle(ch.workspaceId, ch.calendarId);

    // channels that failed to stop earlier
    for (const ch of await listStoppingChannels()) {
        const target = await loadTarget(ch.workspaceId, ch.calendarId);
        if (target && (await stopChannelRow(target, ch)) === "stopped") result.stopped++;
        else if (!target) {
            await execute(`UPDATE calendar_watch_channels SET status = 'stopped', stopped_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [ch.workspaceId, ch.id]);
            result.stopped++;
        }
    }

    // calendars that should have a channel and have none (a failed first attempt, a calendar selected before push was configured)
    if (webhookAddress()) {
        const bare = await query<any>(
            `SELECT s.workspace_id, s.calendar_id FROM calendar_sync_state s
               JOIN calendars c ON c.workspace_id = s.workspace_id AND c.id = s.calendar_id
               JOIN calendar_connections k ON k.workspace_id = c.workspace_id AND k.id = c.connection_id
              WHERE k.status = 'active' AND c.selected_for_availability = 1 AND s.status = 'ok'
                AND NOT EXISTS (SELECT 1 FROM calendar_watch_channels w WHERE w.workspace_id = s.workspace_id AND w.calendar_id = s.calendar_id AND w.status IN ('active','pending') AND (w.expires_at IS NULL OR w.expires_at > NOW(3)))
              LIMIT 100`,
        );
        for (const r of bare) await handle(r.workspace_id, r.calendar_id);
    }
    opts.log?.info?.(result, "calendar-watch-renew cron done");
    return result;
}

/** Refreshes one connection's token. A revoked grant breaks the connection (and tells the owner); other errors are only logged. */
export async function checkConnectionHealth(c: { workspaceId: string; id: string; userId: string; provider: string; accountEmail: string }, log?: Log): Promise<"ok" | "broken" | "error"> {
    try {
        const provider = getCalendarProvider(c.provider as any);
        if (!isSyncProvider(provider)) return "error";
        await provider.checkAuth({ id: c.id, workspaceId: c.workspaceId, userId: c.userId, provider: c.provider as any, accountEmail: c.accountEmail });
        return "ok";
    } catch (err) {
        if (err instanceof ProviderError && err.code === "auth_revoked") {
            await handleConnectionBroken({ workspaceId: c.workspaceId, connectionId: c.id, userId: c.userId, accountEmail: c.accountEmail }, log);
            return "broken";
        }
        log?.warn?.({ connectionId: c.id }, "[CALENDAR] token health check could not complete");
        return "error";
    }
}

/** Hourly: the connections whose id hashes to this UTC hour (every connection once a day), or all of them with `all`. */
export async function runTokenHealth(opts: { log?: Log; now?: number; all?: boolean } = {}) {
    const result = { checked: 0, ok: 0, broken: 0, error: 0 };
    if (!syncEnabled()) return result;
    const hour = new Date(opts.now ?? Date.now()).getUTCHours();
    const rows = await query<any>(
        `SELECT id, workspace_id, user_id, provider, account_email FROM calendar_connections
          WHERE status = 'active' AND provider = 'google' ${opts.all ? "" : "AND MOD(CRC32(id), 24) = ?"} LIMIT 2000`,
        opts.all ? [] : [hour],
    );
    await pool(rows, 4, async (r) => {
        const out = await checkConnectionHealth({ workspaceId: r.workspace_id, id: r.id, userId: r.user_id, provider: r.provider, accountEmail: r.account_email }, opts.log);
        result.checked++;
        result[out]++;
    });
    opts.log?.info?.(result, "calendar-token-health cron done");
    return result;
}

export async function runMirrorPurge(opts: { log?: Log; now?: number } = {}) {
    const removed = await purgeMirror(opts.now);
    opts.log?.info?.({ removed }, "calendar-mirror-purge cron done");
    return { removed };
}
