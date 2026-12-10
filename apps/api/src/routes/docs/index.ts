/**
 * /api/v1/docs/*: the Docs workspace feature (migration 40). All logic lives in services/docs.service.ts; this file
 * parses input (400 with violations[]), maps DocsError to its status and sends the workspace and user of the
 * verified request into the service. Ids in the URL are always looked up within that workspace, so a foreign id
 * answers the same 404 as a missing one.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { issueLiveTicket, liveStats } from "../../services/docs-live/index.js";
import {
    DocsError, acceptSuggestion, createDoc, createFolder, createSuggestion, deleteDoc, deleteFolder, duplicateDoc, exportMarkdown, getDoc,
    getVersion, listSuggestions, listTree, listVersions, patchMeta, rejectSuggestion, restoreVersion, saveDoc, saveVersion, searchMentionTargets,
    setArchived, updateFolder, type DocActor,
} from "../../services/docs.service.js";

const id = z.string().min(1).max(64);
const emoji = z.string().max(16).nullable();
const visibility = z.enum(["workspace", "private"]);

const createBody = z.object({
    title: z.string().max(255).optional(),
    icon: emoji.optional(),
    folder_id: id.nullable().optional(),
    markdown: z.string().max(200_000).optional(),
    visibility: visibility.optional(),
}).strict();
const saveBody = z.object({
    version: z.number().int().min(1),
    content_json: z.unknown().optional(),
    title: z.string().max(255).optional(),
}).strict();
const metaBody = z.object({
    title: z.string().max(255).optional(),
    icon: emoji.optional(),
    folder_id: id.nullable().optional(),
    position: z.number().int().min(0).max(2_000_000_000).optional(),
    visibility: visibility.optional(),
    agent_visible: z.boolean().optional(),
}).strict();
const archiveBody = z.object({ archived: z.boolean() }).strict();
const versionBody = z.object({ summary: z.string().max(255).nullable().optional() }).strict();
const restoreBody = z.object({ version: z.number().int().min(1) }).strict();
const suggestionBody = z.object({
    mode: z.enum(["replace_all", "replace_blocks"]),
    from_block: z.number().int().min(0).nullable().optional(),
    to_block: z.number().int().min(0).nullable().optional(),
    markdown: z.string().max(60_000),
    summary: z.string().max(500).nullable().optional(),
    base_hash: z.string().length(64).optional(),
}).strict();
const folderBody = z.object({ name: z.string().trim().min(1).max(255), parent_id: id.nullable().optional() }).strict();
const folderPatch = z.object({ name: z.string().trim().min(1).max(255).optional(), parent_id: id.nullable().optional(), position: z.number().int().min(0).max(2_000_000_000).optional() }).strict();
const treeQuery = z.object({ include_archived: z.enum(["0", "1", "true", "false"]).optional() });
const statusQuery = z.object({ status: z.enum(["open", "accepted", "rejected", "stale"]).optional() });
const mentionQuery = z.object({ q: z.string().max(80).default("") });

const docsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    hideForeignReferencesOnRoutes(fastify);

    const ctx = (request): { ws: string; actor: DocActor } => ({ ws: request.workspace.id, actor: { userId: request.auth.userId, role: request.workspace.role } });

    /** Runs `fn`, answers DocsError with its status and body, everything else with the shared error handler. */
    const handle = (fn: (request, reply, c: ReturnType<typeof ctx>) => Promise<unknown>) => async (request, reply) => {
        try {
            return await fn(request, reply, ctx(request));
        } catch (err) {
            if (err instanceof DocsError) {
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
            }
            throw err;
        }
    };
    const body = (schema, request, reply) => parseWithViolations(schema, request.body ?? {}, reply);
    const params = (request, reply, keys: string[]) => parseWithViolations(z.object(Object.fromEntries(keys.map((k) => [k, id]))), request.params, reply);

    // ----- tree and folders
    fastify.get("/api/v1/docs/tree", handle(async (request, reply, { ws, actor }) => {
        const q = parseWithViolations(treeQuery, request.query, reply);
        if (!q) return;
        return reply.send({ success: true, ...(await listTree(ws, actor.userId, { includeArchived: q.include_archived === "1" || q.include_archived === "true" })) });
    }));

    fastify.get("/api/v1/docs/mentions", handle(async (request, reply, { ws, actor }) => {
        const q = parseWithViolations(mentionQuery, request.query, reply);
        if (!q) return;
        return reply.send({ success: true, items: await searchMentionTargets(ws, actor, q.q) });
    }));

    fastify.post("/api/v1/docs/folders", handle(async (request, reply, { ws, actor }) => {
        const b = body(folderBody, request, reply);
        if (!b) return;
        return reply.code(201).send({ success: true, folder: await createFolder(ws, actor, b) });
    }));
    fastify.patch("/api/v1/docs/folders/:folderId", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["folderId"]);
        const b = p && body(folderPatch, request, reply);
        if (!p || !b) return;
        return reply.send({ success: true, ...(await updateFolder(ws, actor, p.folderId, b)) });
    }));
    fastify.delete("/api/v1/docs/folders/:folderId", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["folderId"]);
        if (!p) return;
        return reply.send({ success: true, ...(await deleteFolder(ws, actor, p.folderId)) });
    }));

    // Live editing numbers for operators: rooms, connections, process memory and the limits. The figures are for the whole api-server
    // process, not for the workspace, so only an owner or admin of the workspace in the request may read them.
    fastify.get("/api/v1/docs/live/stats", handle(async (request, reply, { actor }) => {
        if (actor.role !== "owner" && actor.role !== "admin") {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Only a workspace owner or admin can read live editing stats" } });
        }
        return reply.send({ success: true, ...liveStats() });
    }));

    // ----- docs
    fastify.post("/api/v1/docs", handle(async (request, reply, { ws, actor }) => {
        const b = body(createBody, request, reply);
        if (!b) return;
        return reply.code(201).send({ success: true, doc: await createDoc(ws, actor, b, request.log) });
    }));
    fastify.get("/api/v1/docs/:id", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        if (!p) return;
        return reply.send({ success: true, ...(await getDoc(ws, actor, p.id)) });
    }));
    // Save. The body carries the version the editor started from; a stale one answers 409 with the current doc.
    fastify.put("/api/v1/docs/:id", { bodyLimit: 4 * 1024 * 1024 }, handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        const b = p && body(saveBody, request, reply);
        if (!p || !b) return;
        return reply.send({ success: true, ...(await saveDoc(ws, actor, p.id, { version: b.version, content_json: b.content_json, title: b.title }, request.log)) });
    }));
    fastify.patch("/api/v1/docs/:id", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        const b = p && body(metaBody, request, reply);
        if (!p || !b) return;
        return reply.send({ success: true, ...(await patchMeta(ws, actor, p.id, b)) });
    }));
    fastify.post("/api/v1/docs/:id/archive", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        const b = p && body(archiveBody, request, reply);
        if (!p || !b) return;
        return reply.send({ success: true, ...(await setArchived(ws, actor, p.id, b.archived)) });
    }));
    fastify.delete("/api/v1/docs/:id", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        if (!p) return;
        return reply.send({ success: true, ...(await deleteDoc(ws, actor, p.id, request.log)) });
    }));
    fastify.post("/api/v1/docs/:id/duplicate", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        if (!p) return;
        return reply.code(201).send({ success: true, doc: await duplicateDoc(ws, actor, p.id, request.log) });
    }));
    fastify.get("/api/v1/docs/:id/export", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        if (!p) return;
        const out = await exportMarkdown(ws, actor, p.id);
        return reply
            .header("Content-Type", "text/markdown; charset=utf-8")
            .header("Content-Disposition", `attachment; filename="${out.filename}"`)
            .send(out.markdown);
    }));

    // Live editing: a one-use ticket for the WebSocket (see services/docs-live). `{ enabled: false }` means "use the autosave editor".
    fastify.post("/api/v1/docs/:id/live-ticket", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        if (!p) return;
        return reply.send({ success: true, ...(await issueLiveTicket(ws, actor.userId, request.auth.sessionId, p.id)) });
    }));

    // ----- versions
    fastify.get("/api/v1/docs/:id/versions", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        if (!p) return;
        return reply.send({ success: true, versions: await listVersions(ws, actor, p.id) });
    }));
    fastify.post("/api/v1/docs/:id/versions", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        const b = p && body(versionBody, request, reply);
        if (!p || !b) return;
        return reply.code(201).send({ success: true, version: await saveVersion(ws, actor, p.id, b.summary ?? null) });
    }));
    fastify.get("/api/v1/docs/:id/versions/:versionId", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id", "versionId"]);
        if (!p) return;
        return reply.send({ success: true, version: await getVersion(ws, actor, p.id, p.versionId) });
    }));
    fastify.post("/api/v1/docs/:id/versions/:versionId/restore", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id", "versionId"]);
        const b = p && body(restoreBody, request, reply);
        if (!p || !b) return;
        return reply.send({ success: true, ...(await restoreVersion(ws, actor, p.id, p.versionId, b.version, request.log)) });
    }));

    // ----- suggestions
    fastify.get("/api/v1/docs/:id/suggestions", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        const q = p && parseWithViolations(statusQuery, request.query, reply);
        if (!p || !q) return;
        return reply.send({ success: true, suggestions: await listSuggestions(ws, actor, p.id, q.status) });
    }));
    fastify.post("/api/v1/docs/:id/suggestions", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id"]);
        const b = p && body(suggestionBody, request, reply);
        if (!p || !b) return;
        return reply.code(201).send({ success: true, suggestion: await createSuggestion(ws, actor, p.id, b, { type: "user", id: actor.userId }, request.log) });
    }));
    fastify.post("/api/v1/docs/:id/suggestions/:suggestionId/accept", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id", "suggestionId"]);
        if (!p) return;
        return reply.send({ success: true, ...(await acceptSuggestion(ws, actor, p.id, p.suggestionId, request.log)) });
    }));
    fastify.post("/api/v1/docs/:id/suggestions/:suggestionId/reject", handle(async (request, reply, { ws, actor }) => {
        const p = params(request, reply, ["id", "suggestionId"]);
        if (!p) return;
        return reply.send({ success: true, ...(await rejectSuggestion(ws, actor, p.id, p.suggestionId)) });
    }));
};

export default docsRoutes;
