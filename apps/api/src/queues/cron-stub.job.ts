/**
 * Placeholder until legacy cron logic is ported to a dedicated *.job.ts module.
 */
export async function runCronStubJob(definition, log) {
    log.warn({ job: definition.jobName, legacy: definition.legacyFunction }, "Cron job registered but business logic not yet ported to v2");
    return {
        success: true,
        legacy_function: definition.legacyFunction,
        status: "not_implemented",
        message: `Port appwrite-functions/${definition.legacyFunction}/index.js to v2`,
    };
}
