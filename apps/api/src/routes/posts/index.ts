import { z } from "zod";
import crypto from "node:crypto";
import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { documentIdSchema, workspaceIdSchema } from "../../lib/ids.js";
import { formatScheduledPostForLegacy } from "../../lib/format-scheduled-post.js";
import { reactToPost } from "../../services/react-to-post.service.js";
import { commentOnPost } from "../../services/comment-on-post.service.js";
import { getPostEngagers, extractSocialIdFromPostUrl } from "../../services/get-post-engagers.service.js";
import { autoImportPostEngagers } from "../../services/auto-import-post-engagers.service.js";
import { capturePostScheduled, capturePostPublished } from "../../lib/posthog-capture.js";
import { registerStorageObject, releaseStorageObject, workspaceOwnsStorageObject } from "../../lib/storage-objects.js";
import { putR2Object } from "../../lib/r2-upload.js";
import { MAX_POST_IMAGES, POST_ATTACHMENT_BUCKET, PostImageError, decodePostImage, postImageBody } from "../../lib/post-images.js";
const schedulePostBody = z
    .object({
    workspace_id: workspaceIdSchema.optional(),
    linkedin_account_id: documentIdSchema,
    text_content: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    media_urls: z.array(z.string()).optional(),
    attachment_file_ids: z.array(z.string()).optional(),
    scheduled_at: z.string().optional(),
    scheduled_time: z.string().optional(),
    external_link: z.string().optional().nullable(),
    status: z.enum(["scheduled", "draft"]).optional(),
    timezone: z.string().optional().default("UTC"),
})
    .refine((body) => Boolean(body.text_content || body.text), {
    message: "Post text is required",
});
const updatePostBody = z.object({
    post_id: documentIdSchema,
    linkedin_account_id: documentIdSchema.optional(),
    text_content: z.string().optional(),
    text: z.string().optional(),
    scheduled_at: z.string().optional(),
    scheduled_time: z.string().optional(),
    timezone: z.string().optional(),
    external_link: z.string().optional().nullable(),
    attachment_file_ids: z.array(z.string()).optional(),
    status: z.enum(["scheduled", "cancelled", "published", "draft"]).optional(),
});
const commentBody = z.object({
    post_url: z.string().min(1),
    account_id: z.string().min(1),
    text: z.string().min(1),
    comment_id: z.string().min(1).optional(),
    lead_id: documentIdSchema.optional(),
});
const reactBody = z.object({
    post_url: z.string().min(1),
    account_id: z.string().min(1),
    reaction_type: z.enum(["like", "celebrate", "insightful", "curious"]).optional().default("like"),
});
const getEngagersBody = z.object({
    post_url: z.string().min(1),
    account_id: z.string().min(1),
    limit: z.number().int().min(1).max(100).optional().default(100),
});
const autoImportEngagersBody = z.object({
    post_url: z.string().min(1),
    account_id: z.string().min(1),
    workspace_id: workspaceIdSchema,
    campaign_id: documentIdSchema.optional(),
});
function resolvePostText(body) {
    return (body.text_content || body.text || "").trim();
}
function resolveScheduledTime(body) {
    const raw = body.scheduled_time || body.scheduled_at;
    return raw ? new Date(raw) : null;
}
function serializeAttachments(attachmentFileIds) {
    if (!attachmentFileIds?.length)
        return null;
    return JSON.stringify(attachmentFileIds);
}
/** The attachment ids stored on a post (a JSON array of strings, or nothing). */
function parseAttachmentIds(raw: unknown): string[] {
    if (!raw) return [];
    try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    }
    catch {
        return [];
    }
}
/** Why these attachment ids cannot be used, or null. Ids already on the post (`kept`) are not checked again (they may predate the registry). */
async function attachmentProblem(ids: string[] | undefined, workspaceId: string, kept: Set<string> = new Set()): Promise<string | null> {
    const list = ids ?? [];
    if (list.length > MAX_POST_IMAGES) return `A post can have at most ${MAX_POST_IMAGES} images`;
    for (const fileId of list) {
        if (kept.has(fileId)) continue;
        if (!(await workspaceOwnsStorageObject(POST_ATTACHMENT_BUCKET, fileId, workspaceId))) return "An attached image was not uploaded to this workspace";
    }
    return null;
}
async function fetchScheduledPostById(fastify, id) {
    const post = await queryOne("SELECT * FROM scheduled_posts WHERE id = ? LIMIT 1", [id]);
    return post ?? null;
}
const postsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // One post image as JSON (base64), for the MCP connector. The web app uploads the same images as multipart to /storage/post-attachments/upload.
    fastify.post("/api/v1/posts/images", { bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
        const parsed = postImageBody.safeParse(request.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ success: false, error: { code: "invalid_request", message: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ").slice(0, 300) } });
        }
        const r2 = fastify.r2;
        if (!r2) return reply.code(503).send({ success: false, error: { code: "storage_unavailable", message: "Storage is not configured" } });
        let image;
        try {
            image = decodePostImage(parsed.data);
        }
        catch (err) {
            if (err instanceof PostImageError) return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
        const workspaceId = request.workspace.id;
        const claim = await registerStorageObject({ bucketId: POST_ATTACHMENT_BUCKET, fileId: image.fileId, workspaceId, userId: request.auth.userId, sizeBytes: image.buffer.length });
        if (claim === "conflict") return reply.code(409).send({ success: false, error: { code: "conflict", message: "Try the upload again" } });
        try {
            await putR2Object(r2, POST_ATTACHMENT_BUCKET, image.fileId, image.buffer, image.contentType);
        }
        catch (err: any) {
            request.log.error({ status: err?.status, body: err?.body }, "[POSTS] image upload to R2 failed");
            if (claim === "created") await releaseStorageObject(POST_ATTACHMENT_BUCKET, image.fileId, workspaceId).catch(() => { });
            return reply.code(503).send({ success: false, error: { code: "upload_failed", message: "The image could not be stored. Try again." } });
        }
        return reply.code(201).send({ success: true, data: { file_id: image.fileId, content_type: image.contentType, size_bytes: image.buffer.length } });
    });
    fastify.post("/api/v1/posts/schedule", async (request, reply) => {
        const body = schedulePostBody.parse(request.body);
        const userId = request.auth.userId;
        const text = resolvePostText(body);
        const account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [body.linkedin_account_id]);
        if (!account) {
            return reply.code(404).send({ success: false, error: "LinkedIn account not found" });
        }
        if (account.user_id !== userId) {
            return reply.code(403).send({ success: false, error: "LinkedIn account does not belong to user" });
        }
        if (account.status !== "active") {
            return reply.code(400).send({ success: false, error: "LinkedIn account must be active to schedule posts" });
        }
        const workspaceId = body.workspace_id || account.workspace_id;
        // Attachments are object keys in the post-attachments bucket; the publish job reads them as they are. Each one must have been
        // uploaded to this workspace, so a post cannot pick up another workspace's image by naming its key.
        const attachmentError = await attachmentProblem(body.attachment_file_ids, request.workspace?.id ?? workspaceId);
        if (attachmentError) return reply.code(400).send({ success: false, error: attachmentError });
        const postStatus = body.status || (body.scheduled_time || body.scheduled_at ? "scheduled" : "draft");
        if (postStatus !== "draft" && !body.scheduled_time && !body.scheduled_at) {
            return reply.code(400).send({ success: false, error: "Scheduled time is required for non-draft posts" });
        }
        const scheduledTime = resolveScheduledTime(body);
        if (postStatus === "scheduled" && scheduledTime && scheduledTime <= new Date()) {
            return reply.code(400).send({ success: false, error: "Scheduled time must be in the future" });
        }
        if (postStatus === "scheduled" && scheduledTime) {
            // No daily post cap — connections / messages / inmails each have
            // their own weekly cap, but posts are intentionally uncapped so
            // users can publish as much as they want. The previous check
            // always returned 400 because `linkedin_accounts.daily_limit`
            // doesn't exist; both sides of the comparison collapsed to 0.
        }
        const postId = crypto.randomUUID();
        const now = new Date();
        await execute(`INSERT INTO scheduled_posts (id, workspace_id, linkedin_account_id, user_id, text, scheduled_time, status, external_link, attachments, timezone, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            postId,
            workspaceId,
            body.linkedin_account_id,
            userId,
            text,
            scheduledTime ?? null,
            postStatus === "draft" ? "draft" : "scheduled",
            body.external_link || null,
            serializeAttachments(body.attachment_file_ids),
            body.timezone ?? "UTC",
            now,
            now,
        ]);
        const created = await fetchScheduledPostById(fastify, postId);
        capturePostScheduled(fastify, request, {
            post_id: postId,
            workspace_id: workspaceId,
            scheduled_at: body.scheduled_time || body.scheduled_at,
        });
        return reply.code(201).send({
            success: true,
            data: created ? formatScheduledPostForLegacy(created) : null,
        });
    });
    fastify.post("/api/v1/posts/cancel", async (request, reply) => {
        const body = z.object({ post_id: documentIdSchema }).parse(request.body);
        const existing = await fetchScheduledPostById(fastify, body.post_id);
        // A post of another workspace is "not found": the lookup used to be by id alone.
        if (!existing || existing.workspace_id !== request.workspace?.id) {
            return reply.code(404).send({ success: false, error: "Post not found" });
        }
        await execute("UPDATE scheduled_posts SET status = ?, updated_at = ? WHERE id = ?", ["cancelled", new Date(), body.post_id]);
        return reply.send({ success: true, cancelled: true, post_id: body.post_id });
    });
    fastify.post("/api/v1/posts/update", async (request, reply) => {
        const body = updatePostBody.parse(request.body);
        const existing = await fetchScheduledPostById(fastify, body.post_id);
        if (!existing || existing.workspace_id !== request.workspace?.id) {
            return reply.code(404).send({ success: false, error: "Post not found" });
        }
        const text = body.text_content || body.text;
        const scheduledTime = resolveScheduledTime(body);
        const setClauses = ["updated_at = ?"];
        const setValues = [new Date()];
        if (text !== undefined) {
            setClauses.push("text = ?");
            setValues.push(text.trim());
        }
        if (scheduledTime) {
            setClauses.push("scheduled_time = ?");
            setValues.push(scheduledTime);
        }
        if (body.status !== undefined) {
            setClauses.push("status = ?");
            setValues.push(body.status);
        }
        if (body.timezone !== undefined) {
            setClauses.push("timezone = ?");
            setValues.push(body.timezone);
        }
        if (body.external_link !== undefined) {
            setClauses.push("external_link = ?");
            setValues.push(body.external_link);
        }
        if (body.linkedin_account_id !== undefined) {
            setClauses.push("linkedin_account_id = ?");
            setValues.push(body.linkedin_account_id);
        }
        if (body.attachment_file_ids !== undefined) {
            const attachmentError = await attachmentProblem(body.attachment_file_ids, existing.workspace_id, new Set(parseAttachmentIds(existing.attachments)));
            if (attachmentError) return reply.code(400).send({ success: false, error: attachmentError });
            setClauses.push("attachments = ?");
            setValues.push(serializeAttachments(body.attachment_file_ids));
        }
        setValues.push(body.post_id);
        await execute(`UPDATE scheduled_posts SET ${setClauses.join(", ")} WHERE id = ?`, setValues);
        const updated = await fetchScheduledPostById(fastify, body.post_id);
        if (body.status === "published") {
            capturePostPublished(fastify, request, { post_id: body.post_id });
        }
        return reply.send({
            success: true,
            data: updated ? formatScheduledPostForLegacy(updated) : null,
        });
    });
    fastify.post("/api/v1/posts/scheduled", async (request, reply) => {
        const body = z
            .object({
            workspace_id: workspaceIdSchema,
            linkedin_account_id: documentIdSchema.optional(),
            status: z.string().optional(),
            limit: z.number().int().min(1).max(100).optional().default(50),
            offset: z.number().int().min(0).optional().default(0),
        })
            .parse(request.body);
        const whereConditions = ["workspace_id = ?"];
        const params = [body.workspace_id];
        if (body.linkedin_account_id) {
            whereConditions.push("linkedin_account_id = ?");
            params.push(body.linkedin_account_id);
        }
        if (body.status) {
            whereConditions.push("status = ?");
            params.push(body.status);
        }
        const totalResult = await queryOne(`SELECT COUNT(*) as count FROM scheduled_posts WHERE ${whereConditions.join(" AND ")}`, params);
        const rows = await query(`SELECT * FROM scheduled_posts WHERE ${whereConditions.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, body.limit, body.offset]);
        const posts = rows.map(formatScheduledPostForLegacy);
        return reply.send({
            success: true,
            posts,
            total: Number(totalResult?.count ?? 0),
            limit: body.limit,
            offset: body.offset,
        });
    });
    fastify.post("/api/v1/posts/comment", async (request, reply) => {
        const body = commentBody.parse(request.body);
        const result = await commentOnPost(fastify.db, {
            post_url: body.post_url,
            account_id: body.account_id,
            text: body.text,
            comment_id: body.comment_id,
            workspace_id: request.workspace?.id,
        }, fastify.log);
        if (!result.success) {
            return reply.status(400).send({ success: false, error: result.error });
        }
        return reply.send({
            success: true,
            commented: true,
            post_url: body.post_url,
            comment_text: body.text,
        });
    });
    fastify.post("/api/v1/posts/react-to-post", async (request, reply) => {
        const body = reactBody.parse(request.body);
        const result = await reactToPost(fastify.db, {
            account_id: body.account_id,
            post_url: body.post_url,
            reaction_type: body.reaction_type,
            workspace_id: request.workspace?.id,
        }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/posts/engagers", async (request, reply) => {
        const body = getEngagersBody.parse(request.body);
        const socialId = extractSocialIdFromPostUrl(body.post_url);
        if (!socialId) {
            return reply.code(400).send({
                success: false,
                error: "Invalid post_url: could not extract social_id",
            });
        }
        const result = await getPostEngagers(fastify.db, {
            account_id: body.account_id,
            social_id: socialId,
            limit: body.limit,
            workspace_id: request.workspace?.id,
        });
        return reply.send({
            success: true,
            data: { items: result.items, total: result.total },
            post_url: body.post_url,
            cursor: result.cursor,
        });
    });
    fastify.post("/api/v1/posts/auto-import-engagers", async (request, reply) => {
        const body = autoImportEngagersBody.parse(request.body);
        const social_id = extractSocialIdFromPostUrl(body.post_url);
        if (!social_id) {
            return reply.status(400).send({ success: false, error: "Could not extract social_id from post_url" });
        }
        try {
            const result = await autoImportPostEngagers(fastify.db, {
                target_count: 50,
                account_id: body.account_id,
                social_id,
                campaign_id: body.campaign_id,
                // only a campaign or list of this workspace, and only through one of its accounts
                workspace_id: request.workspace?.id,
            }, fastify.log);
            return reply.send({
                imported: result.imported_count,
                post_url: body.post_url,
                workspace_id: body.workspace_id,
                ...result,
            });
        }
        catch (err) {
            fastify.log.error({ err }, "[posts/auto-import-engagers] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
};
export default postsRoutes;
