import { runCareerAlerts } from "../services/career/alerts.js";

export const CRON_CAREER_ALERTS_JOB = "cron:career-alerts";

/** Daily new-job alerts of the Career suite (migration 130). Does nothing unless CAREERS_SUITE is on and a person turned an alert on. */
export async function runCronCareerAlertsJob(_db: unknown, log: any) {
    return runCareerAlerts(log);
}
