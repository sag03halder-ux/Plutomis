/** Glue between the queue worker and the pipeline (real Whisper and LLM clients), plus the two cron jobs. */
import { groqLlm } from "../bot/llm.js";
import { createWhisperTranscriber } from "./transcribe.js";
import { runProcessJob, runSummarizeJob } from "./pipeline.js";
import { sweepMeetingAudio, sweepRetention } from "./sweeper.js";
import { runActionsJob } from "./actions/generate.js";
import { MEETING_NOTES_ACTIONS_JOB, MEETING_NOTES_PROCESS_JOB, MEETING_NOTES_SUMMARIZE_JOB, type MeetingNotesJobData } from "./queue.js";

export async function runMeetingNotesJob(job: { name: string; data: MeetingNotesJobData; attemptsMade?: number; opts?: { attempts?: number } }, log?: any) {
    const deps = { transcribe: createWhisperTranscriber(), llm: groqLlm };
    if (job.name === MEETING_NOTES_PROCESS_JOB) return runProcessJob(job.data, deps, log, { made: (job.attemptsMade ?? 0) + 1, max: job.opts?.attempts ?? 3 });
    if (job.name === MEETING_NOTES_SUMMARIZE_JOB) return runSummarizeJob(job.data, deps, log);
    if (job.name === MEETING_NOTES_ACTIONS_JOB) return runActionsJob(job.data, { llm: groqLlm }, log);
    return { status: "unknown_job" };
}

export const runCronMeetingNotesSweeperJob = async (log: any) => sweepMeetingAudio(log);
export const runCronMeetingNotesRetentionJob = async (log: any) => sweepRetention(log);
