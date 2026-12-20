/**
 * Every 10 minutes: the proactive Pluto's two sweeps (migration 71).
 *   briefings  people whose cadence, hour, time zone and quiet days say a briefing is due and who have none for this period get one (idempotent per person and period)
 *   alerts     a few workspaces per run (the least recently checked): find alerts, keep their state, ring the bell once per fingerprint per cooldown
 * Neither sends anything to a lead. A failure never breaks the worker.
 */
import { sweepAlerts } from "../services/proactive/alerts.service.js";
import { sweepBriefings } from "../services/proactive/briefing.service.js";
import { realDb } from "../services/business-profile/profile.service.js";

export const CRON_COPILOT_PROACTIVE_JOB = "cron:copilot-proactive";

export async function runCronCopilotProactiveJob(log?: any) {
    const out: { briefings?: { checked: number; created: number }; alerts?: { workspaces: number; notified: number } } = {};
    try {
        out.briefings = await sweepBriefings(realDb, log);
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[COPILOT] briefing sweep failed");
    }
    try {
        out.alerts = await sweepAlerts(realDb, log);
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[COPILOT] alert sweep failed");
    }
    return out;
}
