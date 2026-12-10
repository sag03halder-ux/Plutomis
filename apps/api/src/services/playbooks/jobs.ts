/** The queue side of playbooks: the job runner for "playbooks:event" and "playbooks:release", and the minute cron. Retries are safe: every step is idempotent. */
import type { LlmFn } from "../bot/llm.js";
import { getBrainLlm } from "../brain-check/sweep.js";
import { processEvent, releaseRun } from "./engine.js";
import { CRON_PLAYBOOKS_JOB, PLAYBOOK_EVENT_JOB, PLAYBOOK_RELEASE_JOB, type JobData } from "./events.js";
import { missingTable } from "./common.js";
import { runScan } from "./sources.js";

export { CRON_PLAYBOOKS_JOB };
let llmOverride: LlmFn | null = null;
/** Tests inject a fake model; production uses the Brain's Groq client. */
export const setPlaybookLlm = (fn: LlmFn | null) => { llmOverride = fn; };
const llm = () => llmOverride ?? getBrainLlm();

export async function runPlaybooksJob(job: { name: string; data: JobData }, log?: any) {
    const deps = { llm: llm(), log };
    if (job.name === PLAYBOOK_EVENT_JOB && "event" in job.data) return processEvent(job.data.event, deps);
    if (job.name === PLAYBOOK_RELEASE_JOB && "release" in job.data) return releaseRun(job.data.release.workspaceId, job.data.release.runId, deps);
    log?.warn?.({ name: job.name }, "[PLAYBOOKS] unknown job");
    return { skipped: "unknown_job" };
}

/** Every minute: scan for new trigger instances, release due runs, expire old proposals. A failure never breaks the worker. */
export async function runCronPlaybooksJob(log?: any) {
    try {
        return await runScan({ llm: llm(), log });
    } catch (err: any) {
        if (missingTable(err)) return { skipped: "migration_missing" };
        log?.error?.({ err: String(err?.message ?? err) }, "[PLAYBOOKS] scan failed");
        return { error: String(err?.message ?? err) };
    }
}
