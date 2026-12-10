import crypto from "crypto";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { captureStorageUploaded } from "../../lib/posthog-capture.js";
import {
    canReadStorageObject,
    isValidBucketId,
    registerStorageObject,
    releaseStorageObject,
    sanitizeObjectId,
    sopBucketId,
    workspaceOwnsStorageObject,
} from "../../lib/storage-objects.js";
import { createFile, forgetLegacySopFile } from "../../services/files.service.js";
import { r2Upload } from "../../lib/r2-upload.js";
import { presignGetUrl, type R2Config as R2SignConfig } from "../../lib/r2-sign.js";
import { storageHost, storageProtocol, storageRegion } from "../../lib/r2-sign.js";
/** The bucket is private (R2_PUBLIC_URL is the S3 API host), so a browser gets a short-lived signed link instead. */
const SIGNED_LINK_SECONDS = 300;
const signedObjectUrl = (r2: R2SignConfig, bucketId: string, fileId: string, download = false) => presignGetUrl(r2, `${bucketId}/${fileId}`, SIGNED_LINK_SECONDS, download ? { contentDisposition: `attachment; filename="${String(fileId).replace(/[^A-Za-z0-9._-]/g, "_")}"` } : {}).url;
export async function registerR2Plugin(fastify) {
    // Any S3-compatible storage (S3_*) or Cloudflare R2 (R2_*); see lib/r2-sign.ts storageHost.
    const accountId = process.env.R2_ACCOUNT_ID || (process.env.S3_ENDPOINT ? "s3" : undefined);
    const accessKeyId = process.env.S3_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY;
    const bucketName = process.env.S3_BUCKET || process.env.R2_BUCKET_NAME;
    const publicUrl = process.env.S3_PUBLIC_URL || process.env.R2_PUBLIC_URL || "";
    if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
        fastify.log.info("File storage not configured (S3_* or R2_*): storage endpoints unavailable");
        fastify.decorate("r2", null);
        return;
    }
    // Resolve the R2 bucket name actually used for uploads. R2 has a flat
    // namespace — there's no per-app bucket — so all sub-paths (`sop`, `brand`,
    // etc.) live as key prefixes under `R2_BUCKET_NAME`. The URL path the
    // S3-compatible API receives must be `<bucketName>/<key...>`, never just
    // `<key...>`. Without this, R2 returns 404 for any `bucketId` like "sop"
    // because R2 interprets it as a missing bucket.
    fastify.decorate("r2", { accountId, accessKeyId, secretAccessKey, bucketName, publicUrl });
    fastify.log.info({ bucketName }, "R2 storage configured");
}
function r2Delete(fastify, r2, bucketId, fileId) {
    const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    // Format: YYYYMMDDTHHMMSSZ — slice directly, don't re-format after strip
    const amzDate = date.slice(0, 8) + "T" + date.slice(9, 17);
    const key = `${r2.bucketName}/${bucketId}/${fileId}`;
    const host = storageHost(r2.accountId);
    const url = `${storageProtocol()}://${host}/${key}`;
    const payloadHash = crypto.createHash("sha256").update("").digest("hex");
    const canonicalRequest = `DELETE\n/${key}\n\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n\nhost;x-amz-content-sha256;x-amz-date\n${payloadHash}`;
    const credentialScope = `${amzDate.slice(0, 8)}/${storageRegion()}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
    const kSecret = Buffer.from("AWS4" + r2.secretAccessKey, "utf8");
    const kDate = crypto.createHmac("sha256", kSecret).update(amzDate.slice(0, 8)).digest();
    const kRegion = crypto.createHmac("sha256", kDate).update(storageRegion()).digest();
    const kService = crypto.createHmac("sha256", kRegion).update("s3").digest();
    const kSigning = crypto.createHmac("sha256", kService).update("aws4_request").digest();
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
    const authHeader = `AWS4-HMAC-SHA256 Credential=${r2.accessKeyId}/${credentialScope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`;
    return { url, authHeader, amzDate, payloadHash };
}
const storageRoutes = async (fastify) => {
    // ----------------------------------------------------------------
    // Public brand assets — used by <img> tags in sidebar / login page.
    // No auth required so browsers can load them anonymously.
    // We restrict this to the "brand" bucket (and any other public-safe bucket
    // we add in the future). For other buckets, the protected routes below apply.
    // ----------------------------------------------------------------
    const PUBLIC_BUCKETS = new Set(["brand"]);
    fastify.get("/api/v1/storage/:bucketId/files/:fileId/view", async (request, reply) => {
        const { bucketId, fileId } = request.params;
        if (!PUBLIC_BUCKETS.has(bucketId)) {
            return reply.code(404).send({ success: false, error: "not_found" });
        }
        const r2 = fastify.r2;
        if (!r2)
            return reply.code(503).send({ success: false, error: "Storage not configured" });
        return reply.redirect(signedObjectUrl(r2, bucketId, fileId));
    });
    fastify.get("/api/v1/storage/:bucketId/files/:fileId/preview", async (request, reply) => {
        const { bucketId, fileId } = request.params;
        if (!PUBLIC_BUCKETS.has(bucketId)) {
            return reply.code(404).send({ success: false, error: "not_found" });
        }
        const r2 = fastify.r2;
        if (!r2)
            return reply.code(503).send({ success: false, error: "Storage not configured" });
        return reply.redirect(signedObjectUrl(r2, bucketId, fileId));
    });
    // ----------------------------------------------------------------
    // Protected routes (auth + workspace required) — wrapped in a sub-plugin
    // so the auth preHandler doesn't leak into the public routes above.
    //
    // NOTE: The previous version declared hooks on `protectedRoutes` but
    // registered the actual routes on the captured outer `fastify`. Hooks
    // attached to a sub-plugin do NOT apply to the parent's routes, which
    // left `/upload`, `/download` and `/delete` running with zero auth — a
    // real security hole. Both the hooks AND the routes now live on
    // `protectedRoutes` so the auth + workspace guards actually fire.
    // ----------------------------------------------------------------
    await fastify.register(async (protectedRoutes) => {
        protectedRoutes.addHook("preHandler", fastify.authenticate);
        protectedRoutes.addHook("preHandler", verifyWorkspaceAccess);
        protectedRoutes.post("/api/v1/storage/:bucketId/upload", async (request, reply) => {
            const { bucketId } = request.params;
            const r2 = fastify.r2;
            if (!r2)
                return reply.code(503).send({ success: false, error: "Storage not configured" });
            if (!isValidBucketId(bucketId))
                return reply.code(404).send({ success: false, error: "not_found" });
            const contentType = (request.headers["content-type"] || "application/octet-stream");
            const headerFileId = request.headers["x-file-id"];
            let fileBuffer = null;
            let receivedFileId = headerFileId || crypto.randomUUID();
            let uploadedName = null;

            // Detect mode: multipart/form-data OR raw binary body
            const isMultipart = contentType.toLowerCase().includes("multipart/form-data");

            if (isMultipart) {
                // Multipart mode — used by dashboard forms (v1 parity)
                const parts = request.parts({ limits: { fileSize: 50 * 1024 * 1024, files: 1 } });
                for await (const part of parts) {
                    if (part.type === "file") {
                        // (this read `part.data`, which @fastify/multipart does not have, so every multipart upload failed)
                        fileBuffer = await part.toBuffer();
                        receivedFileId = part.filename || receivedFileId;
                        uploadedName = part.filename || null;
                    }
                }
            }
            else {
                // Raw binary mode — used by sopApi.uploadPDF (browser sends File body)
                // Body is parsed into a Buffer by the custom content-type parser
                // registered in server.ts (application/pdf, application/octet-stream).
                fileBuffer = Buffer.isBuffer(request.body)
                    ? request.body
                    : Buffer.from(request.body ?? "");
            }

            if (!fileBuffer || fileBuffer.length === 0) {
                return reply.code(400).send({ success: false, error: "No file in request body" });
            }
            // The id becomes part of the object key: never let the client smuggle in "..", slashes or another prefix.
            receivedFileId = sanitizeObjectId(receivedFileId);
            const workspaceId = request.workspace.id;
            const claim = await registerStorageObject({ bucketId, fileId: receivedFileId, workspaceId, userId: request.auth.userId, sizeBytes: fileBuffer.length });
            if (claim === "conflict") {
                // Someone else already owns this id; answer without saying whose it is.
                return reply.code(409).send({ success: false, error: "That file id is already in use" });
            }
            try {
                const { url, authHeader, amzDate, payloadHash } = r2Upload(r2, bucketId, receivedFileId, fileBuffer, contentType);
                const response = await fetch(url, {
                    method: "PUT",
                    headers: {
                        Authorization: authHeader,
                        "Content-Type": contentType,
                        "x-amz-content-sha256": payloadHash,
                        "x-amz-date": amzDate,
                        "Content-Length": String(fileBuffer.length),
                    },
                    body: fileBuffer,
                });
                if (!response.ok) {
                    const text = await response.text();
                    fastify.log.error({ status: response.status, body: text }, "R2 upload failed");
                    if (claim === "created")
                        await releaseStorageObject(bucketId, receivedFileId, workspaceId).catch(() => { });
                    return reply.code(500).send({ success: false, error: `Upload failed: ${response.status}` });
                }
                if (bucketId === sopBucketId()) {
                    // SOP documents also become files, so they are searchable and show on the Files page. They keep the
                    // legacy key; a document the Files service does not accept (not a PDF, say) just is not listed.
                    const fileName = uploadedName || `${receivedFileId}.pdf`;
                    await createFile({ r2, queues: fastify.queues, log: request.log }, {
                        workspaceId, userId: request.auth.userId, name: /\.[A-Za-z0-9]+$/.test(fileName) ? fileName : `${fileName}.pdf`,
                        bytes: fileBuffer, source: "sop", sourceRef: receivedFileId, existingKey: `${bucketId}/${receivedFileId}`,
                    }).catch((err) => request.log.info({ err: String(err?.message ?? err) }, "[storage] SOP upload not listed as a file"));
                }
                captureStorageUploaded(fastify, request, {
                    key: `${bucketId}/${receivedFileId}`,
                    bytes: fileBuffer.length,
                });
                return reply.send({
                    success: true,
                    data: { $id: receivedFileId, url: `${r2.publicUrl}/${r2.bucketName}/${bucketId}/${receivedFileId}`, bucketId },
                });
            }
            catch (err) {
                fastify.log.error({ err }, "Storage upload error");
                return reply.code(500).send({ success: false, error: err.message });
            }
        });
        protectedRoutes.get("/api/v1/storage/:bucketId/files/:fileId/download", async (request, reply) => {
            const { bucketId, fileId } = request.params;
            const r2 = fastify.r2;
            if (!r2)
                return reply.code(503).send({ success: false, error: "Storage not configured" });
            // The object must belong to the caller's workspace. Foreign and unknown objects answer the same 404.
            if (!(await canReadStorageObject(bucketId, fileId, request.workspace.id)))
                return reply.code(404).send({ success: false, error: "not_found" });
            return reply.redirect(signedObjectUrl(r2, bucketId, fileId, true));
        });
        protectedRoutes.post("/api/v1/storage/:bucketId/files/:fileId/delete", async (request, reply) => {
            const { bucketId, fileId } = request.params;
            const r2 = fastify.r2;
            if (!r2)
                return reply.code(503).send({ success: false, error: "Storage not configured" });
            if (!(await workspaceOwnsStorageObject(bucketId, fileId, request.workspace.id)))
                return reply.code(404).send({ success: false, error: "not_found" });
            try {
                const { url, authHeader, amzDate, payloadHash } = r2Delete(fastify, r2, bucketId, fileId);
                const response = await fetch(url, {
                    method: "DELETE",
                    headers: { Authorization: authHeader, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate },
                });
                if (!response.ok && response.status !== 404) {
                    // the storage provider refused: log it (its answer stays in the log, not in the response) and answer 503, a gateway failure
                    const text = await response.text().catch(() => "");
                    request.log.error({ status: response.status, body: text.slice(0, 500), bucketId, fileId }, "[storage] R2 delete failed");
                    return reply.code(503).send({ success: false, error: "Could not delete the file from storage right now. Try again in a moment." });
                }
                await releaseStorageObject(bucketId, fileId, request.workspace.id);
                if (bucketId === sopBucketId())
                    await forgetLegacySopFile(request.workspace.id, bucketId, fileId).catch(() => { });
                return reply.send({ success: true, deleted: true });
            }
            catch (err) {
                // the provider could not be reached, or the bookkeeping after the delete failed: logged either way
                request.log.error({ err, bucketId, fileId }, "[storage] Delete error");
                return reply.code(503).send({ success: false, error: "Could not delete the file from storage right now. Try again in a moment." });
            }
        });
    }); // end protected sub-plugin
};
export default storageRoutes;
