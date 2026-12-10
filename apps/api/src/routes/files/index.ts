/**
 * Files (F8). Workspace from the verified request (`x-workspace-id`); every id is looked up inside that workspace, and a
 * foreign id answers the same 404 as a missing one.
 *
 *   GET    /api/v1/files/config                       -> { max_upload_mb, allowed_extensions }
 *   POST   /api/v1/files?folder_id=                   multipart (one file) -> { file }
 *   GET    /api/v1/files?folder=root|<id>&source=&q=&ids=a,b&sort=name|created|size&dir=&limit=&offset=  -> { files, total }
 *   GET    /api/v1/files/:id                          -> { file }
 *   GET    /api/v1/files/:id/url?disposition=inline|attachment  -> { url, expires_at }   (signed link, 5 minutes)
 *   GET    /api/v1/files/:id/content?disposition=     authenticated proxy of the bytes
 *   GET    /api/v1/files/:id/text?max=                -> { text, status }
 *   PATCH  /api/v1/files/:id   { name?, folder_id? }  -> { file }
 *   DELETE /api/v1/files/:id                          soft delete (uploader, owner, admin)
 *   POST   /api/v1/files/:id/reindex                  -> { file }
 *   GET    /api/v1/files/folders                      -> { folders }
 *   POST   /api/v1/files/folders   { name, parent_id? } -> { folder }
 *   PATCH  /api/v1/files/folders/:id { name?, parent_id? } -> { folder }
 *   DELETE /api/v1/files/folders/:id                  only when empty
 *
 * Errors: { success: false, error: { code, message } }. A viewer can read but not change anything.
 */
import { Readable } from "node:stream";
import { fileUsage } from "../../services/message-attachments.service.js";
import { z } from "zod";
import { LIMITS } from "@plutomis/shared-constants";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { ALLOWED_EXTENSIONS } from "../../lib/file-types.js";
import {
    FILE_SOURCES,
    FilesError,
    createFolder,
    deleteFile,
    deleteFolder,
    getFileText,
    listFiles,
    listFolders,
    maxUploadBytes,
    moveFile,
    openFileStream,
    publicFile,
    reindexFile,
    renameFile,
    requireFile,
    signedFileUrl,
    createFile,
    updateFolder,
} from "../../services/files.service.js";

const id = z.string().min(1).max(64);
const listQuery = z.object({
    folder: z.string().min(1).max(64).optional(),
    source: z.enum(FILE_SOURCES).optional(),
    q: z.string().max(100).optional(),
    ids: z.string().max(2500).optional().transform((v) => (v === undefined ? undefined : v.split(",").map((i) => i.trim()).filter(Boolean))),
    sort: z.enum(["name", "created", "size"]).optional(),
    dir: z.enum(["asc", "desc"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
const dispositionQuery = z.object({ disposition: z.enum(["inline", "attachment"]).optional() });
const textQuery = z.object({ max: z.coerce.number().int().min(1).max(200_000).optional() });
const patchFile = z.object({ name: z.string().min(1).max(255).optional(), folder_id: id.nullable().optional() }).strict();
const createFolderBody = z.object({ name: z.string().min(1).max(100), parent_id: id.nullable().optional() }).strict();
const patchFolder = z.object({ name: z.string().min(1).max(100).optional(), parent_id: id.nullable().optional() }).strict();

const fail = (reply: any, err: unknown) => {
    if (err instanceof FilesError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
    throw err;
};

const filesRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    hideForeignReferencesOnRoutes(fastify);

    const ctx = () => ({ r2: fastify.r2, queues: fastify.queues, log: fastify.log });
    const ws = (request: any): string => request.workspace.id;
    const user = (request: any): string => request.auth.userId;
    /** Viewers read only. Replies and returns false when the caller may not change things. */
    const canWrite = (request: any, reply: any) => {
        if (request.workspace?.role === "viewer") {
            reply.code(403).send({ success: false, error: { code: "forbidden", message: "Viewers cannot change files" } });
            return false;
        }
        return true;
    };

    fastify.get("/api/v1/files/config", async (_request: any, reply: any) =>
        reply.send({ success: true, max_upload_mb: LIMITS["files.max_upload_mb"].max, allowed_extensions: ALLOWED_EXTENSIONS }),
    );

    // ----- folders (registered before /:id so the static path wins) -----
    fastify.get("/api/v1/files/folders", async (request: any, reply: any) => reply.send({ success: true, folders: await listFolders(ws(request)) }));

    fastify.post("/api/v1/files/folders", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        const body = parseWithViolations(createFolderBody, request.body ?? {}, reply);
        if (!body) return;
        try {
            return reply.code(201).send({ success: true, folder: await createFolder(ws(request), user(request), body.name, body.parent_id ?? null) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.patch("/api/v1/files/folders/:id", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        const body = parseWithViolations(patchFolder, request.body ?? {}, reply);
        if (!body) return;
        try {
            const patch: { name?: string; parentId?: string | null } = {};
            if (body.name !== undefined) patch.name = body.name;
            if (body.parent_id !== undefined) patch.parentId = body.parent_id;
            return reply.send({ success: true, folder: await updateFolder(ws(request), request.params.id, patch) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.delete("/api/v1/files/folders/:id", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        try {
            await deleteFolder(ws(request), user(request), request.workspace.role, request.params.id);
            return reply.send({ success: true });
        } catch (err) {
            return fail(reply, err);
        }
    });

    // ----- files -----
    fastify.post("/api/v1/files", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        const q = parseWithViolations(z.object({ folder_id: id.optional() }), request.query ?? {}, reply);
        if (!q) return;
        if (!request.isMultipart?.()) return reply.code(415).send({ success: false, error: { code: "unsupported_type", message: "Send the file as multipart/form-data" } });
        try {
            const max = maxUploadBytes();
            const part = await request.file({ limits: { fileSize: max + 1, files: 1, fields: 5 } });
            if (!part) return reply.code(400).send({ success: false, error: { code: "invalid_request", message: "No file in the request" } });
            let bytes: Buffer;
            try {
                bytes = await part.toBuffer();
            } catch (err: any) {
                if (err?.code === "FST_REQ_FILE_TOO_LARGE") throw new FilesError(413, "too_large", `File is larger than ${LIMITS["files.max_upload_mb"].max} MB`);
                throw err;
            }
            if (part.file?.truncated) throw new FilesError(413, "too_large", `File is larger than ${LIMITS["files.max_upload_mb"].max} MB`);
            const file = await createFile(ctx(), { workspaceId: ws(request), userId: user(request), name: part.filename ?? "file", bytes, folderId: q.folder_id ?? null });
            return reply.code(201).send({ success: true, file: publicFile(file) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.get("/api/v1/files", async (request: any, reply: any) => {
        const q = parseWithViolations(listQuery, request.query ?? {}, reply);
        if (!q) return;
        const { files, total } = await listFiles({ workspaceId: ws(request), folder: q.folder, source: q.source, q: q.q, ids: q.ids, sort: q.sort, dir: q.dir, limit: q.limit, offset: q.offset });
        return reply.send({ success: true, files: files.map(publicFile), total });
    });

    fastify.get("/api/v1/files/:id", async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, file: publicFile(await requireFile(ws(request), request.params.id)) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    // Where a file is attached (templates, campaign steps, queued emails, the pitch deck): read only, for the delete confirmation. Never blocks a delete.
    fastify.get("/api/v1/files/:id/usage", async (request: any, reply: any) => {
        try {
            const file = await requireFile(ws(request), request.params.id);
            return reply.send({ success: true, usage: await fileUsage(ws(request), file.id) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.get("/api/v1/files/:id/url", async (request: any, reply: any) => {
        const q = parseWithViolations(dispositionQuery, request.query ?? {}, reply);
        if (!q) return;
        try {
            const file = await requireFile(ws(request), request.params.id);
            return reply.send({ success: true, ...signedFileUrl(ctx(), file, q.disposition ?? "attachment") });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.get("/api/v1/files/:id/content", async (request: any, reply: any) => {
        const q = parseWithViolations(dispositionQuery, request.query ?? {}, reply);
        if (!q) return;
        try {
            const file = await requireFile(ws(request), request.params.id);
            const upstream = await openFileStream(ctx(), file);
            const safe = file.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
            reply
                .header("Content-Type", file.mime)
                .header("Content-Disposition", `${q.disposition ?? "attachment"}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(file.name)}`)
                .header("Content-Length", String(file.size_bytes))
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "sandbox")
                .header("Cache-Control", "private, no-store");
            return reply.send(Readable.fromWeb(upstream.body as any));
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.get("/api/v1/files/:id/text", async (request: any, reply: any) => {
        const q = parseWithViolations(textQuery, request.query ?? {}, reply);
        if (!q) return;
        try {
            const file = await requireFile(ws(request), request.params.id);
            const text = file.extracted_text_status === "done" ? await getFileText(ws(request), file.id, q.max ?? 20_000) : null;
            return reply.send({ success: true, status: file.extracted_text_status, text: text ?? "", truncated: Boolean(text) && Number(file.text_chars ?? 0) > (text ?? "").length });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.patch("/api/v1/files/:id", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        const body = parseWithViolations(patchFile, request.body ?? {}, reply);
        if (!body) return;
        try {
            let file = await requireFile(ws(request), request.params.id);
            if (body.name !== undefined) file = await renameFile(ctx(), ws(request), user(request), file.id, body.name);
            if (body.folder_id !== undefined) file = await moveFile(ctx(), ws(request), user(request), file.id, body.folder_id);
            return reply.send({ success: true, file: publicFile(file) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.delete("/api/v1/files/:id", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        try {
            await deleteFile(ctx(), ws(request), user(request), request.workspace.role, request.params.id);
            return reply.send({ success: true });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.post("/api/v1/files/:id/reindex", async (request: any, reply: any) => {
        if (!canWrite(request, reply)) return;
        try {
            return reply.send({ success: true, file: publicFile(await reindexFile(ctx(), ws(request), request.params.id)) });
        } catch (err) {
            return fail(reply, err);
        }
    });
};

export default filesRoutes;
