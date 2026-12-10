/**
 * Asking for a sync. The request is recorded in the database (calendar_sync_state.sync_requested_at), which is durable, and
 * handed to a queue for a quick, debounced run. If the queue is missing or fails, the every-minute cron finds the marker, so a
 * request is never lost. The queue is attached once at startup (setCalendarSyncEnqueuer); tests leave it unset.
 */
import { DEBOUNCE_MS } from "./config.js";
import { markSyncRequested } from "./state.js";

export const CALENDAR_SYNC_JOB = "calendar:sync";

export interface SyncJobData {
    workspaceId: string;
    calendarId: string;
}

export type SyncEnqueuer = (data: SyncJobData, opts: { jobId: string; delayMs: number }) => Promise<unknown>;

let enqueuer: SyncEnqueuer | null = null;
export function setCalendarSyncEnqueuer(fn: SyncEnqueuer | null): void {
    enqueuer = fn;
}

/** BullMQ job ids may not contain ":"; one id per calendar makes repeated requests inside the debounce window a single job. */
export const syncJobId = (calendarId: string) => `calendar-sync-${calendarId}`;

export async function requestCalendarSync(workspaceId: string, calendarId: string): Promise<boolean> {
    const known = await markSyncRequested(workspaceId, calendarId);
    if (!known) return false;
    if (enqueuer) {
        try {
            await Promise.race([enqueuer({ workspaceId, calendarId }, { jobId: syncJobId(calendarId), delayMs: DEBOUNCE_MS }), new Promise((r) => setTimeout(r, 1500))]);
        } catch {
            /* the marker is already set: the cron will run it */
        }
    }
    return true;
}
