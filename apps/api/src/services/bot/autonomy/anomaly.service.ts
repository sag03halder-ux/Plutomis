/**
 * Anomaly pause (phase B4 guard rails). After an auto-send, a stop or a failed check, and in the hourly maintenance job, the counts of a campaign
 * are compared with the thresholds (lib/bot-anomaly.ts). On a finding the campaign bot is PAUSED (the same switch as the manual pause, so the
 * pending replies are cancelled and the gate refuses every send), the owners are notified and the event is logged. Resuming is manual
 * (PUT /api/v1/bot/campaigns/:id/pause { paused: false }).
 *
 * Autopilot (B4) adds the v2 rules (lib/bot-anomaly.ts evaluateAnomaliesV2), judged for campaigns that run Autopilot only, and anomaly SIGNALS:
 * smaller events (a stop after a bot message, a refused send, a bad mark, an injection attempt, a booking failure) that do not pause anything but
 * raise the Autopilot confidence threshold for 24 hours (lib/bot-autopilot.ts THRESHOLD_RAISE). Signals are only recorded while the Autopilot
 * engine is on for the workspace, so with BOT_AUTOPILOT off nothing here differs from before.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { evaluateAnomalies, evaluateAnomaliesV2, median, type AnomalyFinding, type AnomalyStats, type AnomalyStatsV2, type AnomalyThresholds } from "../../../lib/bot-anomaly.js";
import { THRESHOLD_RAISE_HOURS } from "../../../lib/bot-autopilot.js";
import { autopilotEngineOn } from "./autopilot-flag.js";
import { notifyOwners } from "../bot-notify.js";
import { getCampaignPause, setCampaignPause } from "../bot-switches.service.js";
import { recordAutonomyEvent } from "./events.service.js";
import { getAssistSettings, thresholdsOf } from "./settings.service.js";

export const SYSTEM_PAUSE_ACTOR = "system:anomaly";

export async function gatherAnomalyStats(workspaceId: string, campaignId: string, auditWindowTurns: number): Promise<AnomalyStats> {
    const one = async (sql: string, params: any[]) => Number(((await queryOne(sql, params)) as any)?.n ?? 0);
    const base = [workspaceId, campaignId];
    const autoSentLastHour = await one(`SELECT COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ? AND campaign_id = ? AND status = 'auto_sent' AND decided_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR)`, base);
    const earlier = await one(`SELECT COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ? AND campaign_id = ? AND status = 'auto_sent' AND decided_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) AND decided_at <= DATE_SUB(NOW(3), INTERVAL 1 HOUR)`, base);
    const sentLast24h = await one(`SELECT COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ? AND campaign_id = ? AND status IN ('approved','edited_sent','auto_sent') AND decided_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`, base);
    // a stop is a suppression of one of the campaign's leads (the chat webhook writes it before the pipeline runs, the pipeline writes it too)
    const stopSql = (interval: string) =>
        `SELECT COUNT(DISTINCT s.lead_id) AS n FROM contact_suppressions s JOIN leads l ON l.id = s.lead_id AND l.workspace_id = s.workspace_id
          WHERE s.workspace_id = ? AND l.campaign_id = ? AND s.key_kind = 'lead_id' AND s.reason IN ('stop_request','abuse','complaint') AND s.created_at > DATE_SUB(NOW(3), INTERVAL ${interval})`;
    const stopsLast24h = await one(stopSql("24 HOUR"), base);
    const stopsLastHour = await one(stopSql("1 HOUR"), base);
    const lastTurns = (await query(
        `SELECT decision, skip_reason FROM bot_turns WHERE workspace_id = ? AND campaign_id = ? AND (decision IN ('queued','auto_sent') OR (decision = 'handoff' AND skip_reason = 'audit_failed'))
          ORDER BY created_at DESC LIMIT ${Math.max(1, Math.trunc(auditWindowTurns))}`,
        base,
    )) as any[];
    const sendTime = await one(`SELECT COUNT(*) AS n FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind = 'audit_failed_at_send' AND created_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`, base);
    return {
        autoSentLastHour,
        autoSentHourlyBaseline: earlier / (7 * 24 - 1),
        sentLast24h,
        stopsLast24h,
        stopsLastHour,
        recentDraftTurns: lastTurns.length,
        recentAuditFailures: lastTurns.filter((t) => t.decision === "handoff").length,
        sendTimeAuditFailures24h: sendTime,
    };
}

/** Counts behind the v2 rules, for one campaign. Plain lookups (no cross-table joins on mixed collations). */
export async function gatherAnomalyStatsV2(workspaceId: string, campaignId: string): Promise<AnomalyStatsV2> {
    const one = async (sql: string, params: any[]) => Number(((await queryOne(sql, params)) as any)?.n ?? 0);
    const base = [workspaceId, campaignId];
    const numberAtSend24h = await one(
        `SELECT COUNT(*) AS n FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind = 'audit_failed_at_send' AND created_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)
            AND (detail LIKE '%numbers_supported%' OR detail LIKE '%no_unquotable_price%')`,
        base,
    );
    // the last 40 bot messages and the stops that came after them, from the same leads
    const last = (await query(
        `SELECT lead_id, decided_at FROM bot_drafts WHERE workspace_id = ? AND campaign_id = ? AND status IN ('approved','edited_sent','auto_sent') ORDER BY decided_at DESC LIMIT 40`,
        base,
    )) as any[];
    let last40Stops = 0;
    if (last.length > 0) {
        const leadIds = [...new Set(last.map((r) => r.lead_id))];
        const stops = (await query(
            `SELECT lead_id, created_at FROM contact_suppressions WHERE workspace_id = ? AND key_kind = 'lead_id' AND reason IN ('stop_request','abuse','complaint') AND lead_id IN (${leadIds.map(() => "?").join(",")})`,
            [workspaceId, ...leadIds],
        )) as any[];
        const firstSent = new Map<string, number>();
        for (const r of last) {
            const t = new Date(r.decided_at).getTime();
            if (!firstSent.has(r.lead_id) || t < firstSent.get(r.lead_id)!) firstSent.set(r.lead_id, t);
        }
        last40Stops = new Set(stops.filter((s) => new Date(s.created_at).getTime() >= (firstSent.get(s.lead_id) ?? Infinity)).map((s) => s.lead_id)).size;
    }
    // identical bot messages to different leads (fixed templates: scheduling, reminders, nudges and the closing line are by design the same)
    const collapse = (await queryOne(
        `SELECT MAX(n) AS n FROM (SELECT COUNT(DISTINCT lead_id) AS n FROM bot_drafts
           WHERE workspace_id = ? AND campaign_id = ? AND status IN ('approved','edited_sent','auto_sent') AND kind = 'reply' AND (intent IS NULL OR intent <> 'not_interested_close')
             AND decided_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR) AND final_text IS NOT NULL GROUP BY MD5(final_text)) t`,
        base,
    )) as any;
    const sendFailuresLastHour = await one(`SELECT COUNT(*) AS n FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind = 'send_failed' AND created_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR)`, base);
    const turns = (await queryOne(
        `SELECT COUNT(*) AS turns, SUM(skip_reason = 'injection') AS inj FROM bot_turns WHERE workspace_id = ? AND campaign_id = ? AND created_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`,
        base,
    )) as any;
    const days = (await query(
        `SELECT DATE(created_at) AS d, SUM(tokens_in + tokens_out) AS t FROM bot_turns WHERE workspace_id = ? AND campaign_id = ? AND created_at >= DATE_SUB(UTC_DATE(), INTERVAL 7 DAY) GROUP BY DATE(created_at)`,
        base,
    )) as any[];
    const today = new Date().toISOString().slice(0, 10);
    const dayKey = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
    const tokensToday = Number(days.find((r) => dayKey(r.d) === today)?.t ?? 0);
    const previous = days.filter((r) => dayKey(r.d) !== today).map((r) => Number(r.t ?? 0)).filter((t) => t > 0);
    const bookings = (await query(
        `SELECT kind FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind IN ('booking_done','booking_failed') ORDER BY created_at DESC LIMIT 5`,
        base,
    )) as any[];
    const doubleBookings24h = await one(
        `SELECT COUNT(*) AS n FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind = 'booking_failed' AND detail LIKE '%double_booking%' AND created_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`,
        base,
    );
    const decided = (await query(
        `SELECT status FROM bot_drafts WHERE workspace_id = ? AND campaign_id = ? AND status IN ('approved','edited_sent','rejected') AND decided_by IS NOT NULL AND decided_by <> 'auto' ORDER BY decided_at DESC LIMIT 10`,
        base,
    )) as any[];
    return {
        numberAtSend24h,
        last40Sent: last.length,
        last40Stops,
        identicalMaxLeads: Number(collapse?.n ?? 0),
        sendFailuresLastHour,
        injectionTurns24h: Number(turns?.inj ?? 0),
        turns24h: Number(turns?.turns ?? 0),
        tokensToday,
        tokensMedian7: median(previous),
        daysWithUsage7: previous.length,
        lastBookingOutcomes: bookings.map((b) => (b.kind === "booking_failed" ? "failed" : "ok")),
        doubleBookings24h,
        recentDecided: decided.length,
        recentEdited: decided.filter((d) => d.status === "edited_sent").length,
    };
}

export type AnomalySignalKind = "stop_after_bot" | "send_refused" | "bad_mark" | "injection" | "booking_failed" | "audit_failed_at_send";

/**
 * Records an anomaly signal for a campaign: it raises the Autopilot confidence threshold for 24 hours. Only while the Autopilot engine is on for the
 * workspace (with it off nothing is written). Never throws.
 */
export async function recordAnomalySignal(workspaceId: string, campaignId: string | null, signal: AnomalySignalKind, detail: Record<string, unknown> = {}): Promise<void> {
    if (!campaignId || !autopilotEngineOn(workspaceId)) return;
    try {
        await execute(
            `INSERT INTO bot_autonomy_events (id, workspace_id, campaign_id, lead_id, draft_id, kind, detail) VALUES (?, ?, ?, NULL, NULL, 'anomaly_signal', ?)`,
            [randomUUID(), workspaceId, campaignId, JSON.stringify({ signal, ...detail })],
        );
    } catch {
        /* a log line */
    }
}

/** Until when the Autopilot confidence threshold is raised for the campaign (null: not raised). Any signal or anomaly pause in the last 24 hours raises it. */
export async function thresholdRaisedUntil(workspaceId: string, campaignId: string): Promise<{ until: string; signal: string | null } | null> {
    const r = (await queryOne(
        `SELECT created_at, detail FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind IN ('anomaly_signal','anomaly_paused')
            AND created_at > DATE_SUB(NOW(3), INTERVAL ${THRESHOLD_RAISE_HOURS} HOUR) ORDER BY created_at DESC LIMIT 1`,
        [workspaceId, campaignId],
    )) as any;
    if (!r) return null;
    let signal: string | null = null;
    try {
        signal = JSON.parse(r.detail ?? "null")?.signal ?? "anomaly_paused";
    } catch {
        signal = null;
    }
    return { until: new Date(new Date(r.created_at).getTime() + THRESHOLD_RAISE_HOURS * 3_600_000).toISOString(), signal };
}

export type AnomalyCheck = { paused: boolean; findings: AnomalyFinding[]; already_paused: boolean };

/**
 * Checks one campaign and pauses it on a finding. `thresholds` and `stats` may be passed for tests. A campaign that is already paused is not checked
 * again (no second notification). Never throws.
 */
export async function checkCampaignAnomalies(
    workspaceId: string, campaignId: string, log?: any,
    override?: { thresholds?: AnomalyThresholds; stats?: AnomalyStats; statsV2?: AnomalyStatsV2; v2?: boolean },
): Promise<AnomalyCheck> {
    try {
        const pause = await getCampaignPause(workspaceId, campaignId);
        if (!pause) return { paused: false, findings: [], already_paused: false };
        if (pause.paused) return { paused: false, findings: [], already_paused: true };
        const thresholds = override?.thresholds ?? thresholdsOf(await getAssistSettings(workspaceId));
        const stats = override?.stats ?? (await gatherAnomalyStats(workspaceId, campaignId, thresholds.auditWindowTurns));
        const findings = evaluateAnomalies(stats, thresholds);
        // the v2 rules judge campaigns that run Autopilot (the caller says so; the engine switch must be on for the workspace)
        if ((override?.v2 ?? false) && autopilotEngineOn(workspaceId)) findings.push(...evaluateAnomaliesV2(override?.statsV2 ?? (await gatherAnomalyStatsV2(workspaceId, campaignId))));
        if (findings.length === 0) return { paused: false, findings, already_paused: false };

        const done = await setCampaignPause(workspaceId, campaignId, SYSTEM_PAUSE_ACTOR, true);
        if (!done) return { paused: false, findings, already_paused: false };
        await recordAutonomyEvent({ workspaceId, campaignId, kind: "anomaly_paused", detail: { findings: findings.map((f) => ({ rule: f.rule, message: f.message, ...f.detail })), cancelled_replies: done.cancelled } });
        const camp = (await queryOne(`SELECT name, user_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId])) as any;
        await notifyOwners(
            workspaceId,
            {
                type: "bot_anomaly_paused",
                title: `The bot was paused for ${camp?.name ?? "a campaign"}`,
                body: `${findings[0]!.message} Nothing is sent until you resume the bot on the campaign's Bot tab.`,
                entityType: "campaign", entityId: campaignId, actionUrl: `/campaigndetails?id=${campaignId}/bot`, alsoUserIds: [camp?.user_id],
            },
            log,
        );
        return { paused: true, findings, already_paused: false };
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[BOT] anomaly check failed");
        return { paused: false, findings: [], already_paused: false };
    }
}

/** Latest anomaly pause of a campaign, for the Bot tab: null when the campaign was never paused by the guard rails. */
export async function latestAnomalyPause(workspaceId: string, campaignId: string): Promise<{ at: string; findings: { rule: string; message: string }[]; resumed: boolean } | null> {
    const r = (await queryOne(`SELECT detail, created_at FROM bot_autonomy_events WHERE workspace_id = ? AND campaign_id = ? AND kind = 'anomaly_paused' ORDER BY created_at DESC LIMIT 1`, [workspaceId, campaignId])) as any;
    if (!r) return null;
    let detail: any = null;
    try { detail = JSON.parse(r.detail); } catch { detail = null; }
    const pause = await getCampaignPause(workspaceId, campaignId);
    return { at: new Date(r.created_at).toISOString(), findings: (detail?.findings ?? []).map((f: any) => ({ rule: f.rule, message: f.message })), resumed: !pause?.paused };
}
