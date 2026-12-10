/** The hand-off to the queue: services never import BullMQ, server.ts installs the function that adds a job. */
export const MEETING_NOTES_QUEUE = "meeting-notes";
export const MEETING_NOTES_PROCESS_JOB = "meeting-notes:process";
export const MEETING_NOTES_SUMMARIZE_JOB = "meeting-notes:summarize";
export const MEETING_NOTES_ACTIONS_JOB = "meeting-notes:actions";
export const CRON_MEETING_NOTES_SWEEPER_JOB = "cron:meeting-notes-sweeper";
export const CRON_MEETING_NOTES_RETENTION_JOB = "cron:meeting-notes-retention";

export type MeetingNotesJobData = { recording_id: string; workspace_id: string };
type Enqueue = (name: string, data: MeetingNotesJobData) => Promise<unknown> | unknown;

let enqueueFn: Enqueue | null = null;
/** Installed once at server start; tests install a recorder. */
export function installMeetingNotesQueue(fn: Enqueue | null) {
    enqueueFn = fn;
}
export async function enqueueMeetingNotes(name: string, data: MeetingNotesJobData): Promise<boolean> {
    if (!enqueueFn) return false;
    await enqueueFn(name, data);
    return true;
}
