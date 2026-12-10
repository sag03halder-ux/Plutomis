import { runJobTitleHarvest } from "../services/job-board-harvest.service.js";

export const CRON_JOB_TITLES_JOB = "cron:job-titles";

/** Reading public job boards is off until this is "true", so deploying the code changes nothing by itself. */
export const jobTitlesHarvestEnabled = () => process.env.JOB_TITLES_HARVEST_ENABLED === "true";

/** Weekly: reads a limited number of public company job boards, one request every 1.2 seconds, and promotes titles that many companies post. */
export async function runCronJobTitlesJob(_db: unknown, log: any, options?: { dryRun?: boolean }) {
    const enabled = jobTitlesHarvestEnabled();
    if (!enabled || options?.dryRun) return { success: true, enabled, dry_run: options?.dryRun ?? false };
    const stats = await runJobTitleHarvest({ log });
    return { success: true, enabled, dry_run: false, ...stats };
}
