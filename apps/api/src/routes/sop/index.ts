import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { indexSOPDocument, deleteSOPDocument } from "../../services/sop/index.js";
import { getSopDocumentInfo } from "../../services/sop/sop-document-info.service.js";
import { captureSopPublished } from "../../lib/posthog-capture.js";
import { isValidBucketId, releaseStorageObject, sopBucketId, workspaceOwnsStorageObject } from "../../lib/storage-objects.js";
import { forgetLegacySopFile, nameLegacySopFile } from "../../services/files.service.js";

const notFound = (reply) => reply.code(404).send({ success: false, error: { code: "not_found", message: "Document not found" } });
/** The bucket a request names (default: the SOP bucket), or null when it is not a usable bucket id. */
const bucketOf = (...candidates) => {
    const b = candidates.find((c) => typeof c === "string" && c) ?? sopBucketId();
    return isValidBucketId(b) ? b : null;
};
const indexBodySchema = z
    .object({
    file_id: z.string().min(1).optional(),
    fileId: z.string().min(1).optional(),
    file_name: z.string().optional(),
    fileName: z.string().optional(),
    bucket_id: z.string().optional(),
    bucketId: z.string().optional(),
    // Frontend sometimes sends `null` for user_id — coerce to undefined so
    // the schema doesn't reject valid requests.
    user_id: z.union([z.string(), z.null()]).optional().transform((v) => v ?? undefined),
    userId: z.union([z.string(), z.null()]).optional().transform((v) => v ?? undefined),
    campaign_id: z.string().uuid().optional(),
    campaignId: z.string().uuid().optional(),
    workspace_id: z.string().uuid().optional(),
    workspaceId: z.string().uuid().optional(),
    content: z.string().optional(),
    title: z.string().optional(),
    test_mode: z.union([z.boolean(), z.string()]).optional(),
})
    .refine((b) => b.file_id || b.fileId || b.content, {
    message: "file_id, fileId, or content is required",
});
const deleteBodySchema = z.object({
    file_id: z.string().min(1).optional(),
    fileId: z.string().min(1).optional(),
    sop_id: z.string().min(1).optional(),
    total_chunks: z.number().int().min(0).optional(),
    totalChunks: z.number().int().min(0).optional(),
    chunk_count: z.number().int().min(0).optional(),
    bucket_id: z.string().optional(),
    delete_storage: z.boolean().optional(),
});
/** After the document is deleted: its ownership record and its Files page entry go too. */
async function forgetSopDocument(workspaceId, bucketId, fileId) {
    await releaseStorageObject(bucketId, fileId, workspaceId).catch(() => { });
    await forgetLegacySopFile(workspaceId, bucketId, fileId).catch(() => { });
}
const sopRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/sop/index", async (request, reply) => {
        const parsed = indexBodySchema.parse(request.body);
        const workspaceId = request.workspace.id;
        const fileId = parsed.file_id ?? parsed.fileId;
        const bucketId = bucketOf(parsed.bucket_id, parsed.bucketId);
        // A document id names an object (and the vectors under it): it must be this workspace's. The workspace in the
        // metadata is the verified one, never the one the client wrote in the body.
        if (fileId && (!bucketId || !(await workspaceOwnsStorageObject(bucketId, fileId, workspaceId))))
            return notFound(reply);
        const body = { ...parsed, workspace_id: workspaceId, workspaceId, ...(bucketId ? { bucket_id: bucketId } : {}) };
        try {
            const result = await indexSOPDocument(fastify.db, fastify.r2, body, request.log);
            if (fileId && bucketId && (result as any)?.original_file_removed) {
                // The PDF is gone from storage once it is indexed (the text is in sop_chunks). Its Files page entry would open
                // nothing, so it is taken off the page; the SOP itself stays listed through storage_objects and sop_chunks.
                await forgetLegacySopFile(workspaceId, bucketId, fileId).catch(() => { });
            }
            else if (fileId && (parsed.file_name ?? parsed.fileName ?? parsed.title))
                await nameLegacySopFile(workspaceId, bucketId, fileId, parsed.file_name ?? parsed.fileName ?? parsed.title).catch(() => { });
            if (result?.success !== false) {
                captureSopPublished(fastify, request, {
                    sop_id: (result as any)?.document_id ?? body.file_id ?? body.fileId,
                });
            }
            return reply.send(result);
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : "Indexing failed";
            request.log.error({ err }, "[INDEX_SOP] failed");
            return reply.code(500).send({ success: false, error: msg });
        }
    });
    fastify.post("/api/v1/sop/delete", async (request, reply) => {
        const parsed = deleteBodySchema.parse(request.body);
        const fileId = parsed.file_id ?? parsed.fileId ?? parsed.sop_id;
        const bucketId = bucketOf(parsed.bucket_id);
        if (fileId && (!bucketId || !(await workspaceOwnsStorageObject(bucketId, fileId, request.workspace.id))))
            return notFound(reply);
        const body = { ...parsed, workspace_id: request.workspace.id, ...(bucketId ? { bucket_id: bucketId } : {}) };
        try {
            const result = await deleteSOPDocument(fastify.db, fastify.r2, body, request.log);
            if (fileId && bucketId && result?.storage_deleted) await forgetSopDocument(request.workspace.id, bucketId, fileId);
            return reply.send(result);
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : "Delete failed";
            const code = msg.includes("required") ? 400 : 500;
            return reply.code(code).send({ success: false, error: msg });
        }
    });
    // Display details of an indexed document (database only, works after the PDF has been removed from storage).
    fastify.get("/api/v1/sop/:id/info", async (request: any, reply: any) => {
        const { id } = request.params;
        const query = z.object({ bucket_id: z.string().optional() }).parse(request.query);
        const bucketId = bucketOf(query.bucket_id);
        if (!bucketId || !(await workspaceOwnsStorageObject(bucketId, id, request.workspace.id)))
            return notFound(reply);
        return reply.send({ success: true, data: await getSopDocumentInfo(request.workspace.id, bucketId, id) });
    });
    fastify.delete("/api/v1/sop/:id", async (request, reply) => {
        const { id } = request.params;
        const query = z
            .object({
            total_chunks: z.coerce.number().int().min(0).optional(),
            bucket_id: z.string().optional(),
            delete_storage: z
                .enum(["true", "false"])
                .optional()
                .transform((v) => (v === undefined ? undefined : v === "true")),
        })
            .parse(request.query);
        const bucketId = bucketOf(query.bucket_id);
        if (!bucketId || !(await workspaceOwnsStorageObject(bucketId, id, request.workspace.id)))
            return notFound(reply);
        try {
            const result = await deleteSOPDocument(fastify.db, fastify.r2, {
                file_id: id,
                total_chunks: query.total_chunks,
                bucket_id: bucketId,
                workspace_id: request.workspace.id,
                delete_storage: query.delete_storage,
            }, request.log);
            if (result?.storage_deleted) await forgetSopDocument(request.workspace.id, bucketId, id);
            return reply.send(result);
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : "Delete failed";
            return reply.code(500).send({ success: false, error: msg });
        }
    });
};
export default sopRoutes;
