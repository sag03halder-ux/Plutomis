import { z } from "zod";
import { queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { handleAIConversation } from "../../services/handle-ai-conversation.service.js";
import { classifyMessageIntent } from "../../services/ai/message-generation.services.js";
import { hideForeignReferencesOnRoutes, notFoundBody, resolveOwnedReferences } from "../../lib/tenant-references.js";
const aiConversationBody = z.object({
    lead_id: z.string().uuid(),
    campaign_id: z.string().uuid(),
    chat_id: z.string().min(1),
    message: z.string().optional(),
    account_id: z.string().min(1).optional(),
    ai_node_settings: z
        .object({
        goal: z.string().optional(),
        max_exchanges: z.number().int().optional(),
        system_instructions: z.string().optional(),
        enable_rag: z.boolean().optional(),
        sop_document_ids: z.array(z.string()).optional(),
    })
        .optional(),
    sender_name: z.string().optional(),
    sender_first_name: z.string().optional(),
    sender_occupation: z.string().optional(),
});
const messagesRoutes = async (fastify) => {
    // A foreign account or campaign id in the body answers 404 from the guard, same as a missing one.
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/messages/ai-conversation", async (request, reply) => {
        const body = aiConversationBody.parse(request.body);
        const { lead_id, campaign_id, chat_id, message, account_id, ai_node_settings, sender_name, sender_first_name, sender_occupation } = body;
        // Lead, campaign and account must all belong to the verified workspace; otherwise one 404 and no AI reply is sent.
        const owned = await resolveOwnedReferences(request.workspace.id, { leadId: lead_id, campaignId: campaign_id, accountId: account_id });
        if (!owned.ok) {
            return reply.code(404).send(notFoundBody(owned.missing));
        }
        const lead = owned.lead;
        const campaign = owned.campaign;
        // The campaign must be the lead's own, and the chat must be the lead's chat: a foreign or invented chat id is a 404 like any other
        // unknown id, and nothing is read from or sent to Unipile.
        if (lead.campaign_id && lead.campaign_id !== campaign_id) {
            return reply.code(404).send(notFoundBody("campaign"));
        }
        if (!lead.chat_id || lead.chat_id !== chat_id) {
            return reply.code(404).send(notFoundBody("chat"));
        }
        let effectiveAccountId = owned.account?.account_id ?? undefined;
        if (!effectiveAccountId) {
            // leads carry their account as assigned_account_id (the linkedin_accounts.id); the campaign may name one too
            const linkedAccountId = lead.assigned_account_id || campaign.linkedin_account_id;
            if (linkedAccountId) {
                const found = await resolveOwnedReferences(request.workspace.id, { accountId: linkedAccountId });
                const account = found.ok ? found.account : null;
                effectiveAccountId = account?.account_id ?? undefined;
            }
        }
        if (!effectiveAccountId) {
            return reply.code(400).send({
                success: false,
                error: "No LinkedIn account assigned to lead",
            });
        }
        const workspaceId = request.workspace.id;
        const input = {
            leadId: lead_id,
            campaignId: campaign_id,
            chatId: chat_id,
            message: message || "",
            accountId: effectiveAccountId,
            aiNodeSettings: ai_node_settings,
            senderName: sender_name,
            senderFirstName: sender_first_name,
            senderOccupation: sender_occupation,
            workspaceId,
            userId: request.auth.userId,
            // a person pressed the button: working hours and the stale-message checks do not apply, every other safety gate does
            manual: true,
        };
        try {
            const result = await handleAIConversation(fastify.db, input, fastify.log);
            if (result.notFound) {
                return reply.code(404).send(notFoundBody("lead"));
            }
            if (result.skipped || result.deferred) {
                return reply.send({
                    success: false,
                    skipped: true,
                    reason: result.reason,
                    exchange_count: result.exchangeCount,
                    needs_attention: result.needsAttention ?? false,
                });
            }
            if (!result.success) {
                return reply.code(result.retry ? 503 : 500).send({ success: false, error: result.error || "AI reply failed" });
            }
            return reply.send({ success: true, message: result.message, exchange_count: result.exchangeCount });
        }
        catch (err) {
            fastify.log.error({ err, lead_id, campaign_id }, "AI conversation error");
            return reply.code(500).send({
                success: false,
                error: err.message || "Internal server error",
            });
        }
    });
    /**
     * POST /api/v1/messages/classify-intent
     * Classify intent of incoming LinkedIn message reply using Groq.
     * Matches v1 classifyMessageIntent function endpoint.
     */
    fastify.post("/api/v1/messages/classify-intent", async (request, reply) => {
        const body = z
            .object({
            message_id: z.string().min(1),
            message: z.string().optional(),
            sender_name: z.string().optional(),
        })
            .parse(request.body);
        // If message_id is provided but message content is not,
        // attempt to look up from DB (v1 behavior: fetch from messages collection)
        let messageText = body.message;
        let senderName = body.sender_name || "Unknown";
        // Only a message of the caller's workspace is read or overwritten: the id alone used to be enough to read another workspace's
        // message (through its classification) and to overwrite its intent, which the inbox and the bots read.
        const workspaceId = request.workspace?.id;
        if (!messageText && body.message_id) {
            // Look up message from messages table
            let msgRow = null;
            try {
                msgRow = await queryOne("SELECT content, sender_name FROM messages WHERE id = ? AND workspace_id = ? LIMIT 1", [body.message_id, workspaceId]);
            }
            catch (lookupErr) {
                fastify.log.warn({ err: lookupErr, message_id: body.message_id }, "Failed to look up message for classification");
            }
            if (!msgRow) {
                return reply.code(404).send(notFoundBody("message"));
            }
            messageText = msgRow.content || "";
            senderName = msgRow.sender_name || senderName;
        }
        if (!messageText) {
            return reply.code(400).send({
                success: false,
                error: "message or message_id is required",
            });
        }
        try {
            const result = await classifyMessageIntent({
                message: messageText,
                sender_name: senderName,
            });
            // Update message record with classification (v1 behavior)
            if (body.message_id) {
                try {
                    await execute(`UPDATE messages SET
               intent_classified = 1,
               intent = ?,
               intent_confidence = ?,
               intent_key_phrases = ?,
               intent_recommended_action = ?,
               intent_classified_at = ?
             WHERE id = ? AND workspace_id = ?`, [
                        result.intent,
                        result.confidence,
                        JSON.stringify(result.key_phrases),
                        result.recommended_action,
                        new Date(),
                        body.message_id,
                        workspaceId,
                    ]);
                }
                catch (updateErr) {
                    fastify.log.warn({ err: updateErr, message_id: body.message_id }, "Failed to update message with classification");
                }
            }
            return reply.send({
                success: true,
                intent: result.intent,
                confidence: result.confidence,
                key_phrases: result.key_phrases,
                recommended_action: result.recommended_action,
                reasoning: result.reasoning,
            });
        }
        catch (err) {
            const message = err instanceof Error ? err.message : "Classification failed";
            return reply.code(500).send({ success: false, error: message });
        }
    });
};
export default messagesRoutes;
