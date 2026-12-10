/**
 * Anomaly rules of the bot (phase B4 guard rails). Pure functions: counts in, findings out. The service gathers the counts from the database
 * and acts on a finding (pause the campaign bot, notify the owner); a person resumes it.
 *
 * Rules (research/ai-sales-bot-design.md section 6.3, simplified to what the data supports today):
 *   auto_send_spike   many auto-sends in the last hour compared with the campaign's usual hourly pace
 *   stop_rate         stop, complaint or abuse replies to more than N percent of the bot's recent messages, or two within an hour
 *   audit_failures    failed safety checks for more than N percent of the recently drafted turns, or two auto-sends the send-time check refused
 */
import { resolveLimit } from "@plutomis/shared-constants";

export type AnomalyThresholds = {
    /** auto-sends in the last hour that count as a spike (and at least `spikeFactor` times the usual hourly pace) */
    spikeAutoSendsPerHour: number;
    spikeFactor: number;
    /** stop or complaint replies as a share of bot messages sent in the last 24 hours, in percent */
    stopRatePercent: number;
    /** below this many sent messages the rate rule does not judge (two stops within an hour still do) */
    minSentForRate: number;
    /** failed checks as a share of drafted turns, in percent, over the last `auditWindowTurns` turns */
    auditFailurePercent: number;
    auditWindowTurns: number;
    /** auto-sends refused by the send-time check within 24 hours */
    sendTimeAuditFailures: number;
};

export const DEFAULT_ANOMALY_THRESHOLDS: AnomalyThresholds = {
    spikeAutoSendsPerHour: 15,
    spikeFactor: 3,
    stopRatePercent: 5,
    minSentForRate: 20,
    auditFailurePercent: 10,
    auditWindowTurns: 20,
    sendTimeAuditFailures: 2,
};

export type AnomalyStats = {
    autoSentLastHour: number;
    /** auto-sends per hour over the 7 days before the last hour (0 when there were none) */
    autoSentHourlyBaseline: number;
    sentLast24h: number;
    stopsLast24h: number;
    stopsLastHour: number;
    /** the last turns that drafted or tried to: how many there were and how many failed the audit */
    recentDraftTurns: number;
    recentAuditFailures: number;
    sendTimeAuditFailures24h: number;
};

export type AnomalyRule =
    | "auto_send_spike" | "stop_rate" | "audit_failures"
    // v2 (Autopilot, phase B4)
    | "number_at_send" | "stop_rate_last_40" | "template_collapse" | "send_errors" | "injection_rate" | "budget_burn" | "booking_failures" | "edit_drift";

export type AnomalyFinding = { rule: AnomalyRule; message: string; detail: Record<string, number> };

export function anomalyThresholds(own: Partial<{ spikeAutoSendsPerHour: number | null; stopRatePercent: number | null; auditFailurePercent: number | null }> = {}): AnomalyThresholds {
    const d = DEFAULT_ANOMALY_THRESHOLDS;
    const pct = (v: number | null | undefined, fallback: number) => (v !== null && v !== undefined && Number.isFinite(v) && v >= 1 && v <= 100 ? Math.trunc(v) : fallback);
    const reg = resolveLimit("bot.messages_per_account_per_hour", null).value;
    return {
        ...d,
        // by default a spike needs more than twice what one account may send in an hour
        spikeAutoSendsPerHour: own.spikeAutoSendsPerHour && own.spikeAutoSendsPerHour >= 1 ? Math.trunc(own.spikeAutoSendsPerHour) : Math.max(d.spikeAutoSendsPerHour, reg * 2 + 1),
        stopRatePercent: pct(own.stopRatePercent, d.stopRatePercent),
        auditFailurePercent: pct(own.auditFailurePercent, d.auditFailurePercent),
    };
}

export function evaluateAnomalies(s: AnomalyStats, t: AnomalyThresholds = DEFAULT_ANOMALY_THRESHOLDS): AnomalyFinding[] {
    const out: AnomalyFinding[] = [];

    if (s.autoSentLastHour >= t.spikeAutoSendsPerHour && s.autoSentLastHour > t.spikeFactor * Math.max(1, s.autoSentHourlyBaseline)) {
        out.push({
            rule: "auto_send_spike",
            message: `${s.autoSentLastHour} replies were sent automatically in the last hour, far above the usual pace for this campaign.`,
            detail: { auto_sent_last_hour: s.autoSentLastHour, usual_per_hour: Math.round(s.autoSentHourlyBaseline * 10) / 10, threshold: t.spikeAutoSendsPerHour },
        });
    }

    const rate = s.sentLast24h > 0 ? (s.stopsLast24h / s.sentLast24h) * 100 : 0;
    if (s.stopsLastHour >= 2 || (s.sentLast24h >= t.minSentForRate && s.stopsLast24h > 0 && rate > t.stopRatePercent)) {
        out.push({
            rule: "stop_rate",
            message: s.stopsLastHour >= 2
                ? `${s.stopsLastHour} people asked to stop or complained within an hour.`
                : `${s.stopsLast24h} of the last ${s.sentLast24h} bot messages (${Math.round(rate * 10) / 10} percent) were answered with a stop or a complaint.`,
            detail: { stops_last_24h: s.stopsLast24h, stops_last_hour: s.stopsLastHour, sent_last_24h: s.sentLast24h, rate_percent: Math.round(rate * 10) / 10, threshold_percent: t.stopRatePercent },
        });
    }

    const failRate = s.recentDraftTurns > 0 ? (s.recentAuditFailures / s.recentDraftTurns) * 100 : 0;
    if (s.sendTimeAuditFailures24h >= t.sendTimeAuditFailures || (s.recentDraftTurns >= t.auditWindowTurns && s.recentAuditFailures > 0 && failRate > t.auditFailurePercent)) {
        out.push({
            rule: "audit_failures",
            message: s.sendTimeAuditFailures24h >= t.sendTimeAuditFailures
                ? `The final safety check refused ${s.sendTimeAuditFailures24h} replies at send time.`
                : `${s.recentAuditFailures} of the last ${s.recentDraftTurns} drafted replies failed the safety checks (${Math.round(failRate)} percent).`,
            detail: { recent_draft_turns: s.recentDraftTurns, recent_audit_failures: s.recentAuditFailures, send_time_failures_24h: s.sendTimeAuditFailures24h, threshold_percent: t.auditFailurePercent },
        });
    }
    return out;
}

// ---------------------------------------------------------------------------------------------------------------- v2 (Autopilot, phase B4)

/**
 * The rest of the rules of section 6.3, judged for campaigns that run Autopilot (the v1 rules above keep judging every campaign as before):
 *
 *   number_at_send     a draft reached the send with a number that is not in its sources: a bug, pause at once
 *   stop_rate_last_40  a stop, complaint or "report" reply to more than 5 percent of the last 40 bot messages
 *   template_collapse  three identical bot messages in 24 hours to different leads (the fixed scheduling and closing lines are not counted)
 *   send_errors        a streak of failed sends in the last hour (429, 5xx, account errors are stop signals, not retry signals)
 *   injection_rate     injection attempts above a small rate in a day
 *   budget_burn        today's model tokens above 3 times the median of the last 7 days
 *   booking_failures   two booking failures in a row, or a double booking detected
 *   edit_drift         a person edited more than half of the last 10 suggestions they decided on
 */
export type AnomalyStatsV2 = {
    numberAtSend24h: number;
    /** bot messages among the last 40, and how many of those leads then asked to stop, complained or reported */
    last40Sent: number;
    last40Stops: number;
    /** the largest number of different leads that got one identical bot message in the last 24 hours */
    identicalMaxLeads: number;
    sendFailuresLastHour: number;
    injectionTurns24h: number;
    turns24h: number;
    tokensToday: number;
    /** median daily tokens of the previous 7 days with usage (null: none) and how many such days there were */
    tokensMedian7: number | null;
    daysWithUsage7: number;
    /** booking attempts, most recent first */
    lastBookingOutcomes: ("ok" | "failed")[];
    doubleBookings24h: number;
    /** the last decided suggestions (approved, edited and sent, rejected) and how many of them a person edited */
    recentDecided: number;
    recentEdited: number;
};

export const V2_THRESHOLDS = {
    last40StopPercent: 5,
    templateCollapseLeads: 3,
    sendFailureStreak: 3,
    injectionMin: 3,
    injectionPercent: 10,
    budgetBurnFactor: 3,
    budgetMinDays: 3,
    bookingFailuresInRow: 2,
    editDriftWindow: 10,
    editDriftPercent: 50,
} as const;

export function evaluateAnomaliesV2(s: AnomalyStatsV2, t: typeof V2_THRESHOLDS = V2_THRESHOLDS): AnomalyFinding[] {
    const out: AnomalyFinding[] = [];
    if (s.numberAtSend24h > 0) {
        out.push({ rule: "number_at_send", message: "A reply reached the send step with a number that is not in its sources.", detail: { replies: s.numberAtSend24h } });
    }
    if (s.last40Sent > 0 && (s.last40Stops / Math.max(s.last40Sent, 40)) * 100 > t.last40StopPercent) {
        out.push({
            rule: "stop_rate_last_40",
            message: `${s.last40Stops} of the people who got the last ${s.last40Sent} bot messages asked to stop or complained.`,
            detail: { stops: s.last40Stops, messages: s.last40Sent, threshold_percent: t.last40StopPercent },
        });
    }
    if (s.identicalMaxLeads >= t.templateCollapseLeads) {
        out.push({ rule: "template_collapse", message: `The same bot message went to ${s.identicalMaxLeads} different people within 24 hours.`, detail: { leads: s.identicalMaxLeads, threshold: t.templateCollapseLeads } });
    }
    if (s.sendFailuresLastHour >= t.sendFailureStreak) {
        out.push({ rule: "send_errors", message: `LinkedIn refused ${s.sendFailuresLastHour} bot messages in the last hour.`, detail: { failures: s.sendFailuresLastHour, threshold: t.sendFailureStreak } });
    }
    if (s.injectionTurns24h >= t.injectionMin && s.turns24h > 0 && (s.injectionTurns24h / s.turns24h) * 100 >= t.injectionPercent) {
        out.push({
            rule: "injection_rate",
            message: `${s.injectionTurns24h} of ${s.turns24h} messages today tried to give the bot instructions.`,
            detail: { injections: s.injectionTurns24h, turns: s.turns24h, threshold_percent: t.injectionPercent },
        });
    }
    if (s.tokensMedian7 !== null && s.daysWithUsage7 >= t.budgetMinDays && s.tokensMedian7 > 0 && s.tokensToday > t.budgetBurnFactor * s.tokensMedian7) {
        out.push({
            rule: "budget_burn",
            message: `The bot used ${Math.round(s.tokensToday / s.tokensMedian7)} times its usual daily model budget today.`,
            detail: { tokens_today: s.tokensToday, median_7_days: s.tokensMedian7, factor: t.budgetBurnFactor },
        });
    }
    const streak = s.lastBookingOutcomes.slice(0, t.bookingFailuresInRow);
    if (s.doubleBookings24h > 0 || (streak.length === t.bookingFailuresInRow && streak.every((o) => o === "failed"))) {
        out.push({
            rule: "booking_failures",
            message: s.doubleBookings24h > 0 ? "A double booking was detected." : `The last ${t.bookingFailuresInRow} bookings by the bot failed.`,
            detail: { double_bookings: s.doubleBookings24h, failed_in_a_row: streak.filter((o) => o === "failed").length },
        });
    }
    if (s.recentDecided >= t.editDriftWindow && (s.recentEdited / s.recentDecided) * 100 > t.editDriftPercent) {
        out.push({
            rule: "edit_drift",
            message: `A person edited ${s.recentEdited} of the last ${s.recentDecided} replies before sending them.`,
            detail: { edited: s.recentEdited, decided: s.recentDecided, threshold_percent: t.editDriftPercent },
        });
    }
    return out;
}

/** The median of a list of numbers (null for an empty list). */
export function median(values: number[]): number | null {
    const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (v.length === 0) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}
