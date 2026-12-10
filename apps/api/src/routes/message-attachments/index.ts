/**
 * Attachments of outgoing messages: what the editors need to show the controls and to check a list before saving.
 * Behind authenticate + verifyWorkspaceAccess; the workspace always comes from the verified request.
 *
 *   GET  /api/v1/message-attachments/config                  { limits, pitch_deck: { available, name, mime, size_bytes } }
 *   POST /api/v1/message-attachments/check { channel, attachments }   the list as the server would store it (name, type and size read from Files),
 *                                                            or 400 naming what is wrong (foreign or missing file, type, count, size)
 * Nothing here sends anything.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { attachmentLimits, AttachmentError } from "../../lib/message-attachments.js";
import { currentDeck } from "../../services/funding-raise/deck.service.js";
import { fundingSuiteEnabled } from "../../services/funding-raise/flag.js";
import { validateAttachmentsForSave } from "../../services/message-attachments.service.js";

const checkBody = z.object({ channel: z.enum(["email", "linkedin"]), attachments: z.array(z.any()).max(10) }).strict();

export default async function messageAttachmentRoutes(fastify: any) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/message-attachments/config", async (request: any, reply: any) => {
        const ws = request.workspace.id;
        const deck = fundingSuiteEnabled(ws) ? await currentDeck(ws) : null;
        return reply.send({
            success: true,
            data: {
                limits: attachmentLimits(),
                pitch_deck: deck ? { available: true, name: deck.file.name, mime: deck.file.mime, size_bytes: Number(deck.file.size_bytes) } : { available: false },
            },
        });
    });

    fastify.post("/api/v1/message-attachments/check", async (request: any, reply: any) => {
        const parsed = checkBody.safeParse(request.body ?? {});
        if (!parsed.success) return reply.code(400).send({ success: false, error: { code: "invalid_request", message: "channel and attachments are required" } });
        try {
            const attachments = await validateAttachmentsForSave(request.workspace.id, parsed.data.attachments, parsed.data.channel);
            return reply.send({ success: true, data: { attachments } });
        } catch (err) {
            if (err instanceof AttachmentError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
    });
}
