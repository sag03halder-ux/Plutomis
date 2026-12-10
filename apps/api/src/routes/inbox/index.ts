/**
 * The unified inbox API (docs/agentic/design/inbox-redesign.md section 12), shared by the web app and the mobile app. Every route is behind
 * authenticate + verifyWorkspaceAccess (workspace from x-workspace-id). Errors are `{ success:false, error:{ code, message } }`, a 400 adds
 * `violations[]`, and a conversation that is missing, in another workspace or in a mailbox the caller may not open is the same 404.
 *
 *   GET   /api/v1/inbox/conversations?view=&channel=&campaign_id=&account_id=&assigned=me&hot=1&q=&cursor=&limit=
 *            { items[], next_cursor, counts: { needs_reply, bot_drafts, waiting, snoozed, done, all } }   50 per page, cursor paginated
 *   PATCH /api/v1/inbox/conversations/:id/state     { read?, archived?, snoozed_until?, assigned_to?, pinned? }   our state only, nothing is sent
 *   POST  /api/v1/inbox/conversations/state         { ids (max 200), read?, archived?, snoozed_until?, assigned_to?, pinned? }  -> { updated[], skipped[] }
 *   GET   /api/v1/inbox/conversations/:id/summary   AI summary, cached per last message id, marked `ai: true`
 *   POST  /api/v1/inbox/conversations/:id/suggestions   three reply drafts, marked `ai: true, sent: false`, never sent
 *            LinkedIn chats are read with the lead's OWN account only; 422 `no_account` | `account_removed` | `account_needs_reconnect` say what to fix
 * Ids are `li:<LinkedIn chat id>` or `em:<email thread id>` (URL encode the colon in a path).
 */
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { parseWithViolations, violationBody } from "../../lib/limits-zod.js";
import { EmailInboxError, type EmailCtx } from "../../services/inbox/email/access.js";
import { bulkState, bulkStateBody, listConversations, listQuery, patchState, statePatch } from "../../services/inbox/inbox-conversations.service.js";
import { getSummary, suggestReplies } from "../../services/inbox/inbox-ai.service.js";
import { getEmailSummary, suggestEmailReplies } from "../../services/inbox/email/email-ai.service.js";
import { parseKey } from "../../services/inbox/inbox-conversations.service.js";
import { COMMUNITY_LIMITS } from "../../lib/edition.js";

const B = "/api/v1/inbox/conversations";

const ctxOf = (request: any): EmailCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });

function sendError(reply: any, err: EmailInboxError) {
    if (err.status === 400 && (err.extra as any)?.violations) return reply.code(400).send(violationBody((err.extra as any).violations));
    return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message, ...err.extra } });
}
const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
    try {
        return await fn(request, reply);
    } catch (err) {
        if (err instanceof EmailInboxError) return sendError(reply, err);
        throw err;
    }
};

const inboxRoutes = async (fastify: any) => {
    // POST and PATCH from fetch clients often carry a JSON content type with no body
    fastify.removeContentTypeParser("application/json");
    fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_request: any, body: string, done: any) => {
        if (body === "" || body === undefined) return done(null, undefined);
        try {
            done(null, JSON.parse(body));
        } catch (err: any) {
            err.statusCode = 400;
            done(err, undefined);
        }
    });
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get(B, handle(async (request, reply) => {
        const q = parseWithViolations(listQuery, request.query ?? {}, reply);
        if (!q) return;
        return reply.send({ success: true, ...(await listConversations(ctxOf(request), q)) });
    }));

    // registered before the `:id` routes so "state" is never read as an id
    fastify.post(`${B}/state`, handle(async (request, reply) => {
        const body = parseWithViolations(bulkStateBody, request.body ?? {}, reply);
        if (!body) return;
        return reply.send({ success: true, ...(await bulkState(ctxOf(request), body)) });
    }));

    fastify.patch(`${B}/:id/state`, handle(async (request, reply) => {
        const body = parseWithViolations(statePatch, request.body ?? {}, reply);
        if (!body) return;
        return reply.send({ success: true, ...(await patchState(ctxOf(request), String(request.params.id), body)) });
    }));

    // an email conversation (`em:<thread id>`) goes to the email helpers (thread context, Business Profile, SOP, red lines); a LinkedIn chat keeps its own
    const emailThreadOf = (id: string) => {
        const k = parseKey(id);
        return k?.kind === "em" ? k.ref : null;
    };
    const aiDeps = (request: any) => request.server?.emailAiDeps;
    fastify.get(`${B}/:id/summary`, handle(async (request, reply) => {
        const id = String(request.params.id);
        const thread = emailThreadOf(id);
        return reply.send({ success: true, ...(thread ? await getEmailSummary(ctxOf(request), thread, aiDeps(request)) : await getSummary(ctxOf(request), id)) });
    }));

    fastify.post(`${B}/:id/suggestions`, handle(async (request, reply) => {
        const id = String(request.params.id);
        const thread = emailThreadOf(id);
        // Plutomis Community: a fixed number of AI reply drafts per conversation (lib/edition.ts).
        const limit = COMMUNITY_LIMITS.inboxAiDraftsPerConversation;
        const redis = (fastify as any).redis;
        if (redis) {
            const key = `community:inbox-ai-drafts:${request.workspace.id}:${id}`;
            const used = Number(await redis.get(key)) || 0;
            if (used >= limit) {
                return reply.code(429).send({ success: false, error: { code: "ai_draft_limit", message: `Plutomis Community includes ${limit} AI reply drafts per conversation, and this conversation has used them.` } });
            }
        }
        const result = thread ? await suggestEmailReplies(ctxOf(request), thread, aiDeps(request)) : await suggestReplies(ctxOf(request), id);
        // only a draft that was made counts toward the limit
        if (redis) await redis.incr(`community:inbox-ai-drafts:${request.workspace.id}:${id}`);
        return reply.send({ success: true, ...result });
    }));
};

export default inboxRoutes;
