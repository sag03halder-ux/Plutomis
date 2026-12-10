/**
 * Team communication under /api/v1/comms (channels, direct messages, comments on records). Logic lives in
 * services/comms.service.ts; this file only validates input and maps errors.
 *
 *   GET    /conversations?scope=mine|browse         my channels and DMs with unread counts / public channels to join
 *   GET    /unread                                  unread total for the sidebar badge
 *   POST   /conversations                           create a channel { name, topic?, visibility?, member_ids? }
 *   PATCH  /conversations/:id                       { name?, topic?, archived? } (channel owner or workspace admin)
 *   POST   /conversations/:id/join | /leave
 *   GET    /conversations/:id/members
 *   POST   /conversations/:id/members               invite { user_id }
 *   POST   /dm                                      open or create a DM { user_ids }
 *   GET    /conversations/:id/messages?before=&limit=            newest first, cursor pagination
 *   POST   /conversations/:id/messages               { body_md, thread_root_id? }
 *   GET    /conversations/:id/messages/:mid/replies?after=&limit=
 *   PATCH  /conversations/:id/messages/:mid          edit own { body_md }
 *   DELETE /conversations/:id/messages/:mid          own, or any for workspace owner/admin
 *   POST   /conversations/:id/messages/:mid/reactions   { emoji }      DELETE ...?emoji=
 *   POST   /conversations/:id/read                   { upto_seq? | message_id? } monotone
 *   GET|POST /record/:type/:id                       comments on a record (must exist in the workspace)
 *
 * Responses: { success: true, data }. Errors: { success: false, error: { code, message } }. A conversation or
 * message the caller may not see is a 404 identical to one that does not exist (hideForeignReferencesOnRoutes).
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import * as comms from "../../services/comms.service.js";
import { CommsError, type CommsContext } from "../../services/comms.service.js";

const bodySchema = z.object({ body_md: z.string().max(comms.MAX_BODY + 1000), thread_root_id: z.string().max(64).nullish() });
const createChannelSchema = z.object({
    name: z.string().max(100),
    topic: z.string().max(500).nullish(),
    visibility: z.enum(["public", "private"]).optional(),
    member_ids: z.array(z.string().min(1).max(255)).max(200).optional(),
});
const patchChannelSchema = z.object({ name: z.string().max(100).optional(), topic: z.string().max(500).nullable().optional(), archived: z.boolean().optional() });
const inviteSchema = z.object({ user_id: z.string().min(1).max(255) });
const dmSchema = z.object({ user_ids: z.array(z.string().min(1).max(255)).min(1).max(8) });
const reactionSchema = z.object({ emoji: z.string().min(1).max(16) });
const readSchema = z.object({ upto_seq: z.union([z.number(), z.string()]).optional(), message_id: z.string().max(64).optional() });
const pageQuery = z.object({ before: z.string().max(20).optional(), after: z.string().max(20).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });
const scopeQuery = z.object({ scope: z.enum(["mine", "browse"]).optional() });

function fail(reply: any, status: number, code: string, message: string) {
    return reply.code(status).send({ success: false, error: { code, message } });
}

const commsRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    hideForeignReferencesOnRoutes(fastify);

    const ctxOf = (req: any): CommsContext => ({ workspaceId: req.workspace.id, userId: req.auth.userId, role: req.workspace.role, log: req.log });

    /** Validates `schema` against `data`, runs `fn`, and turns CommsError and zod failures into JSON errors. */
    const run = async (req: any, reply: any, schemas: { body?: z.ZodTypeAny; query?: z.ZodTypeAny }, fn: (ctx: CommsContext, input: { body: any; query: any }) => Promise<unknown>) => {
        let body: any;
        let q: any;
        if (schemas.body) {
            const r = schemas.body.safeParse(req.body ?? {});
            if (!r.success) return fail(reply, 400, "bad_request", `${r.error.issues[0]?.path.join(".") || "request"}: ${r.error.issues[0]?.message}`);
            body = r.data;
        }
        if (schemas.query) {
            const r = schemas.query.safeParse(req.query ?? {});
            if (!r.success) return fail(reply, 400, "bad_request", `${r.error.issues[0]?.path.join(".") || "query"}: ${r.error.issues[0]?.message}`);
            q = r.data;
        }
        try {
            const data = await fn(ctxOf(req), { body, query: q });
            return reply.send({ success: true, data });
        } catch (err: any) {
            if (err instanceof CommsError) return fail(reply, err.status, err.code, err.message);
            if (err?.code === "ER_NO_SUCH_TABLE" && /comms_/.test(String(err.message))) {
                return fail(reply, 503, "migration_missing", "Messages need database migration 38 (comms_*).");
            }
            throw err;
        }
    };

    // ── conversations ─────────────────────────────────────────────────────────
    fastify.get("/api/v1/comms/conversations", (req: any, reply: any) =>
        run(req, reply, { query: scopeQuery }, (ctx, { query }) => comms.listConversations(ctx, { scope: query.scope })));
    fastify.get("/api/v1/comms/unread", (req: any, reply: any) =>
        run(req, reply, {}, async (ctx) => ({ unread_total: await comms.unreadTotal(ctx) })));
    fastify.post("/api/v1/comms/conversations", (req: any, reply: any) =>
        run(req, reply, { body: createChannelSchema }, (ctx, { body }) => comms.createChannel(ctx, body)));
    fastify.patch("/api/v1/comms/conversations/:id", (req: any, reply: any) =>
        run(req, reply, { body: patchChannelSchema }, (ctx, { body }) => comms.updateChannel(ctx, req.params.id, body)));
    fastify.post("/api/v1/comms/conversations/:id/join", (req: any, reply: any) =>
        run(req, reply, {}, (ctx) => comms.joinChannel(ctx, req.params.id)));
    fastify.post("/api/v1/comms/conversations/:id/leave", (req: any, reply: any) =>
        run(req, reply, {}, (ctx) => comms.leaveChannel(ctx, req.params.id)));
    fastify.get("/api/v1/comms/conversations/:id/members", (req: any, reply: any) =>
        run(req, reply, {}, async (ctx) => ({ members: await comms.listMembers(ctx, req.params.id) })));
    fastify.post("/api/v1/comms/conversations/:id/members", (req: any, reply: any) =>
        run(req, reply, { body: inviteSchema }, (ctx, { body }) => comms.inviteMember(ctx, req.params.id, body.user_id)));
    fastify.post("/api/v1/comms/dm", (req: any, reply: any) =>
        run(req, reply, { body: dmSchema }, (ctx, { body }) => comms.openDm(ctx, body.user_ids)));

    // ── messages ──────────────────────────────────────────────────────────────
    fastify.get("/api/v1/comms/conversations/:id/messages", (req: any, reply: any) =>
        run(req, reply, { query: pageQuery }, (ctx, { query }) => comms.listMessages(ctx, req.params.id, { before: query.before, limit: query.limit })));
    fastify.post("/api/v1/comms/conversations/:id/messages", (req: any, reply: any) =>
        run(req, reply, { body: bodySchema }, (ctx, { body }) => comms.postMessage(ctx, req.params.id, body)));
    fastify.get("/api/v1/comms/conversations/:id/messages/:mid/replies", (req: any, reply: any) =>
        run(req, reply, { query: pageQuery }, (ctx, { query }) => comms.listReplies(ctx, req.params.id, req.params.mid, { after: query.after, limit: query.limit })));
    fastify.patch("/api/v1/comms/conversations/:id/messages/:mid", (req: any, reply: any) =>
        run(req, reply, { body: z.object({ body_md: bodySchema.shape.body_md }) }, (ctx, { body }) => comms.editMessage(ctx, req.params.id, req.params.mid, body.body_md)));
    fastify.delete("/api/v1/comms/conversations/:id/messages/:mid", (req: any, reply: any) =>
        run(req, reply, {}, (ctx) => comms.deleteMessage(ctx, req.params.id, req.params.mid)));
    fastify.post("/api/v1/comms/conversations/:id/messages/:mid/reactions", (req: any, reply: any) =>
        run(req, reply, { body: reactionSchema }, (ctx, { body }) => comms.setReaction(ctx, req.params.id, req.params.mid, body.emoji, true)));
    fastify.delete("/api/v1/comms/conversations/:id/messages/:mid/reactions", (req: any, reply: any) =>
        run(req, reply, { query: reactionSchema }, (ctx, { query }) => comms.setReaction(ctx, req.params.id, req.params.mid, query.emoji, false)));
    fastify.post("/api/v1/comms/conversations/:id/read", (req: any, reply: any) =>
        run(req, reply, { body: readSchema }, (ctx, { body }) => comms.markRead(ctx, req.params.id, body)));

    // ── comments on records ───────────────────────────────────────────────────
    fastify.get("/api/v1/comms/record/:type/:id", (req: any, reply: any) =>
        run(req, reply, { query: pageQuery }, (ctx, { query }) => comms.listRecordComments(ctx, req.params.type, req.params.id, { before: query.before, limit: query.limit })));
    fastify.post("/api/v1/comms/record/:type/:id", (req: any, reply: any) =>
        run(req, reply, { body: bodySchema }, (ctx, { body }) => comms.postRecordComment(ctx, req.params.type, req.params.id, body)));
};

export default commsRoutes;
