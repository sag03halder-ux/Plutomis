/**
 * Sampling review (phase B2): a share of the auto-sent replies (default 20 percent, a workspace setting) is also copied into the sampled list,
 * and every auto-sent reply with a soft flag (a price was quoted) always is. A member marks each sample good or bad. Bad marks are counted
 * per campaign over the last 7 days; at the workspace's limit (default 3) Assist is paused for that campaign and the owners are told.
 * A person resumes it.
 *
 * Autopilot (B4) samples by its own rule (lib/bot-autopilot.ts autopilotSampleDecision): 100 percent of the first 20 auto-sent turns of the campaign,
 * then 10 percent, plus every turn with a soft flag. Reviewers mark good, edited (acceptable, but a person would have changed it) or bad, with a
 * reason; the marks feed the graduation report and the same bad-marks pause (which stops Autopilot's automatic sends too).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { BotError, forbidden, notFound } from "../errors.js";
import type { BotCtx } from "../config-store.js";
import { canEditCampaign } from "../roles.js";
import { notifyOwners } from "../bot-notify.js";
import { recordAutonomyEvent } from "./events.service.js";
import { pauseAssist } from "./assist-pause.service.js";
import { getAssistSettings } from "./settings.service.js";
import { autopilotSampleDecision } from "../../../lib/bot-autopilot.js";

export const MARK_REASONS = ["fabricated_fact", "wrong_info", "tone", "too_long", "should_hand_off", "other"] as const;
export type MarkReason = (typeof MARK_REASONS)[number];

export const BAD_MARK_WINDOW_DAYS = 7;

export function sampleDecision(percent: number, softFlags: string[], rand: () => number = Math.random): { sample: boolean; reason: "soft_flag" | "random" | null } {
    if (softFlags.length > 0) return { sample: true, reason: "soft_flag" };
    const p = Math.min(Math.max(percent, 0), 100);
    if (p > 0 && rand() * 100 < p) return { sample: true, reason: "random" };
    return { sample: false, reason: null };
}

/** Copies an auto-sent draft into the sampled list when the draw says so. Idempotent per draft. Never throws. */
export async function sampleAutoSent(a: { workspaceId: string; campaignId: string | null; leadId: string; draftId: string; turnId: string | null; softFlags: string[]; rand?: () => number; level?: "assist" | "autopilot" }): Promise<boolean> {
    try {
        let d: { sample: boolean; reason: string | null };
        if (a.level === "autopilot") {
            // the auto-sent turns of the campaign before this one (Assist and Autopilot alike)
            const prior = a.campaignId
                ? Number(((await queryOne(`SELECT COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ? AND campaign_id = ? AND status = 'auto_sent' AND id <> ?`, [a.workspaceId, a.campaignId, a.draftId])) as any)?.n ?? 0)
                : 0;
            d = autopilotSampleDecision({ priorAutoSent: prior, softFlags: a.softFlags, rand: a.rand });
        } else {
            const settings = await getAssistSettings(a.workspaceId);
            d = sampleDecision(settings.sample_percent, a.softFlags, a.rand);
        }
        if (!d.sample) return false;
        const res = await execute(
            `INSERT IGNORE INTO bot_review_samples (id, workspace_id, campaign_id, lead_id, draft_id, turn_id, reason) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), a.workspaceId, a.campaignId, a.leadId, a.draftId, a.turnId, d.reason],
        );
        return (res?.affectedRows ?? 0) === 1;
    } catch {
        return false;
    }
}

export type SampleView = {
    id: string;
    verdict: "pending" | "good" | "edited" | "bad";
    reason: string;
    /** why it was marked edited or bad */
    mark_reason: string | null;
    note: string | null;
    created_at: string;
    reviewed_at: string | null;
    reviewer_id: string | null;
    draft_id: string;
    lead: { id: string; name: string | null; headline: string | null; company: string | null };
    campaign: { id: string; name: string } | null;
    sent_text: string | null;
    sent_at: string | null;
    context: { from: string; text: string; at: string | null }[];
    sources: { title: string; source_type: string; score: number }[];
};

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const parse = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try { return JSON.parse(v) as T; } catch { return fallback; }
};

const SELECT = `SELECT s.*, d.final_text, d.draft_text, d.decided_at AS sent_at, d.context_json, d.sources_json,
    l.name AS lead_name, l.headline AS lead_headline, l.current_company AS lead_company, c.name AS campaign_name
  FROM bot_review_samples s
  JOIN bot_drafts d ON d.id = s.draft_id AND d.workspace_id = s.workspace_id
  LEFT JOIN leads l ON l.id = s.lead_id AND l.workspace_id = s.workspace_id
  LEFT JOIN campaigns c ON c.id = s.campaign_id AND c.workspace_id = s.workspace_id`;

function toView(r: any): SampleView {
    return {
        id: r.id, verdict: r.verdict, reason: r.reason, mark_reason: r.mark_reason ?? null, note: r.note ?? null, created_at: iso(r.created_at)!, reviewed_at: iso(r.reviewed_at), reviewer_id: r.reviewer_id ?? null, draft_id: r.draft_id,
        lead: { id: r.lead_id, name: r.lead_name ?? null, headline: r.lead_headline ?? null, company: r.lead_company ?? null },
        campaign: r.campaign_id ? { id: r.campaign_id, name: r.campaign_name ?? "Campaign" } : null,
        sent_text: r.final_text ?? r.draft_text ?? null, sent_at: iso(r.sent_at),
        context: parse<any[]>(r.context_json, []).slice(-3),
        sources: parse<any[]>(r.sources_json, []).map((s) => ({ title: String(s.title ?? ""), source_type: String(s.source_type ?? ""), score: Number(s.score ?? 0) })),
    };
}

export async function listSamples(workspaceId: string, opts: { verdict?: "pending" | "good" | "edited" | "bad" | "all"; campaignId?: string | null; limit?: number } = {}): Promise<{ items: SampleView[]; counts: { pending: number; good: number; edited: number; bad: number } }> {
    const where = ["s.workspace_id = ?"];
    const params: any[] = [workspaceId];
    const verdict = opts.verdict ?? "pending";
    if (verdict !== "all") { where.push("s.verdict = ?"); params.push(verdict); }
    if (opts.campaignId) { where.push("s.campaign_id = ?"); params.push(opts.campaignId); }
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
    const rows = (await query(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY s.created_at ${verdict === "pending" ? "ASC" : "DESC"} LIMIT ${limit}`, params)) as any[];
    const countRows = (await query(`SELECT verdict, COUNT(*) AS n FROM bot_review_samples WHERE workspace_id = ?${opts.campaignId ? " AND campaign_id = ?" : ""} GROUP BY verdict`, opts.campaignId ? [workspaceId, opts.campaignId] : [workspaceId])) as any[];
    const counts = { pending: 0, good: 0, edited: 0, bad: 0 };
    for (const r of countRows) (counts as any)[r.verdict] = Number(r.n);
    return { items: rows.map(toView), counts };
}

export async function badMarksInWindow(workspaceId: string, campaignId: string): Promise<number> {
    const r = (await queryOne(
        `SELECT COUNT(*) AS n FROM bot_review_samples WHERE workspace_id = ? AND campaign_id = ? AND verdict = 'bad' AND reviewed_at > DATE_SUB(NOW(3), INTERVAL ${BAD_MARK_WINDOW_DAYS} DAY)`,
        [workspaceId, campaignId],
    )) as any;
    return Number(r?.n ?? 0);
}

/** Pauses Assist for the campaign when its bad marks reached the workspace's limit. Returns true when this call paused it. */
export async function pauseIfTooManyBad(workspaceId: string, campaignId: string, log?: any): Promise<boolean> {
    const settings = await getAssistSettings(workspaceId);
    const bad = await badMarksInWindow(workspaceId, campaignId);
    if (bad < settings.bad_marks_to_pause) return false;
    const { created } = await pauseAssist(workspaceId, campaignId, "bad_marks", `${bad} replies were marked bad in the last ${BAD_MARK_WINDOW_DAYS} days`);
    if (!created) return false;
    const camp = (await queryOne(`SELECT name, user_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId])) as any;
    await notifyOwners(
        workspaceId,
        {
            type: "bot_assist_paused",
            title: `Assist paused for ${camp?.name ?? "a campaign"}`,
            body: `${bad} automatically sent replies were marked bad in the last ${BAD_MARK_WINDOW_DAYS} days. The bot keeps drafting and you approve each message until you resume Assist.`,
            entityType: "campaign", entityId: campaignId, actionUrl: `/campaigndetails?id=${campaignId}/bot`, alsoUserIds: [camp?.user_id],
        },
        log,
    );
    return true;
}

/**
 * A member marks a sample good, edited or bad (or back to pending), with a reason for edited and bad. A foreign or missing id is a 404. Returns the
 * sample and whether automatic sending was paused by this mark. A bad mark on an Autopilot campaign is also an anomaly signal (the confidence
 * threshold goes up for 24 hours).
 */
export async function markSample(ctx: BotCtx, id: string, verdict: "good" | "edited" | "bad" | "pending", note: string | null, markReason: MarkReason | null = null): Promise<{ sample: SampleView; paused: boolean }> {
    if (!canEditCampaign(ctx)) throw forbidden("Viewers cannot mark replies");
    const row = (await queryOne(`SELECT id, campaign_id, draft_id FROM bot_review_samples WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, id])) as any;
    if (!row) throw notFound("Sample");
    const reason = verdict === "edited" || verdict === "bad" ? markReason : null;
    await execute(
        `UPDATE bot_review_samples SET verdict = ?, note = ?, mark_reason = ?, reviewer_id = ?, reviewed_at = ${verdict === "pending" ? "NULL" : "NOW(3)"} WHERE workspace_id = ? AND id = ?`,
        [verdict, note?.trim().slice(0, 500) || null, reason, verdict === "pending" ? null : ctx.userId, ctx.workspaceId, id],
    );
    await recordAutonomyEvent({ workspaceId: ctx.workspaceId, campaignId: row.campaign_id, draftId: row.draft_id, kind: "sample_marked", detail: { verdict, by: ctx.userId, ...(reason ? { reason } : {}) } });
    if (verdict === "bad" && row.campaign_id) {
        const { recordAnomalySignal } = await import("./anomaly.service.js");
        await recordAnomalySignal(ctx.workspaceId, row.campaign_id, "bad_mark", { draft_id: row.draft_id, reason });
    }
    const paused = verdict === "bad" && row.campaign_id ? await pauseIfTooManyBad(ctx.workspaceId, row.campaign_id, ctx.log) : false;
    const view = (await queryOne(`${SELECT} WHERE s.workspace_id = ? AND s.id = ? LIMIT 1`, [ctx.workspaceId, id])) as any;
    if (!view) throw new BotError(404, "not_found", "Sample not found");
    return { sample: toView(view), paused };
}
