/**
 * A connection that stopped working: Google refused our credentials (revoked access, expired grant, admin policy) or answered 401
 * after a refresh. Effects, all idempotent:
 *   - the connection is marked revoked (`auth_revoked`, tokens wiped), which the booking core already treats as "availability
 *     unknown, no slots" (research 3.14);
 *   - every sync state of the connection becomes `needs_reconnect`, its channels are forgotten (nothing can be stopped without a
 *     token; they expire by themselves and are ignored meanwhile);
 *   - the owner gets ONE notification per day (type calendar_needs_reauth) pointing at the Calendar settings;
 *   - upcoming meetings of the owner that live in Google get an activity event (`meeting_needs_attention`, reason
 *     calendar_connection_broken) so the timeline says why they may be out of date. Their status is NOT changed and nothing is cancelled.
 * The activity vocabulary is closed and has no calendar action; the meeting action is the nearest honest one.
 */
import { query } from "@plutomis/db";
import { notify } from "../../notify.service.js";
import { activity } from "../../booking/bookings.service.js";
import type { BookingRow } from "../../booking/bookings.service.js";
import { toDb } from "../../booking/common.js";
import { getCalendarStore } from "../token-store.js";
import { forgetConnectionChannels } from "./channels.js";
import { claimReauthNotice, markConnectionNeedsReconnect } from "./state.js";

export interface BrokenConnection {
    workspaceId: string;
    connectionId: string;
    userId: string;
    accountEmail: string;
}

export async function handleConnectionBroken(c: BrokenConnection, log?: { warn?: (...a: any[]) => void }, now = Date.now()): Promise<{ notified: boolean }> {
    const store = getCalendarStore();
    const conn = await store.getConnection(c.workspaceId, c.connectionId);
    if (conn && conn.status === "active") await store.markRevoked(c.workspaceId, c.connectionId, "auth_revoked");
    await markConnectionNeedsReconnect(c.workspaceId, c.connectionId);
    await forgetConnectionChannels(c.workspaceId, c.connectionId);
    log?.warn?.({ connectionId: c.connectionId }, "[CALENDAR] connection needs reconnect; sync paused");

    if (!(await claimReauthNotice(c.workspaceId, c.connectionId))) return { notified: false };
    await notify(null, {
        workspace_id: c.workspaceId,
        user_id: c.userId,
        type: "calendar_needs_reauth",
        title: "Reconnect your Google Calendar",
        body: `Plutomis lost access to ${c.accountEmail}. Reconnect it in Settings so meetings keep syncing and new bookings can be offered.`,
        action_url: "/settings?tab=calendar",
    });
    try {
        const day = new Date(now).toISOString().slice(0, 10);
        const upcoming = await query<BookingRow>(
            `SELECT * FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND external_event_id IS NOT NULL AND status IN ('confirmed','needs_attention') AND ends_at > ? ORDER BY starts_at LIMIT 20`,
            [c.workspaceId, c.userId, toDb(now)],
        );
        for (const b of upcoming) await activity(c.workspaceId, b, "needs_attention", { type: "system" }, `conn_broken:${day}`, { reason: "calendar_connection_broken" });
    } catch {
        /* the notification above is the important part */
    }
    return { notified: true };
}
