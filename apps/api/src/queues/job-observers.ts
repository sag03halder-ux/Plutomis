import { captureError, classifyJobResult, recordJobRun } from "../services/ops-recorder.service.js";

/** The queue whose jobs are the cron runs: every run of it is kept, so "when did this cron last run and succeed" can be answered. */
export const CRON_QUEUE = "cron-orchestration";

interface ObservedWorker {
    name: string;
    on(event: string, listener: (...args: any[]) => void): unknown;
}

/**
 * Makes every worker report to the operators' tables. All cron runs are recorded. For every other queue only failures are, plus jobs that
 * "completed" with success:false (BullMQ counts those as done): the action queues run thousands of jobs a day and a row per success is noise.
 * A job that has used all its attempts is also grouped as an error, so the same failing job reads as one line with a count.
 */
export function attachJobObservers(workers: ObservedWorker[], log?: any): void {
    for (const worker of workers) {
        const queue = worker.name;
        worker.on("completed", (job: any, result: unknown) => {
            const classified = classifyJobResult(result);
            // a cron whose name no worker handles is scheduled but not built: it is a stub, not a failure, and the overview lists it once
            const status = queue === CRON_QUEUE && classified.reason === "unknown_job" ? "stub" : classified.status;
            const reason = classified.reason;
            if (queue !== CRON_QUEUE && status === "completed") return;
            void recordJobRun(
                {
                    queue,
                    jobName: String(job?.name ?? "unknown"),
                    status,
                    attempt: (job?.attemptsMade ?? 0) + 1,
                    durationMs: job?.finishedOn && job?.processedOn ? job.finishedOn - job.processedOn : null,
                    error: reason,
                    result,
                },
                log,
            );
        });
        worker.on("failed", (job: any, err: Error) => {
            const jobName = String(job?.name ?? "unknown");
            void recordJobRun(
                { queue, jobName, status: "failed", attempt: job?.attemptsMade ?? 1, durationMs: job?.finishedOn && job?.processedOn ? job.finishedOn - job.processedOn : null, error: err?.message },
                log,
            );
            const attempts = job?.opts?.attempts ?? 1;
            if ((job?.attemptsMade ?? 1) >= attempts) void captureError({ source: "job", error: err ?? { message: "unknown job failure" }, route: `${queue}:${jobName}` }, log);
        });
        worker.on("error", (err: Error) => {
            log?.error?.({ err: err?.message, queue }, "[WORKER] worker error");
            void captureError({ source: "process", error: err ?? { message: "unknown worker error" }, route: `worker:${queue}` }, log);
        });
    }
}
