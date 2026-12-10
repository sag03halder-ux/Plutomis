/**
 * What the Campaigns list and the campaign page say about a campaign beyond its counters: why it is not sending (reason chips) and
 * which leads are stuck. Pure functions over rows the service already loaded; no database here.
 *
 * A reason is a chip next to the status, not a status: the status stays what the user set (active, paused, draft, completed).
 * Severity: danger = nothing will be sent until the user acts, warning = something is wrong or missing, info = it will resume by itself.
 */
import { followUpStepProblem } from "./campaign-validation.js";
import { parseAccountIds } from "./format-campaign.js";
import { effectiveDaily, getDailyMetric } from "./daily-metrics.js";
import { isWithinWorkingHours } from "./working-hours.js";

export type ReasonSeverity = "danger" | "warning" | "info";
export interface CampaignReason {
    code: "no_sender" | "account_disconnected" | "no_follow_up" | "no_leads" | "outside_hours" | "daily_limit" | "stalled";
    severity: ReasonSeverity;
    /** One plain sentence for the tooltip and the detail page. */
    detail: string;
}

/** A started campaign that has leads waiting but has sent nothing for this many days is flagged. */
export const STALLED_AFTER_DAYS = 3;

/** Lead statuses in which a lead is still waiting for the campaign to act on it (the partition of lib campaign-progress, sitev2). */
const WAITING_STATUSES = ["pending", "initialized", "viewing_profile", "profile_viewed", "reacting_to_post", "endorsing_skill", "commented", "sending_connection", "accepted", "sending_message", "sending_inmail"];

export interface ReasonInput {
    campaign: any;
    accounts: any[];
    leadTotal: number;
    byStatus: Record<string, number>;
    lastSendAt: Date | null;
    now: Date;
}

export function campaignAccountIds(campaign: any): string[] {
    const ids = parseAccountIds(campaign?.linkedin_account_ids);
    const list = ids.length > 0 ? ids : campaign?.linkedin_account_id ? [campaign.linkedin_account_id] : [];
    return [...new Set(list.map(String))];
}

export function campaignReasons(input: ReasonInput): CampaignReason[] {
    const { campaign, accounts, leadTotal, byStatus, lastSendAt, now } = input;
    const status = String(campaign?.status ?? "draft").toLowerCase();
    if (status !== "active" && status !== "paused") return [];
    const out: CampaignReason[] = [];
    const ids = campaignAccountIds(campaign);
    const assigned = ids.map((id) => accounts.find((a) => a.id === id)).filter(Boolean);
    const usable = assigned.filter((a: any) => a.status === "active");

    if (ids.length === 0) {
        out.push({ code: "no_sender", severity: "danger", detail: "No LinkedIn account is selected, so nothing can be sent. Choose a sender in the campaign header." });
    } else if (usable.length === 0) {
        out.push({ code: "account_disconnected", severity: "danger", detail: "The LinkedIn account for this campaign is disconnected or not active. Reconnect it in Accounts." });
    }

    const problem = followUpStepProblem(campaign?.flow_settings, campaign?.follow_up_messages);
    if (problem) {
        out.push({ code: "no_follow_up", severity: "warning", detail: "The Follow-up step is on but no follow-up message is written, so nobody is messaged after accepting." });
    }
    if (status === "paused") return out;

    if (leadTotal === 0) {
        out.push({ code: "no_leads", severity: "warning", detail: "This campaign has no leads yet." });
    }
    if (!isWithinWorkingHours({ working_hours: campaign?.working_hours, schedule_timezone: campaign?.schedule_timezone })) {
        out.push({ code: "outside_hours", severity: "info", detail: "Outside this campaign's working hours. It sends again when they start." });
    }
    if (usable.length > 0) {
        const allAtCap = usable.every((a: any) => getDailyMetric(a.daily_metrics, "invites_sent") >= effectiveDaily(a, "connection", { warn: () => {} }));
        if (allAtCap) out.push({ code: "daily_limit", severity: "info", detail: "The sender's daily invite limit is used up. Sending continues tomorrow (UTC)." });
    }
    const waiting = WAITING_STATUSES.reduce((sum, s) => sum + (byStatus[s] ?? 0), 0);
    const startedAt = campaign?.start_date ? new Date(campaign.start_date) : null;
    const startedLongAgo = !startedAt || now.getTime() - startedAt.getTime() > STALLED_AFTER_DAYS * 86_400_000;
    const quietFor = lastSendAt ? Math.floor((now.getTime() - lastSendAt.getTime()) / 86_400_000) : null;
    if (waiting > 0 && startedLongAgo && (quietFor === null || quietFor >= STALLED_AFTER_DAYS) && !out.some((r) => r.severity === "danger")) {
        out.push({
            code: "stalled",
            severity: "warning",
            detail: quietFor === null ? "Nothing has been sent yet although leads are waiting." : `Nothing sent for ${quietFor} days although leads are waiting.`,
        });
    }
    return out;
}

// ─── Stuck leads ─────────────────────────────────────────────────────────────────────────────────

export interface StuckRule {
    code: "invite_waiting" | "accepted_no_message" | "failed" | "profile_stalled";
    label: string;
    /** The lead status the Audience tab filters by to show these leads. */
    status: string;
    /** Days a lead must have been in the status to count as stuck (null = any time). */
    afterDays: number | null;
    /** SQL condition on `leads` with one `?` for the cutoff date when afterDays is set. */
    sql: string;
}

export const STUCK_RULES: StuckRule[] = [
    { code: "invite_waiting", label: "Invite sent more than 14 days ago, not accepted", status: "connection_sent", afterDays: 14, sql: "status = 'connection_sent' AND sent_date IS NOT NULL AND sent_date < ?" },
    { code: "accepted_no_message", label: "Accepted more than 3 days ago, no message sent", status: "accepted", afterDays: 3, sql: "status = 'accepted' AND COALESCE(accepted_date, response_date, updated_at) < ?" },
    { code: "failed", label: "Failed to send", status: "failed", afterDays: null, sql: "status = 'failed'" },
    { code: "profile_stalled", label: "Profile view stuck for more than a day", status: "viewing_profile", afterDays: 1, sql: "status = 'viewing_profile' AND updated_at < ?" },
];

export function stuckCutoff(rule: StuckRule, now: Date): Date | null {
    return rule.afterDays === null ? null : new Date(now.getTime() - rule.afterDays * 86_400_000);
}
