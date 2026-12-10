import { z } from "zod";
import { query, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { documentIdSchema, workspaceIdSchema } from "../../../lib/ids.js";
import { verifyWorkspaceAccess } from "../../../middleware/workspace-guard.js";
// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
const TEMPLATE_BODY = z.object({
    workspace_id: workspaceIdSchema,
    name: z.string().min(1).max(255),
    description: z.string().max(2000).optional(),
    template_type: z.enum(["default", "opinion", "news", "howto", "listicle", "question", "custom"]).default("default"),
    template_text: z.string().min(1).max(20000),
    tone: z.enum(["professional", "casual", "authoritative", "friendly", "humorous"]).default("professional"),
    max_length: z.number().int().min(280).max(10000).default(3000),
    include_hashtags: z.boolean().default(true),
    include_emoji: z.boolean().default(false),
    default_hashtags: z.array(z.string().max(50)).max(20).optional(),
});
const TEMPLATE_UPDATE_BODY = TEMPLATE_BODY.partial().extend({
    id: documentIdSchema,
    workspace_id: workspaceIdSchema,
});
// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const postTemplatesRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/posts/templates", async (req, reply) => {
        const body = TEMPLATE_BODY.parse(req.body);
        const id = randomUUID();
        await execute(`INSERT INTO post_templates
         (id, workspace_id, user_id, name, description, template_type, template_text,
          tone, max_length, include_hashtags, include_emoji, default_hashtags,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
            id,
            body.workspace_id,
            req.auth.userId,
            body.name,
            body.description ?? null,
            body.template_type,
            body.template_text,
            body.tone,
            body.max_length,
            body.include_hashtags ? 1 : 0,
            body.include_emoji ? 1 : 0,
            body.default_hashtags ? JSON.stringify(body.default_hashtags) : null,
        ]);
        return reply.code(201).send({ success: true, data: { id } });
    });
    fastify.post("/api/v1/posts/templates/list", async (req, reply) => {
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        const rows = await query(`SELECT * FROM post_templates WHERE workspace_id = ? ORDER BY created_at DESC`, [body.workspace_id]);
        return reply.send({ success: true, data: rows });
    });
    fastify.post("/api/v1/posts/templates/update", async (req, reply) => {
        const body = TEMPLATE_UPDATE_BODY.parse(req.body);
        const set = ["updated_at = NOW(3)"];
        const params = [];
        if (body.name !== undefined) {
            set.push("name = ?");
            params.push(body.name);
        }
        if (body.description !== undefined) {
            set.push("description = ?");
            params.push(body.description ?? null);
        }
        if (body.template_type !== undefined) {
            set.push("template_type = ?");
            params.push(body.template_type);
        }
        if (body.template_text !== undefined) {
            set.push("template_text = ?");
            params.push(body.template_text);
        }
        if (body.tone !== undefined) {
            set.push("tone = ?");
            params.push(body.tone);
        }
        if (body.max_length !== undefined) {
            set.push("max_length = ?");
            params.push(body.max_length);
        }
        if (body.include_hashtags !== undefined) {
            set.push("include_hashtags = ?");
            params.push(body.include_hashtags ? 1 : 0);
        }
        if (body.include_emoji !== undefined) {
            set.push("include_emoji = ?");
            params.push(body.include_emoji ? 1 : 0);
        }
        if (body.default_hashtags !== undefined) {
            set.push("default_hashtags = ?");
            params.push(body.default_hashtags ? JSON.stringify(body.default_hashtags) : null);
        }
        params.push(body.id, body.workspace_id);
        await execute(`UPDATE post_templates SET ${set.join(", ")} WHERE id = ? AND workspace_id = ?`, params);
        return reply.send({ success: true, updated: true });
    });
    fastify.post("/api/v1/posts/templates/delete", async (req, reply) => {
        const body = z.object({ id: documentIdSchema, workspace_id: workspaceIdSchema }).parse(req.body);
        await execute(`DELETE FROM post_templates WHERE id = ? AND workspace_id = ?`, [body.id, body.workspace_id]);
        return reply.send({ success: true, deleted: true });
    });
};
export default postTemplatesRoutes;
