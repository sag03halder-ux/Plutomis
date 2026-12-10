import { query, queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { generateCommentReply } from "./ai/comment-reply.js";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { isCreditsExhausted, runWithDeferredCredits, surfaceExhaustedOnce } from "./ai-credits/meter.js";
type CommentReplyResult = { text: string | null; reason?: string };
/** Thrown inside the credit scope when no reply was produced, so the one reservation is given back (runWithDeferredCredits refunds when its function throws). */
class ReplyNotProducedError extends Error {
    constructor(readonly result: CommentReplyResult) {
        super("comment reply not produced");
    }
}
/**
 * The reply that is posted publicly under a comment: the AI reply when the campaign asks for one and the model produced a clean
 * one, otherwise the campaign's fixed auto reply text (which may be empty, then nothing is posted).
 *
 * AI credits (off unless switched on): one reply is one charge (content.comment_reply), made by the model call inside generateCommentReply. A reply that is
 * skipped (the model failed, or the output guard refused the text) is refunded, because nothing is posted. With none left in enforce mode the fixed text
 * is used and the owners are told once.
 */
async function chooseReplyText(data: any, workspaceId: string, comment: any, log: any) {
    let textToReply = data.auto_reply_text;
    if (data.enable_ai_comment_reply && data.ai_comment_prompt) {
        const input = {
            instruction: data.ai_comment_prompt,
            postText: data.post_text || "Post contains image/video.",
            commentText: comment.text,
        };
        let ai: CommentReplyResult;
        try {
            ai = await runWithDeferredCredits({ workspaceId: String(workspaceId), action: "content.comment_reply", idempotencyKey: `comment-reply:${comment.id}` }, async () => {
                const result = await generateCommentReply(input, log);
                if (!result.text)
                    throw new ReplyNotProducedError(result);
                return result;
            });
        }
        catch (err) {
            if (err instanceof ReplyNotProducedError) {
                ai = err.result;
            }
            else if (isCreditsExhausted(err)) {
                await surfaceExhaustedOnce(String(workspaceId), "AI replies to commenters", log);
                ai = { text: null, reason: "credits_exhausted" };
            }
            else {
                throw err;
            }
        }
        if (ai.text) {
            textToReply = ai.text;
        }
        else {
            log?.warn({ campaign_id: data.campaign_id, comment_id: comment.id, reason: ai.reason }, "[MONITOR_COMMENTS] AI reply skipped, not posted");
        }
    }
    return textToReply;
}
export async function runMonitorCommentsAccountAction(db, data, log) {
    // Every lead read and write below is scoped to the campaign's workspace, so a lead of another workspace with the same
    // LinkedIn profile id is never read, re-pointed or changed. The job carries the id; if it is missing, take it from the campaign.
    let workspaceId = data.workspace_id;
    if (!workspaceId && data.campaign_id) {
        const campaign = await queryOne(`SELECT workspace_id FROM campaigns WHERE id = ? LIMIT 1`, [data.campaign_id]);
        workspaceId = campaign?.workspace_id;
    }
    if (!workspaceId) {
        log?.warn({ campaign_id: data.campaign_id }, "[MONITOR_COMMENTS] No workspace for this campaign, skipping");
        return { new_comments: 0, second_replies: 0 };
    }
    const { apiKey, apiUrl } = getUnipileConfig();
    const commentsUrl = `${apiUrl}/api/v1/posts/${encodeURIComponent(data.unipile_post_id)}/comments?account_id=${encodeURIComponent(data.unipile_account_id)}`;
    let comments = [];
    try {
        const resp = await fetch(commentsUrl, {
            method: "GET",
            headers: { accept: "application/json", "X-API-KEY": apiKey },
        });
        if (!resp.ok) {
            log?.warn({ status: resp.status, campaign_id: data.campaign_id }, "Failed to fetch comments from Unipile");
            return { new_comments: 0, second_replies: 0 };
        }
        const json = await resp.json();
        comments = (json.items || []);
    }
    catch (e) {
        log?.warn({ error: e.message, campaign_id: data.campaign_id }, "Error fetching comments");
        return { new_comments: 0, second_replies: 0 };
    }
    let totalNewComments = 0;
    let totalSecondReplies = 0;
    for (const comment of comments) {
        if (!comment.author?.id || comment.author.is_me)
            continue;
        const profileId = comment.author.id;
        const existingLeads = await query(`SELECT * FROM leads WHERE workspace_id = ? AND profile_id = ? LIMIT 10`, [workspaceId, profileId]);
        const existingForCampaign = existingLeads.find((l) => l.lead_sheet_id === data.lead_sheet_id);
        if (existingLeads.length > 0 && existingForCampaign) {
            await execute(`UPDATE leads SET comment_id = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`, [comment.id, new Date(), existingForCampaign.id, workspaceId]);
            continue;
        }
        if (existingLeads.length > 0 && !existingForCampaign) {
            const existingLead = existingLeads[0];
            const textToReply = await chooseReplyText(data, workspaceId, comment, log);
            if (textToReply) {
                const replyForm = new FormData();
                replyForm.append("account_id", data.unipile_account_id);
                replyForm.append("text", textToReply);
                replyForm.append("comment_id", comment.id);
                try {
                    await fetch(`${apiUrl}/api/v1/posts/${encodeURIComponent(data.unipile_post_id)}/comments`, { method: "POST", headers: { "X-API-KEY": apiKey }, body: replyForm });
                }
                catch (replyErr) {
                    log?.warn({ error: replyErr.message }, "Failed to post AI reply");
                }
            }
            await execute(`UPDATE leads SET campaign_id = ?, lead_sheet_id = ?, comment_id = ?, sent_date = ?, status = ?, process_step = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`, [data.campaign_id, data.lead_sheet_id, comment.id, new Date(), LEAD_STATUS.COMMENTED, PROCESS_STEP.PROFILE_VIEW, new Date(), existingLead.id, workspaceId]);
            totalNewComments++;
            continue;
        }
        if (existingLeads.length === 0) {
            const textToReply = await chooseReplyText(data, workspaceId, comment, log);
            if (textToReply) {
                const replyForm = new FormData();
                replyForm.append("account_id", data.unipile_account_id);
                replyForm.append("text", textToReply);
                replyForm.append("comment_id", comment.id);
                try {
                    await fetch(`${apiUrl}/api/v1/posts/${encodeURIComponent(data.unipile_post_id)}/comments`, { method: "POST", headers: { "X-API-KEY": apiKey }, body: replyForm });
                }
                catch (replyErr) {
                    log?.warn({ error: replyErr.message }, "Failed to post AI reply for new commenter");
                }
            }
            const nameParts = (comment.author.name || "").split(" ");
            const firstName = nameParts[0] || "";
            const lastName = nameParts.slice(1).join(" ");
            const profileUrl = comment.author.profile_url || `https://www.linkedin.com/in/${profileId}`;
            await execute(`INSERT INTO leads (id, workspace_id, campaign_id, lead_sheet_id, assigned_account_id, profile_id, name, first_name, last_name, profile_url, status, process_step, comment_id, sent_date, scheduled_for) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                crypto.randomUUID(),
                workspaceId,
                data.campaign_id,
                data.lead_sheet_id,
                data.account_id,
                profileId,
                comment.author.name || "",
                firstName,
                lastName,
                profileUrl,
                LEAD_STATUS.PENDING,
                PROCESS_STEP.PROFILE_VIEW,
                comment.id,
                new Date(),
                new Date(),
            ]);
            totalNewComments++;
            continue;
        }
        // Second reply branch
        if (existingLeads.length > 0 &&
            !existingForCampaign) {
            const lead = existingLeads[0];
            if (lead.status === LEAD_STATUS.COMMENTED &&
                !lead.second_reply_sent &&
                data.second_reply_text &&
                data.second_reply_delay_days) {
                const sentTime = (lead.sent_date || new Date()).getTime();
                const delayMs = data.second_reply_delay_days * 24 * 60 * 60 * 1000;
                if (Date.now() - sentTime > delayMs) {
                    const replyForm = new FormData();
                    replyForm.append("account_id", data.unipile_account_id);
                    replyForm.append("text", data.second_reply_text);
                    replyForm.append("comment_id", String(lead.comment_id || comment.id));
                    try {
                        const replyRes = await fetch(`${apiUrl}/api/v1/posts/${encodeURIComponent(data.unipile_post_id)}/comments`, { method: "POST", headers: { "X-API-KEY": apiKey }, body: replyForm });
                        if (replyRes.ok) {
                            await execute(`UPDATE leads SET second_reply_sent = ?, updated_at = ? WHERE id = ?`, [true, new Date(), lead.id]);
                            totalSecondReplies++;
                        }
                    }
                    catch (replyErr) {
                        log?.warn({ error: replyErr.message }, "Failed to send second reply");
                    }
                }
            }
        }
    }
    return { new_comments: totalNewComments, second_replies: totalSecondReplies };
}
