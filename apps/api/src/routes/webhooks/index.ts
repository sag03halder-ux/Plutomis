import { handleUnipileWebhook } from "../../services/unipile-webhook.service.js";
import { handleChatWebhook } from "../../services/chat-webhook.service.js";
import { handleRelationWebhook } from "../../services/relation-webhook.service.js";
import { verifyUnipileWebhookSecret, warnIfWebhookSecretMissing } from "../../lib/webhook-secret.js";
import emailCompliancePublicRoutes from "../email-compliance/public.js";
const webhookRoutes = async (fastify) => {
    fastify.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
        req.rawBody = body;
        try {
            const json = JSON.parse(body.toString("utf8"));
            done(null, json);
        }
        catch (err) {
            done(err, undefined);
        }
    });
    // The Unipile webhooks stay open until UNIPILE_WEBHOOK_SECRET is set: say so loudly, once, in production.
    fastify.addHook("onReady", async () => {
        warnIfWebhookSecretMissing(fastify.log);
    });
    fastify.post("/api/v1/webhooks/unipile", { preHandler: verifyUnipileWebhookSecret }, async (request, reply) => {
        try {
            const result = await handleUnipileWebhook(fastify.db, request.body, fastify.log);
            return reply.send(result);
        }
        catch (err) {
            fastify.log.error({ err }, "Unipile webhook failed");
            return reply.code(500).send({
                error: err instanceof Error ? err.message : String(err),
            });
        }
    });
    fastify.post("/api/v1/webhooks/unipile/chat", { preHandler: verifyUnipileWebhookSecret }, async (request, reply) => {
        try {
            const result = await handleChatWebhook(fastify.db, request.body, fastify.log);
            return reply.send(result);
        }
        catch (err) {
            fastify.log.error({ err }, "Chat webhook failed");
            return reply.code(500).send({
                error: err instanceof Error ? err.message : String(err),
            });
        }
    });
    fastify.post("/api/v1/webhooks/unipile/relation", { preHandler: verifyUnipileWebhookSecret }, async (request, reply) => {
        try {
            const result = await handleRelationWebhook(fastify.db, request.body, fastify.log);
            return reply.send(result);
        }
        catch (err) {
            fastify.log.error({ err }, "Relation webhook failed");
            return reply.code(500).send({
                error: err instanceof Error ? err.message : String(err),
            });
        }
    });
    // Retired. Nothing sends to this URL: outgoing email goes through the customer's own SMTP account (nodemailer), there is no
    // SendGrid/Mailgun/Postmark integration and no sender is configured with this address, and replies are read over IMAP. The old
    // handler took any unauthenticated POST, trusted a `_headers` object from the body for its signature check (and skipped the check
    // when no secret was set), matched leads by email across ALL workspaces, and wrote to a column that does not exist. The route stays
    // so an old caller gets a clear answer instead of a silent 404; it reads nothing and writes nothing.
    fastify.post("/api/v1/webhooks/email", async (_request, reply) => {
        return reply.code(410).send({ success: false, error: "This webhook has been retired. Email events are no longer accepted here." });
    });
    // Public unsubscribe page and RFC 8058 one-click endpoint (consent ledger, migration 221): public like the webhooks, so it is registered here.
    await fastify.register(emailCompliancePublicRoutes);
};
export default webhookRoutes;
