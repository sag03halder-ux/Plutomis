import { runMeetingStartingReminders } from "../services/push/reminders.service.js";
import { runLiveSweep } from "../services/live/events.js";

export const CRON_MOBILE_PUSH_REMINDERS_JOB = "cron:mobile-push-reminders";

/**
 * Every minute: "your meeting starts in 15 minutes" pushes (one per booking and start time), then the Live Activity sweep (purge old tokens, end campaign
 * activities after the working day). Does nothing unless MOBILE_PUSH_ENABLED=true (the sweep also needs LIVE_ACTIVITIES_ENABLED=true).
 */
export async function runCronMobilePushRemindersJob(log: any) {
    log.info("Running cron:mobile-push-reminders");
    const result = await runMeetingStartingReminders(log);
    await runLiveSweep(log).catch(() => undefined);
    return result;
}
