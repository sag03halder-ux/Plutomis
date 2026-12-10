/** Every hour: the weekly learning scan of the workspaces that are due (services/learning/sweep.ts). A failure never breaks the worker. */
import { sweepLearning, CRON_LEARNING_JOB } from "../services/learning/sweep.js";

export { CRON_LEARNING_JOB };

export async function runCronLearningJob(log?: any) {
    try {
        return await sweepLearning(log);
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[LEARNING] sweep failed");
        return { error: String(err?.message ?? err) };
    }
}
