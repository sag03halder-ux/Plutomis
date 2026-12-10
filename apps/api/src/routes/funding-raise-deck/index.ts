/**
 * The Raise pitch deck (migration 115). Behind authenticate + verifyWorkspaceAccess + the FUNDING_SUITE flag (off: 404 as if the routes did not exist).
 * The workspace comes from the verified request, never from the body, query or path. Nothing here sends anything.
 *
 *   GET    /api/v1/funding/raise/deck                     { deck | null, links[], limits }
 *   POST   /api/v1/funding/raise/deck                     multipart, one file (pdf or pptx): upload, or replace the current deck     member and up
 *   DELETE /api/v1/funding/raise/deck                     removes the deck and revokes every link                                    member and up
 *   GET    /api/v1/funding/raise/deck/file?disposition=   the founder's own preview and download (authenticated proxy of the bytes)
 *   POST   /api/v1/funding/raise/deck/links { label?, expires_in_days? }   a new share link                                          member and up
 *   POST   /api/v1/funding/raise/deck/links/:id/revoke                                                                               member and up
 *   POST   /api/v1/funding/raise/targets/:id/deck-link    the link for one pipeline target (reuses its active link)                  member and up
 *
 * Public (no login, strict rate limit, every bad, revoked or expired token is the same 404; the flag is checked for the link's workspace):
 *   GET /api/v1/public/raise-deck/:token                  { name, kind, size_bytes, previewable }   (does not count as a view)
 *   GET /api/v1/public/raise-deck/:token/file?download=1  the deck (PDF inline, PowerPoint as a download); counts one view
 */
import { Readable } from "node:stream";
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, type CrmContext } from "../../services/crm/common.js";
import { fundingSuiteEnabled } from "../../services/funding-raise/flag.js";
import { FilesError, maxUploadBytes, openFileStream } from "../../services/files.service.js";
import { LIMITS } from "@plutomis/shared-constants";
import { MAX_EXPIRY_DAYS, createLink, deckLimits, deleteDeck, getDeck, linkForTarget, listLinks, openDeck, publicMeta, putDeck, recordView, resolveToken, revokeLink } from "../../services/funding-raise/deck.service.js";

const id = z.string().min(1).max(64);
export const linkBody = z
    .object({
        label: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(120).nullable().optional()),
        expires_in_days: z.number().finite().int().min(1).max(MAX_EXPIRY_DAYS).nullable().optional(),
    })
    .strict();
const dispositionQuery = z.object({ disposition: z.enum(["inline", "attachment"]).optional() }).strict();

const safeName = (n: string) => n.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
const notFoundBody = { success: false, error: { code: "not_found", message: "This link is not valid" } };

export default async function fundingRaiseDeckRoutes(fastify: any) {
    const B = "/api/v1/funding/raise";
    const filesCtx = () => ({ r2: fastify.r2, queues: null, log: fastify.log });

    // ---------------------------------------------------------------- the founder's side
    await fastify.register(async (api: any) => {
        api.addHook("preHandler", fastify.authenticate);
        api.addHook("preHandler", verifyWorkspaceAccess);
        api.addHook("preHandler", async (request: any, reply: any) => {
            if (reply.sent) return;
            if (!fundingSuiteEnabled(request.workspace?.id)) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
        });
        const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
        const fail = (reply: any, err: any) => {
            if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message, ...(err.extra ?? {}) } });
            if (err instanceof FilesError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        };
        const run = (fn: (ctx: CrmContext, request: any, reply: any) => Promise<unknown>, status = 200) => async (request: any, reply: any) => {
            try {
                return reply.code(status).send({ success: true, data: await fn(ctxOf(request), request, reply) });
            } catch (err) {
                return fail(reply, err);
            }
        };

        api.get(`${B}/deck`, run(async (ctx) => ({ deck: await getDeck(ctx), links: await listLinks(ctx), limits: deckLimits() })));

        api.post(`${B}/deck`, async (request: any, reply: any) => {
            const ctx = ctxOf(request);
            if (ctx.role === "viewer") return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Your role can view the deck but not change it" } });
            if (!request.isMultipart?.()) return reply.code(415).send({ success: false, error: { code: "unsupported_type", message: "Send the file as multipart/form-data" } });
            try {
                const part = await request.file({ limits: { fileSize: maxUploadBytes() + 1, files: 1, fields: 3 } });
                if (!part) return reply.code(400).send({ success: false, error: { code: "invalid_request", message: "No file in the request" } });
                let bytes: Buffer;
                try {
                    bytes = await part.toBuffer();
                } catch (err: any) {
                    if (err?.code === "FST_REQ_FILE_TOO_LARGE") throw new CrmError(413, "too_large", `The deck is larger than ${LIMITS["files.max_upload_mb"].max} MB`);
                    throw err;
                }
                if (part.file?.truncated) throw new CrmError(413, "too_large", `The deck is larger than ${LIMITS["files.max_upload_mb"].max} MB`);
                const deck = await putDeck(ctx, filesCtx(), { name: part.filename ?? "deck", clientMime: part.mimetype, bytes });
                return reply.code(201).send({ success: true, data: { deck, links: await listLinks(ctx), limits: deckLimits() } });
            } catch (err) {
                return fail(reply, err);
            }
        });

        api.delete(`${B}/deck`, run(async (ctx) => deleteDeck(ctx, filesCtx())));

        api.get(`${B}/deck/file`, async (request: any, reply: any) => {
            const q = dispositionQuery.safeParse(request.query ?? {});
            if (!q.success) return reply.code(400).send(violationBody(zodViolations(q.error)));
            try {
                const { file, upstream } = await openDeck(ctxOf(request), filesCtx());
                reply
                    .header("Content-Type", file.mime)
                    .header("Content-Disposition", `${q.data.disposition ?? "attachment"}; filename="${safeName(file.name)}"; filename*=UTF-8''${encodeURIComponent(file.name)}`)
                    .header("Content-Length", String(file.size_bytes))
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Cache-Control", "private, no-store");
                return reply.send(Readable.fromWeb(upstream.body as any));
            } catch (err) {
                return fail(reply, err);
            }
        });

        api.post(`${B}/deck/links`, async (request: any, reply: any) => {
            const parsed = linkBody.safeParse(request.body ?? {});
            if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
            return run(async (ctx) => ({ link: await createLink(ctx, parsed.data) }), 201)(request, reply);
        });
        api.post(`${B}/deck/links/:id/revoke`, run(async (ctx, request) => ({ link: await revokeLink(ctx, id.parse(String(request.params.id).slice(0, 64))) })));
        api.post(`${B}/targets/:id/deck-link`, run(async (ctx, request) => linkForTarget(ctx, String(request.params.id).slice(0, 64))));
    });

    // ---------------------------------------------------------------- the investor's side (no login)
    await fastify.register(async (pub: any) => {
        const strict = { config: { rateLimit: { max: 60, timeWindow: 60 * 1000 } } };
        const lookup = async (token: unknown) => {
            const d = await resolveToken(String(token ?? ""));
            // the suite switch of the owning workspace applies here too: off means the link does not exist
            return d && fundingSuiteEnabled(d.workspace_id) ? d : null;
        };
        pub.get("/api/v1/public/raise-deck/:token", strict, async (request: any, reply: any) => {
            const d = await lookup(request.params.token);
            if (!d) return reply.code(404).header("cache-control", "no-store").send(notFoundBody);
            return reply.header("cache-control", "no-store").header("x-robots-tag", "noindex, nofollow").send({ success: true, data: publicMeta(d) });
        });
        pub.get("/api/v1/public/raise-deck/:token/file", strict, async (request: any, reply: any) => {
            const q = z.object({ download: z.enum(["0", "1"]).optional() }).safeParse(request.query ?? {});
            const d = q.success ? await lookup(request.params.token) : null;
            if (!d || !q.success) return reply.code(404).header("cache-control", "no-store").send(notFoundBody);
            try {
                const upstream = await openFileStream(filesCtx(), d.file);
                const pdf = d.file.mime === "application/pdf";
                const inline = pdf && q.data.download !== "1";
                if (request.method !== "HEAD") await recordView(d.link_id);
                reply
                    .header("Content-Type", d.file.mime)
                    .header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${safeName(d.file.name)}"; filename*=UTF-8''${encodeURIComponent(d.file.name)}`)
                    .header("Content-Length", String(d.file.size_bytes))
                    .header("X-Content-Type-Options", "nosniff")
                    .header("X-Robots-Tag", "noindex, nofollow")
                    .header("Cache-Control", "private, no-store");
                return reply.send(Readable.fromWeb(upstream.body as any));
            } catch (err) {
                if (err instanceof FilesError) return reply.code(503).send({ success: false, error: { code: "unavailable", message: "The deck could not be opened right now" } });
                throw err;
            }
        });
    });

}
