/**
 * Unified email inbox API. Every route is behind authenticate + verifyWorkspaceAccess (workspace from x-workspace-id). Errors are
 * `{ success:false, error:{ code, message } }` (400 adds `violations[]`); a thread, account, draft, queued send or attachment that is
 * missing, in another workspace or in a mailbox the caller may not open is the same 404. Who sees what: services/inbox/email/access.ts.
 *
 *   GET    /api/v1/inbox/email/accounts                      accounts the caller can open, with shared / enabled / scope
 *   PATCH  /api/v1/inbox/email/accounts/:id                  { shared?, enabled?, scope? } owner of the account, admin, owner
 *   POST   /api/v1/inbox/email/accounts/:id/sync             { days? } read the last N days now
 *   GET    /api/v1/inbox/email/counts                        { inbox_unread, inbox, starred, snoozed, assigned_to_me, drafts }
 *   GET    /api/v1/inbox/email/threads                       folder, email_account_id, assignee, unread, linked, lead_id, person_id, q, cursor, limit
 *   GET    /api/v1/inbox/email/threads/:id                   thread, messages (sanitised), participants, drafts, state
 *   POST   /api/v1/inbox/email/threads/bulk                  { ids (max 100), action: read|unread|archive|unarchive|star|unstar|snooze|unsnooze, until? }
 *   POST   /api/v1/inbox/email/threads/:id/read|archive|star|snooze|assign|link
 *   GET    /api/v1/inbox/email/threads/:id/person-row        the Outreach row of the linked lead or person (opens the lead modal)
 *   POST   /api/v1/inbox/email/threads/:id/reply|forward     202 { outbox } queued for the undo window
 *   GET    /api/v1/inbox/email/threads/:id/ai/summary         AI summary (who wants what, promised, open questions, next step), cached per last message
 *   POST   /api/v1/inbox/email/threads/:id/ai/suggestions     three reply drafts, `ai: true, sent: false`, never sent
 *   POST   /api/v1/inbox/email/threads/:id/ai/reply           { instruction? } one longer draft, `ai: true, sent: false`, never sent
 *   POST   /api/v1/inbox/email/compose                       202 { outbox }
 *   GET    /api/v1/inbox/email/outbox/:id                    status of a queued send;  POST .../undo cancels it
 *   GET    /api/v1/inbox/email/drafts, PUT/DELETE /drafts/:id   autosave
 *   GET    /api/v1/inbox/email/attachments/:id               info;  GET .../download streams the file
 *   POST   /api/v1/webhooks/unipile/email                    Unipile email events (shared secret like the other Unipile webhooks)
 */
import { Readable } from "node:stream";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, parseWithViolations } from "../../lib/limits-zod.js";
import { verifyUnipileWebhookSecret } from "../../lib/webhook-secret.js";
import {
    accountPatchBody, archiveBody, assignBody, bulkBody, composeBody, draftBody, draftsQuery, forwardBody, linkBody, listThreadsQuery, readBody, replyBody, snoozeBody, starBody, syncBody,
} from "../../lib/email-inbox.js";
import { EmailInboxError, notFound, type EmailCtx } from "../../services/inbox/email/access.js";
import { getFile, openFileStream, maxImportBytes } from "../../services/files.service.js";
import { emailProviders } from "../../services/inbox/email/providers/index.js";
import { dispatchOutbox, getOutbox, queueSend, undoSend } from "../../services/inbox/email/send.service.js";
import { handleUnipileEmailEvent, syncAccount } from "../../services/inbox/email/sync.service.js";
import {
    assignThread, deleteDraft, getThread, linkThread, listDrafts, listInboxAccounts, listThreads, markThreads, outreachRowForThread, saveDraft, shapeAttachment, threadCounts, updateInboxAccount, visibleAttachment,
} from "../../services/inbox/email/threads.service.js";
import { queryOne } from "@plutomis/db";
import { z } from "zod";
import { getEmailSummary, suggestEmailReplies, writeEmailReply } from "../../services/inbox/email/email-ai.service.js";
import { INSTRUCTION_MAX_CHARS } from "../../lib/email-ai.js";

const B = "/api/v1/inbox/email";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function emailCtx(request: any): EmailCtx {
    return { workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log, r2: request.server?.r2, queues: request.server?.queues };
}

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

const inboxEmailRoutes = async (fastify: any) => {
    // DELETE and POST requests from fetch clients often carry a JSON content type with no body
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

    // Unipile email events: shared secret like the other Unipile webhooks, no user session
    fastify.post("/api/v1/webhooks/unipile/email", { preHandler: verifyUnipileWebhookSecret }, async (request: any, reply: any) => {
        try {
            const result = await handleUnipileEmailEvent(request.body ?? {}, { r2: fastify.r2, log: request.log });
            return reply.send({ success: true, ...result });
        } catch (err: any) {
            request.log.error({ err: err?.message }, "Unipile email webhook failed");
            return reply.code(500).send({ error: err?.message ?? "failed" });
        }
    });

    fastify.register(async (api: any) => {
        api.addHook("preHandler", fastify.authenticate);
        api.addHook("preHandler", verifyWorkspaceAccess);

        api.get(`${B}/accounts`, handle(async (request, reply) => reply.send({ success: true, accounts: await listInboxAccounts(emailCtx(request)) })));
        api.patch(`${B}/accounts/:id`, handle(async (request, reply) => {
            const body = parseWithViolations(accountPatchBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, account: await updateInboxAccount(emailCtx(request), request.params.id, body) });
        }));
        api.post(`${B}/accounts/:id/sync`, handle(async (request, reply) => {
            const body = parseWithViolations(syncBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, ...(await syncAccount(emailCtx(request), request.params.id, body.days)) });
        }));

        api.get(`${B}/counts`, handle(async (request, reply) => reply.send({ success: true, counts: await threadCounts(emailCtx(request)) })));
        api.get(`${B}/threads`, handle(async (request, reply) => {
            const q = parseWithViolations(listThreadsQuery, request.query ?? {}, reply);
            if (!q) return;
            return reply.send({ success: true, ...(await listThreads(emailCtx(request), q)) });
        }));
        api.post(`${B}/threads/bulk`, handle(async (request, reply) => {
            const body = parseWithViolations(bulkBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, ...(await markThreads(emailCtx(request), body.ids, body.action, body.until)) });
        }));
        api.get(`${B}/threads/:id`, handle(async (request, reply) => reply.send({ success: true, ...(await getThread(emailCtx(request), request.params.id)) })));
        // AI helpers. Drafts only: nothing here sends. `emailAiDeps` is a test seam (a fake model); production uses the default model client.
        const aiDeps = (request: any) => request.server?.emailAiDeps;
        api.get(`${B}/threads/:id/ai/summary`, handle(async (request, reply) => reply.send({ success: true, ...(await getEmailSummary(emailCtx(request), request.params.id, aiDeps(request))) })));
        api.post(`${B}/threads/:id/ai/suggestions`, handle(async (request, reply) => reply.send({ success: true, ...(await suggestEmailReplies(emailCtx(request), request.params.id, aiDeps(request))) })));
        api.post(`${B}/threads/:id/ai/reply`, handle(async (request, reply) => {
            const body = parseWithViolations(z.object({ instruction: z.string().max(INSTRUCTION_MAX_CHARS).nullish() }), request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, ...(await writeEmailReply(emailCtx(request), request.params.id, { instruction: body.instruction }, aiDeps(request))) });
        }));
        api.get(`${B}/threads/:id/person-row`, handle(async (request, reply) => reply.send({ success: true, row: await outreachRowForThread(emailCtx(request), request.params.id) })));

        const mark = (name: string, schema: any, run: (ctx: EmailCtx, id: string, body: any) => Promise<unknown>) =>
            api.post(`${B}/threads/:id/${name}`, handle(async (request: any, reply: any) => {
                const body = parseWithViolations(schema, request.body ?? {}, reply);
                if (!body) return;
                return reply.send({ success: true, ...(await run(emailCtx(request), request.params.id, body)) as object });
            }));
        mark("read", readBody, (c, id, b) => markThreads(c, [id], b.read ? "read" : "unread"));
        mark("archive", archiveBody, (c, id, b) => markThreads(c, [id], b.archived ? "archive" : "unarchive"));
        mark("star", starBody, (c, id, b) => markThreads(c, [id], b.starred ? "star" : "unstar"));
        mark("snooze", snoozeBody, (c, id, b) => markThreads(c, [id], b.until ? "snooze" : "unsnooze", b.until));
        mark("assign", assignBody, async (c, id, b) => ({ thread: await assignThread(c, id, b.user_id) }));
        mark("link", linkBody, async (c, id, b) => ({ thread: await linkThread(c, id, b) }));

        api.post(`${B}/threads/:id/reply`, handle(async (request, reply) => {
            const body = parseWithViolations(replyBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(202).send({ success: true, outbox: await queueSend(emailCtx(request), { kind: "reply", thread_id: request.params.id, ...body }) });
        }));
        api.post(`${B}/threads/:id/forward`, handle(async (request, reply) => {
            const body = parseWithViolations(forwardBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(202).send({ success: true, outbox: await queueSend(emailCtx(request), { kind: "forward", thread_id: request.params.id, ...body }) });
        }));
        api.post(`${B}/compose`, handle(async (request, reply) => {
            const body = parseWithViolations(composeBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.code(202).send({ success: true, outbox: await queueSend(emailCtx(request), { kind: "compose", ...body }) });
        }));
        api.get(`${B}/outbox/:id`, handle(async (request, reply) => {
            const outbox = await getOutbox(emailCtx(request), request.params.id);
            // the delayed job is the fast path; when it is late, the first poll after the window sends it
            if (outbox.status === "queued" && new Date(outbox.send_at).getTime() <= Date.now()) {
                await dispatchOutbox(request.params.id, { log: request.log, r2: fastify.r2 }).catch(() => undefined);
                return reply.send({ success: true, outbox: await getOutbox(emailCtx(request), request.params.id) });
            }
            return reply.send({ success: true, outbox });
        }));
        api.post(`${B}/outbox/:id/undo`, handle(async (request, reply) => reply.send({ success: true, outbox: await undoSend(emailCtx(request), request.params.id) })));

        api.get(`${B}/drafts`, handle(async (request, reply) => {
            const q = parseWithViolations(draftsQuery, request.query ?? {}, reply);
            if (!q) return;
            return reply.send({ success: true, drafts: await listDrafts(emailCtx(request), q) });
        }));
        api.put(`${B}/drafts/:id`, handle(async (request, reply) => {
            if (!UUID.test(request.params.id)) throw notFound("Draft");
            const body = parseWithViolations(draftBody, request.body ?? {}, reply);
            if (!body) return;
            return reply.send({ success: true, draft: await saveDraft(emailCtx(request), request.params.id, body) });
        }));
        api.delete(`${B}/drafts/:id`, handle(async (request, reply) => {
            await deleteDraft(emailCtx(request), request.params.id);
            return reply.send({ success: true });
        }));

        api.get(`${B}/attachments/:id`, handle(async (request, reply) => {
            const { attachment } = await visibleAttachment(emailCtx(request), request.params.id);
            return reply.send({ success: true, attachment: { ...shapeAttachment(attachment), download_path: attachment.status === "blocked" ? null : `${B}/attachments/${attachment.id}/download` } });
        }));
        api.get(`${B}/attachments/:id/download`, handle(async (request, reply) => {
            const ctx = emailCtx(request);
            const { attachment, thread } = await visibleAttachment(ctx, request.params.id);
            const safeName = String(attachment.name).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
            const headers = (mime: string | null, size?: number) => {
                reply
                    .header("Content-Type", mime || "application/octet-stream")
                    .header("Content-Disposition", `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`)
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "sandbox")
                    .header("Cache-Control", "private, no-store");
                if (size !== undefined) reply.header("Content-Length", String(size));
            };
            if (attachment.status === "stored" && attachment.file_id) {
                const file = await getFile(ctx.workspaceId, attachment.file_id);
                if (!file) throw notFound("Attachment");
                const upstream = await openFileStream({ r2: fastify.r2, log: request.log }, file);
                headers(file.mime, Number(file.size_bytes));
                return reply.send(Readable.fromWeb(upstream.body as any));
            }
            if (attachment.status === "provider" && attachment.provider_ref) {
                if (Number(attachment.size_bytes) > maxImportBytes()) throw new EmailInboxError(413, "too_large", "This attachment is larger than the download limit. Open it in the mail account instead.");
                const msg = (await queryOne(`SELECT provider_id FROM email_messages WHERE id = ? AND workspace_id = ?`, [attachment.message_id, ctx.workspaceId])) as any;
                const acc = (await queryOne(`SELECT external_account_id FROM email_inbox_accounts WHERE workspace_id = ? AND email_account_id = ?`, [ctx.workspaceId, thread.email_account_id])) as any;
                if (!msg?.provider_id || !acc?.external_account_id) throw new EmailInboxError(409, "unavailable", "The provider no longer has this attachment");
                const got = await emailProviders().unipile.attachment(acc.external_account_id, msg.provider_id, attachment.provider_ref);
                if (got.bytes.length > maxImportBytes()) throw new EmailInboxError(413, "too_large", "This attachment is larger than the download limit.");
                headers(attachment.mime ?? got.mime, got.bytes.length);
                return reply.send(got.bytes);
            }
            throw new EmailInboxError(409, "blocked", `This attachment was not stored (${attachment.blocked_reason ?? "blocked"}).`);
        }));
    });
};

export default inboxEmailRoutes;
