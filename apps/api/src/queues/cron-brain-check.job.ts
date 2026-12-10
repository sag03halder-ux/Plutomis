/** Every 5 minutes: the debounced and weekly Brain Check runs (services/brain-check/sweep.ts). A failure never breaks the worker. */
import { sweepBrainChecks } from "../services/brain-check/sweep.js";

export const CRON_BRAIN_CHECK_JOB = "cron:brain-check";

export async function runCronBrainCheckJob(log?: any) {
    try {
        return await sweepBrainChecks(log);
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[BRAIN] sweep failed");
        return { error: String(err?.message ?? err) };
    }
}
