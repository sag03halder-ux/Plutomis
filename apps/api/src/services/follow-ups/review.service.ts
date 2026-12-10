/**
 * "Follow-ups to review": the queue behind the step setting "Review each message before it is sent" (migration 103, follow_up_ai_messages).
 *
 * A text the AI wrote for a step with review switched on is stored as pending_review. Nothing is sent and nothing is generated again until a person acts:
 *   approve          the text becomes final (status ready); the follow-up cron sends it at its next cycle, inside working hours and under every cap;
 *   approve + edit   the same with the person's own words (the AI text is kept in original_text); checked like a template (no variables, no stray bracket, length);
 *   use fallback     the step's own template, personalised for this lead, becomes the text;
 *   skip             nothing more is sent to this lead on this channel (the cron skips the lead).
 * A text nobody reviewed within REVIEW_EXPIRY_DAYS (3) is skipped and marked "expired", never sent: an unreviewed AI message does not go out just
 * because time passed (the safer of "send the fallback" and "skip"). Skipped and expired items stay in the list, with the reason.
 *
 * Member role or above reviews (a viewer reads the list only). Every statement carries workspace_id; a foreign or missing id is the same 404.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { checkTemplate, templateErrors } from "../../lib/template-checks.js";
import { REVIEW_EXPIRY_DAYS, type UsedFact } from "../../lib/sop-follow-up.js";
import { jsonList, type DocRef } from "./sop-follow-up.service.js";

export class FollowUpReviewError extends Error {
    constructor(public status: number, public code: string, message: string) {
        super(message);
        this.name = "FollowUpReviewError";
    }
}

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const iso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);

/** SQL for the follow-up crons: a lead with a text waiting for review, or skipped, is not a candidate on that channel (one `?` for the channel). */
export const NOT_HELD_SQL = (leadAlias = "leads") =>
    `AND NOT EXISTS (SELECT 1 FROM follow_up_ai_messages f WHERE f.lead_id = ${leadAlias}.id AND f.channel = ? AND f.status IN ('pending_review','skipped'))`;

/** Leads of a campaign whose next AI text is being written or waits for its next try: the cron leaves them alone this cycle. */
export async function leadsWaitingForRetry(campaignId: string, channel: string, leadIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (leadIds.length === 0) return out;
    try {
        const rows = (await query(
            `SELECT DISTINCT lead_id FROM follow_up_ai_messages
              WHERE campaign_id = ? AND channel = ? AND status = 'attempting' AND ((next_attempt_at IS NOT NULL AND next_attempt_at > NOW(3)) OR (lease_until IS NOT NULL AND lease_until > NOW(3)))
                AND lead_id IN (${leadIds.map(() => "?").join(",")})`,
            [campaignId, channel, ...leadIds],
        )) as any[];
        for (const r of rows) out.add(String(r.lead_id));
    } catch {
        /* migration 103 not applied: nothing is waiting */
    }
    return out;
}

/** Skips and marks the texts nobody reviewed in time. Returns how many. Called by the follow-up crons and when the list is read. */
export async function expireStaleReviews(workspaceId?: string): Promise<number> {
    try {
        const r: any = await execute(
            `UPDATE follow_up_ai_messages SET status = 'skipped', review_action = 'expired', reviewed_at = NOW(3), updated_at = NOW(3)
              WHERE status = 'pending_review' AND created_at < DATE_SUB(NOW(3), INTERVAL ? DAY) ${workspaceId ? "AND workspace_id = ?" : ""}`,
            workspaceId ? [REVIEW_EXPIRY_DAYS, workspaceId] : [REVIEW_EXPIRY_DAYS],
        );
        return Number(r?.affectedRows ?? 0);
    } catch {
        return 0;
    }
}

export type ReviewItem = {
    id: string;
    campaign_id: string;
    channel: "linkedin" | "email";
    step_index: number;
    step_number: number;
    lead: { id: string; name: string; headline: string; company: string };
    subject: string | null;
    text: string;
    mode: "ai" | "fallback";
    fallback_subject: string | null;
    fallback_text: string | null;
    original_text: string | null;
    facts: UsedFact[];
    docs: DocRef[];
    extras_status: string | null;
    status: "pending_review" | "skipped" | "ready";
    review_action: string | null;
    created_at: string | null;
    /** when an unreviewed text is skipped */
    expires_at: string | null;
    reviewed_at: string | null;
    sent_at: string | null;
};

const SELECT = `SELECT f.*, l.name AS lead_name, l.headline AS lead_headline, l.current_company AS lead_company
                  FROM follow_up_ai_messages f LEFT JOIN leads l ON l.id = f.lead_id`;

const toItem = (r: any): ReviewItem => ({
    id: String(r.id), campaign_id: String(r.campaign_id), channel: r.channel === "email" ? "email" : "linkedin", step_index: Number(r.step_index), step_number: Number(r.step_index) + 1,
    lead: { id: String(r.lead_id), name: s(r.lead_name), headline: s(r.lead_headline), company: s(r.lead_company) },
    subject: r.final_subject ?? null, text: String(r.final_text ?? ""), mode: r.mode === "fallback" ? "fallback" : "ai", fallback_subject: r.fallback_subject ?? null, fallback_text: r.fallback_text ?? null,
    original_text: r.original_text ?? null, facts: jsonList<UsedFact>(r.facts_used), docs: jsonList<DocRef>(r.doc_refs), extras_status: r.extras_status ?? null,
    status: r.status === "skipped" ? "skipped" : r.status === "ready" ? "ready" : "pending_review", review_action: r.review_action ?? null, created_at: iso(r.created_at),
    expires_at: r.created_at ? new Date(new Date(r.created_at).getTime() + REVIEW_EXPIRY_DAYS * 24 * 3600 * 1000).toISOString() : null, reviewed_at: iso(r.reviewed_at), sent_at: iso(r.sent_at),
});

export async function pendingReviewCount(workspaceId: string, campaignId: string): Promise<number> {
    try {
        await expireStaleReviews(workspaceId);
        const r = (await queryOne(`SELECT COUNT(*) AS n FROM follow_up_ai_messages WHERE workspace_id = ? AND campaign_id = ? AND status = 'pending_review'`, [workspaceId, campaignId])) as any;
        return Number(r?.n ?? 0);
    } catch {
        return 0;
    }
}

/** What waits for a person, and what was decided lately (so a skipped or expired item is still visible). Null when the campaign is not in the workspace. */
export async function listReviews(workspaceId: string, campaignId: string): Promise<{ pending: ReviewItem[]; resolved: ReviewItem[] } | null> {
    const campaign = await queryOne(`SELECT id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId]);
    if (!campaign) return null;
    await expireStaleReviews(workspaceId);
    const pending = (await query(`${SELECT} WHERE f.workspace_id = ? AND f.campaign_id = ? AND f.status = 'pending_review' ORDER BY f.created_at ASC LIMIT 200`, [workspaceId, campaignId])) as any[];
    const resolved = (await query(
        `${SELECT} WHERE f.workspace_id = ? AND f.campaign_id = ? AND f.review_action IS NOT NULL AND f.reviewed_at > DATE_SUB(NOW(3), INTERVAL 30 DAY) ORDER BY f.reviewed_at DESC LIMIT 30`,
        [workspaceId, campaignId],
    )) as any[];
    return { pending: pending.map(toItem), resolved: resolved.map(toItem) };
}

export type ReviewAction = "approve" | "fallback" | "skip";

export async function reviewItem(ctx: { workspaceId: string; userId: string; role: string }, id: string, action: ReviewAction, body: { text?: string; subject?: string } = {}): Promise<ReviewItem> {
    if (ctx.role === "viewer") throw new FollowUpReviewError(403, "forbidden", "Your role can view the follow-ups to review but not decide on them");
    if (!id || id.length > 64) throw new FollowUpReviewError(404, "not_found", "Follow-up not found");
    const row = (await queryOne(`SELECT * FROM follow_up_ai_messages WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any;
    if (!row) throw new FollowUpReviewError(404, "not_found", "Follow-up not found");
    if (row.status !== "pending_review") throw new FollowUpReviewError(409, "not_pending", "This follow-up was already decided or has expired");
    const email = row.channel === "email";
    const by = ctx.userId.slice(0, 255);
    let r: any;
    if (action === "skip") {
        r = await execute(`UPDATE follow_up_ai_messages SET status = 'skipped', review_action = 'skipped', reviewed_by = ?, reviewed_at = NOW(3), updated_at = NOW(3) WHERE id = ? AND workspace_id = ? AND status = 'pending_review'`, [by, id, ctx.workspaceId]);
    } else if (action === "fallback") {
        if (!s(row.fallback_text)) throw new FollowUpReviewError(422, "no_fallback", "This step has no fallback text to use");
        r = await execute(
            `UPDATE follow_up_ai_messages SET status = 'ready', mode = 'fallback', original_text = final_text, original_subject = final_subject, final_text = fallback_text, final_subject = fallback_subject,
                    fallback_reason = 'reviewer_fallback', fallback_detail = 'A person chose the fallback text instead of the AI message.', review_action = 'fallback', reviewed_by = ?, reviewed_at = NOW(3), updated_at = NOW(3)
              WHERE id = ? AND workspace_id = ? AND status = 'pending_review'`,
            [by, id, ctx.workspaceId],
        );
    } else {
        const text = body.text === undefined ? String(row.final_text) : String(body.text);
        const subject = email ? (body.subject === undefined ? String(row.final_subject ?? "") : String(body.subject)) : null;
        const edited = text !== String(row.final_text) || (email && subject !== String(row.final_subject ?? ""));
        if (edited) {
            if (!text.trim()) throw new FollowUpReviewError(422, "empty", "The message cannot be empty");
            if (/\{\{|\}\}/.test(text) || (subject && /\{\{|\}\}/.test(subject))) throw new FollowUpReviewError(422, "variables", "Variables are not filled in on a message you edit here. Type the name instead.");
            if (email && !subject!.trim()) throw new FollowUpReviewError(422, "empty_subject", "The email needs a subject");
            const errors = templateErrors(checkTemplate({ message: text, subject, type: email ? "email" : "follow_up" }));
            if (errors.length) throw new FollowUpReviewError(422, "template_check", errors[0]!.message);
        }
        r = await execute(
            `UPDATE follow_up_ai_messages SET status = 'ready', ${edited ? "original_text = final_text, original_subject = final_subject, final_text = ?, final_subject = ?," : ""} review_action = ?, reviewed_by = ?, reviewed_at = NOW(3), updated_at = NOW(3)
              WHERE id = ? AND workspace_id = ? AND status = 'pending_review'`,
            [...(edited ? [text, subject] : []), edited ? "edited" : "approved", by, id, ctx.workspaceId],
        );
    }
    if (Number(r?.affectedRows ?? 0) !== 1) throw new FollowUpReviewError(409, "not_pending", "This follow-up was already decided or has expired");
    const out = (await queryOne(`${SELECT} WHERE f.id = ? AND f.workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any;
    return toItem(out);
}
