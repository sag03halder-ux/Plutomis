import { CRON_JOB_DEFINITIONS } from "./cron-definitions.js";
/**
 * Registers all legacy Appwrite cron schedules as BullMQ repeatable jobs.
 *
 * On every boot we FIRST remove any pre-existing repeat entries that share
 * the same `name`, then add fresh ones. Without the removal step, every
 * api-server restart adds another entry (BullMQ keys each repeat by `jobId`,
 * and we use a unique `bootId` in the jobId), so crons end up firing
 * multiple times per tick — e.g., 4x for send-connections after 4 restarts,
 * 1 connection × 2 accounts = 8 sends per every-5-minutes tick.
 */
let _bootId = null;
function bootId() {
    if (_bootId === null)
        _bootId = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    return _bootId;
}
export async function registerCronRepeatableJobs(fastify) {
    const { cron } = fastify.queues;

    // 1. Wipe every pre-existing repeat entry whose `name` matches one of
    //    our cron definitions. This prevents duplicate firings per tick.
    const existing = await cron.getRepeatableJobs();
    let removed = 0;
    for (const job of existing) {
        if (CRON_JOB_DEFINITIONS.some((def) => def.jobName === job.name)) {
            await cron.removeRepeatableByKey(job.key);
            removed++;
        }
    }
    if (removed > 0) {
        fastify.log.info({ removed }, "Cleaned pre-existing cron repeat entries");
    }

    // 2. Add fresh repeat entries with unique-per-boot jobIds.
    for (const def of CRON_JOB_DEFINITIONS) {
        const jobId = `${def.jobName}:boot:${bootId()}`;
        await cron.add(def.jobName, { legacy_function: def.legacyFunction }, {
            // a definition may name its time zone (the Community Radar digest runs at 08:30 Asia/Kolkata); the others keep the server's
            repeat: { pattern: def.pattern, ...(def.tz ? { tz: def.tz } : {}) },
            jobId,
        });
        fastify.log.info({
            job: def.jobName,
            legacy: def.legacyFunction,
            pattern: def.pattern,
            port: def.portStatus,
            jobId,
        }, "Registered cron repeatable job");
    }
}
