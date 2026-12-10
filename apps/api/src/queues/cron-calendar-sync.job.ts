import { runCalendarSyncCron, runMirrorPurge, runTokenHealth, runWatchRenewal } from "../services/calendar/sync/health.js";
import { runCalendarSync } from "../services/calendar/sync/sync.service.js";
import { CALENDAR_SYNC_JOB } from "../services/calendar/sync/request.js";

export const CRON_CALENDAR_SYNC_JOB = "cron:calendar-sync";
export const CRON_CALENDAR_WATCH_RENEW_JOB = "cron:calendar-watch-renew";
export const CRON_CALENDAR_TOKEN_HEALTH_JOB = "cron:calendar-token-health";
export const CRON_CALENDAR_MIRROR_PURGE_JOB = "cron:calendar-mirror-purge";
export { CALENDAR_SYNC_JOB };

/** Every minute: retry failed syncs, run requested syncs the queue missed, poll calendars not synced for 15 minutes. */
export async function runCronCalendarSyncJob(_db: unknown, log: any) {
    return runCalendarSyncCron({ log });
}
/** Every 30 minutes: renew channels that expire within 48 hours, retry failed stops, create missing channels. */
export async function runCronCalendarWatchRenewJob(_db: unknown, log: any) {
    return runWatchRenewal({ log });
}
/** Hourly: the connections of this hour (each connection once a day) refresh their token so revocation is noticed early. */
export async function runCronCalendarTokenHealthJob(_db: unknown, log: any) {
    return runTokenHealth({ log });
}
export async function runCronCalendarMirrorPurgeJob(_db: unknown, log: any) {
    return runMirrorPurge({ log });
}
/** The debounced queue job a push notification (or "sync now") enqueues. */
export async function runCalendarSyncJob(data: { workspaceId?: string; calendarId?: string }, log: any) {
    if (!data?.workspaceId || !data?.calendarId) return { status: "skipped", reason: "bad_job" };
    return runCalendarSync(data.workspaceId, data.calendarId, { log });
}
