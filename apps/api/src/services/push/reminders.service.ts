/**
 * cron:mobile-push-reminders (every minute): "your meeting starts in 15 minutes".
 *
 * No existing mechanism fits: the task reminder is hourly and about tasks, and the bot's meeting reminders are drafts for the lead. So this sweep looks at confirmed
 * bookings that start within the next 15 minutes, for hosts who have a registered device, and claims one row per booking and start time in
 * mobile_push_reminders (INSERT IGNORE on the primary key) before it enqueues the push: running it twice, or two API processes, send one reminder, and a
 * booking that was moved gets a new reminder for its new time. It does nothing at all unless MOBILE_PUSH_ENABLED=true. The old reminder rows and
 * long revoked tokens are cleaned up here too.
 */
import { execute, query } from "@plutomis/db";
import { calendarPath, isMobilePushEnabled } from "../../lib/mobile-push.js";
import { usersWithDevices } from "./devices.service.js";
import { pushEvent } from "./push.service.js";
import { liveMeetingStarting } from "../live/events.js";

export const MEETING_REMINDER_MINUTES = 15;
const BATCH = 200;

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };

/** DATETIME(3) text in UTC, the way the booking tables store it. */
const toDb = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

export async function runMeetingStartingReminders(log?: Log, now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
    const result = { due: 0, enqueued: 0, skipped: 0, cleaned: 0 };
    if (!isMobilePushEnabled(env)) return { ...result, disabled: true };
    try {
        const rows = (await query(
            `SELECT id, workspace_id, host_user_id, attendee_name, starts_at FROM bookings
              WHERE status = 'confirmed' AND starts_at > ? AND starts_at <= ? ORDER BY starts_at LIMIT ${BATCH}`,
            [toDb(now), toDb(now + MEETING_REMINDER_MINUTES * 60_000)],
        )) as any[];
        result.due = rows.length;
        if (rows.length > 0) {
            const hosts = await usersWithDevices(rows.map((r) => String(r.host_user_id)));
            for (const r of rows) {
                if (!hosts.has(String(r.host_user_id))) {
                    result.skipped++;
                    continue;
                }
                const startsMs = r.starts_at instanceof Date ? r.starts_at.getTime() : Date.parse(`${String(r.starts_at).replace(" ", "T")}Z`);
                const claim = (await execute(
                    `INSERT IGNORE INTO mobile_push_reminders (booking_id, kind, starts_at, user_id, sent_at) VALUES (?, 'starting', ?, ?, NOW(3))`,
                    [r.id, toDb(startsMs), r.host_user_id],
                )) as any;
                if (Number(claim?.affectedRows ?? 0) !== 1) {
                    result.skipped++;
                    continue;
                }
                const minutes = Math.max(1, Math.round((startsMs - now) / 60_000));
                const queued = pushEvent(
                    {
                        userId: String(r.host_user_id), workspaceId: String(r.workspace_id), category: "meeting_starting",
                        title: `Starting in ${minutes} min`, body: `Call with ${r.attendee_name || "your contact"}`, path: calendarPath(String(r.id)), groupKey: `meeting:${r.id}`,
                    },
                    log,
                    env,
                );
                if (queued) result.enqueued++;
                void liveMeetingStarting(r, log, now, env); // Live Activity countdown (no-op unless LIVE_ACTIVITIES_ENABLED)
            }
        }
        const old = (await execute(`DELETE FROM mobile_push_reminders WHERE sent_at < NOW(3) - INTERVAL 2 DAY LIMIT 1000`)) as any;
        const dead = (await execute(`DELETE FROM device_push_tokens WHERE revoked_at IS NOT NULL AND revoked_at < NOW(3) - INTERVAL 30 DAY LIMIT 1000`)) as any;
        result.cleaned = Number(old?.affectedRows ?? 0) + Number(dead?.affectedRows ?? 0);
    } catch (err: any) {
        log?.error?.({ err: err?.message }, "[MOBILE_PUSH] meeting reminder sweep failed");
    }
    log?.info?.(result, "mobile-push-reminders done");
    return result;
}
