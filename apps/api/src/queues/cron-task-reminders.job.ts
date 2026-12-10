import { runTaskDueReminders } from "../services/tasks.service.js";
export const CRON_TASK_REMINDERS_JOB = "cron:task-reminders";
/** Hourly: tell each assignee once about a task that came due in the last hour. Idempotent through tasks.reminded_at. */
export async function runCronTaskRemindersJob(_db, log) {
    log.info("Running cron:task-reminders");
    return runTaskDueReminders(log);
}
