import { execute } from "@plutomis/db";

export const CRON_CLEANUP_OPS_DATA_JOB = "cron:cleanup-ops-data";

const BATCH = 5000;
const MAX_BATCHES = 20;
const DAY = 24 * 60 * 60 * 1000;

/** Deletes in batches so one cleanup never holds a long lock; returns how many rows went. */
async function purge(sql: string, cutoff: Date): Promise<number> {
    let total = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
        const res: any = await execute(`${sql} LIMIT ${BATCH}`, [cutoff]);
        const n = Number(res?.affectedRows ?? 0);
        total += n;
        if (n < BATCH) break;
    }
    return total;
}

/**
 * Keeps the operators' tables from growing for ever: job runs for 14 days, Unipile failure counts for 60 days, and error groups that were
 * resolved or ignored for 90 days (open ones stay until someone decides). Never touches the audit trail: that is the record of who did what.
 */
export async function runCronCleanupOpsDataJob(log?: any, now: Date = new Date()) {
    const result = {
        success: true,
        job_runs: await purge("DELETE FROM job_runs WHERE finished_at < ?", new Date(now.getTime() - 14 * DAY)),
        unipile_events: await purge("DELETE FROM unipile_events WHERE last_seen < ?", new Date(now.getTime() - 60 * DAY)),
        error_events: await purge("DELETE FROM error_events WHERE state IN ('resolved', 'ignored') AND last_seen < ?", new Date(now.getTime() - 90 * DAY)),
    };
    log?.info?.(result, "[OPS] cleanup finished");
    return result;
}
