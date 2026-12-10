import { queryOne, execute, } from "@plutomis/db";
import { LEAD_STATUS } from "@plutomis/shared-constants";
import { captureEmailReplySent } from "../../lib/posthog-capture.js";
import { isIgnoredLead } from "../../lib/lead-ignore.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes, notFoundBody } from "../../lib/tenant-references.js";
import { detectStopIntent, isSuppressingClass } from "../../lib/stop-detector.js";
import { applyContactStop } from "../../services/bot/stop-handling.service.js";
export class EmailReplyNotFoundError extends Error {
    constructor() {
        super("Reply not found");
    }
}
const emailRepliesRoutes = async (fastify) => {
    // These routes used to have no authentication at all and took workspace and enrollment ids from the body.
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/email-replies/process", async (request, reply) => {
        const { reply_id } = request.body;
        if (!reply_id) {
            return reply.code(400).send({
                success: false,
                error: "Missing required field: reply_id",
            });
        }
        try {
            const result = await handleProcessEmailReply(fastify.db, reply_id, fastify.log, request.workspace.id);
            return reply.send(result);
        }
        catch (err) {
            if (err instanceof EmailReplyNotFoundError) {
                return reply.code(404).send(notFoundBody("reply"));
            }
            const message = err instanceof Error ? err.message : String(err);
            fastify.log.error({ err, reply_id }, "[EMAIL_REPLY] Failed to process reply");
            return reply.code(500).send({
                success: false,
                error: message,
            });
        }
    });
    /**
     * POST /api/v1/email-replies/handle
     * Alias endpoint for handleEmailReply — reuses handleProcessEmailReply.
     * Matches v1 CSV endpoint path.
     */
    fastify.post("/api/v1/email-replies/handle", async (request, reply) => {
        const body = request.body;
        // Support both reply_id and email_reply_id (v1 uses reply_id)
        const replyId = body.reply_id || body.email_reply_id;
        if (!replyId) {
            return reply.code(400).send({
                success: false,
                error: "reply_id is required",
            });
        }
        try {
            const result = await handleProcessEmailReply(fastify.db, replyId, fastify.log, request.workspace.id);
            const leadId = (result as any)?.lead_id ?? (body?.lead_id as string | undefined);
            captureEmailReplySent(fastify, request, { reply_id: replyId, lead_id: leadId });
            return reply.send(result);
        }
        catch (err) {
            if (err instanceof EmailReplyNotFoundError) {
                return reply.code(404).send(notFoundBody("reply"));
            }
            const message = err instanceof Error ? err.message : String(err);
            fastify.log.error({ err, replyId }, "[EMAIL_REPLY] Handle failed");
            return reply.code(500).send({ success: false, error: message });
        }
    });
    /**
     * POST /api/v1/email-replies/track
     * Track email events (delivered, opened, clicked, bounced).
     * Matches v1 trackEmailEvent helper function.
     */
    fastify.post("/api/v1/email-replies/track", async (request, reply) => {
        const body = request.body;
        const event_type = body.event_type;
        if (!event_type) {
            return reply.code(400).send({
                success: false,
                error: "event_type is required",
            });
        }
        const validEventTypes = ["delivered", "opened", "clicked", "bounced", "failed", "unsubscribed"];
        if (!validEventTypes.includes(event_type)) {
            return reply.code(400).send({
                success: false,
                error: `event_type must be one of: ${validEventTypes.join(", ")}`,
            });
        }
        const eventId = crypto.randomUUID();
        // A Date: MariaDB rejects an ISO string ("...T...Z") for datetime columns.
        const now = new Date();
        // The workspace comes from the verified request, never from the body (the guard already refused a different one).
        const workspaceId = request.workspace.id;
        const emailAccountId = body.email_account_id || "";
        const leadId = body.lead_id || null;
        const enrollmentId = body.enrollment_id || null;
        const messageId = body.message_id || null;
        const metadata = typeof body.metadata === "object" ? JSON.stringify(body.metadata) : body.metadata || "{}";
        try {
            // Every id must belong to this workspace; otherwise nothing is written.
            const owned = [
                [emailAccountId, "SELECT id FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1", "email account"],
                [leadId, "SELECT id FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", "lead"],
                [enrollmentId, "SELECT id FROM email_sequence_enrollments WHERE id = ? AND workspace_id = ? LIMIT 1", "enrollment"],
            ];
            for (const [id, sql, label] of owned) {
                if (id && !(await queryOne(sql, [id, workspaceId]))) {
                    return reply.code(404).send(notFoundBody(label));
                }
            }
            await execute(`INSERT INTO email_events (id, workspace_id, email_account_id, lead_id, enrollment_id, message_id, event_type, timestamp, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [eventId, workspaceId, emailAccountId, leadId, enrollmentId, messageId, event_type, now, metadata]);
            // Update enrollment status if enrollment_id provided (v1 behavior)
            if (enrollmentId) {
                const statusMap = {
                    delivered: "delivered",
                    opened: "opened",
                    clicked: "clicked",
                    bounced: "failed",
                    failed: "failed",
                    unsubscribed: "failed",
                };
                const newStatus = statusMap[event_type];
                if (newStatus) {
                    const updateFields = ["status = ?", "updated_at = ?"];
                    const updateValues = [newStatus, now];
                    if (event_type === "delivered") {
                        updateFields.push("delivered_at = ?");
                        updateValues.push(now);
                    }
                    if (event_type === "opened") {
                        updateFields.push("opened_at = ?");
                        updateValues.push(now);
                    }
                    if (event_type === "clicked") {
                        updateFields.push("clicked_at = ?");
                        updateValues.push(now);
                    }
                    if (event_type === "bounced") {
                        updateFields.push("bounced_at = ?");
                        updateValues.push(now);
                    }
                    updateValues.push(enrollmentId, workspaceId);
                    await execute(`UPDATE email_sequence_enrollments SET ${updateFields.join(", ")} WHERE id = ? AND workspace_id = ?`, updateValues);
                }
            }
            return reply.code(201).send({
                success: true,
                tracked: true,
                event_id: eventId,
                event_type,
                timestamp: now.toISOString(),
            });
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            fastify.log.error({ err, event_type }, "[TRACK_EMAIL_EVENT] Failed");
            return reply.code(500).send({ success: false, error: message });
        }
    });
};
export async function handleProcessEmailReply(db, replyId, log, workspaceId) {
    // Scoped to the caller's workspace: another workspace's reply id is "not found", not processed.
    const emailReply = await queryOne("SELECT * FROM email_replies WHERE id = ? AND workspace_id = ? LIMIT 1", [replyId, workspaceId]);
    if (!emailReply) {
        throw new EmailReplyNotFoundError();
    }
    log.info({ replyId }, "[EMAIL_REPLY] Processing reply");
    await execute("UPDATE email_replies SET is_processed = 1 WHERE id = ? AND workspace_id = ?", [replyId, workspaceId]);
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [emailReply.lead_id, workspaceId]);
    if (lead && isIgnoredLead(lead)) {
        log.info({ leadId: lead.id }, "[EMAIL_REPLY] Lead is ignored, status and AI reply skipped");
    }
    else if (lead) {
        const currentReplyCount = typeof lead.email_reply_count === "number" ? lead.email_reply_count : 0;
        await execute("UPDATE leads SET status = ?, last_email_at = ?, email_reply_count = ?, inbox_type = 'email', updated_at = ? WHERE id = ? AND workspace_id = ?", [LEAD_STATUS.REPLIED, emailReply.received_at, currentReplyCount + 1, new Date(), lead.id, workspaceId]);
        log.info({ leadId: lead.id }, "[EMAIL_REPLY] Updated lead email tracking");
        // The stop detector runs on every inbound message, email included. The AI reply stays LinkedIn-only: the old queueing here read a
        // column that does not exist (`body`), inserted rows the table rejects and addressed an account no lead has, so it never produced a
        // reply; an email must not be answered on LinkedIn anyway. Removed until the bot has an email channel.
        const detection = detectStopIntent(emailReply.body_text || emailReply.body || "");
        if (isSuppressingClass(detection.class)) {
            await applyContactStop({ workspaceId, providerId: lead.profile_id ?? null, leads: [lead], primaryLead: lead, detection, messageId: `email:${replyId}`, log });
        }
    }
    return {
        success: true,
        message: "Reply processed successfully",
        reply_id: replyId,
    };
}
export default emailRepliesRoutes;
