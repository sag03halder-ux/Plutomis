/** Worker entry for the "live-activity" queue. Failures only log: a live update is never worth failing or retrying a job for. */
import { runCampaignTick, runMeetingPhase } from "./events.js";
import { LIVE_CAMPAIGN_JOB, LIVE_MEETING_JOB, LIVE_SEND_JOB, processLiveEvent, type LiveDeps } from "./live.service.js";

export async function runLiveActivityJob(job: { name: string; data: any }, log?: any, deps: LiveDeps = {}) {
    try {
        if (job.name === LIVE_SEND_JOB && job.data?.event) return await processLiveEvent(job.data.event, { log, ...deps });
        if (job.name === LIVE_CAMPAIGN_JOB && job.data?.campaign_id) return await runCampaignTick(job.data, log);
        if (job.name === LIVE_MEETING_JOB && job.data?.booking_id) return await runMeetingPhase(job.data, log);
        return { skipped: "unknown_job" as const };
    } catch (err: any) {
        log?.error?.({ err: err?.message, job: job.name }, "[LIVE] job failed");
        return { skipped: "error" as const };
    }
}
