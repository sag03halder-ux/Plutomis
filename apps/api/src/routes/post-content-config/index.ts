/**
 * Post Content Configuration Routes
 * ─────────────────────────────────
 * Allows users to configure their Voice, SOP, and System Prompt
 * that drives the AI post generation engine.
 *
 * Workspaces can have multiple configs (e.g. one for LinkedIn, one for Twitter)
 * but only one is "active" per workspace at a time.
 *
 * Endpoints:
 *   POST   /api/v1/post-content-config          → create
 *   POST   /api/v1/post-content-config/list     → list all for workspace
 *   GET    /api/v1/post-content-config/:id      → get one
 *   POST   /api/v1/post-content-config/update   → update
 *   POST   /api/v1/post-content-config/delete   → delete
 *   POST   /api/v1/post-content-config/activate → set as active (deactivates others)
 *   POST   /api/v1/post-content-config/collection-posts → list training posts in Collection
 *   POST   /api/v1/post-content-config/preview  → preview the compiled system prompt
 */
import { loadContentDocRules } from "../../services/docs-brain/content-rules.js";
import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { workspaceIdSchema } from "../../lib/ids.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------
const VOICE_TONES = [
    "professional", "casual", "authoritative", "friendly", "humorous", "bold",
];
const POST_FORMATS = [
    "story", "listicle", "howto", "opinion", "news_reaction", "question", "hook_then_content",
];
const POST_STYLES = [
    "conversational", "storytelling", "data_driven", "educational", "provocative",
];
const POST_CONTENT_CONFIG_BODY = z.object({
    workspace_id: workspaceIdSchema,
    name: z.string().min(1).max(255).default("default"),
    // Voice
    voice_prompt: z.string().max(5000).optional(),
    voice_example_post_ids: z.array(z.string().max(100)).max(10).optional(),
    voice_tone: z.enum(VOICE_TONES).default("professional"),
    voice_audience: z.string().max(500).optional(),
    // SOP — plain markdown text, stored directly
    sop_content: z.string().max(20000).optional(),
    post_format: z.enum(POST_FORMATS).default("story"),
    post_style: z.enum(POST_STYLES).default("conversational"),
    // System Prompt
    system_prompt: z.string().max(10000).optional(),
    forbidden_words: z.string().max(1000).optional(),
    required_elements: z.string().max(500).optional(),
    // Generation Defaults
    default_max_length: z.number().int().min(280).max(10000).default(3000),
    default_include_hashtags: z.boolean().default(true),
    default_include_emoji: z.boolean().default(false),
    default_call_to_action: z.string().max(500).optional().nullable(),
    // Training Posts
    min_training_post_likes: z.number().int().min(0).max(100000).default(300),
    max_training_posts_to_read: z.number().int().min(0).max(20).default(5),
});
const UPDATE_BODY = POST_CONTENT_CONFIG_BODY.partial().extend({
    id: z.string().min(1),
    workspace_id: workspaceIdSchema,
});
// ---------------------------------------------------------------------------
// Map DB row → API response
// ---------------------------------------------------------------------------
function mapConfig(row) {
    return {
        id: row.id,
        workspace_id: row.workspace_id,
        user_id: row.user_id,
        name: row.name,
        is_active: row.is_active === 1,
        voice: {
            prompt: row.voice_prompt ?? "",
            example_post_ids: safeJsonParse(row.voice_example_post_ids, []),
            tone: row.voice_tone,
            audience: row.voice_audience ?? "",
        },
        sop: {
            content: row.sop_content ?? "", // plain markdown written by the user
            format: row.post_format,
            style: row.post_style,
        },
        system_prompt: row.system_prompt ?? "",
        forbidden_words: row.forbidden_words ?? "",
        required_elements: row.required_elements ?? "",
        defaults: {
            max_length: row.default_max_length,
            include_hashtags: row.default_include_hashtags === 1,
            include_emoji: row.default_include_emoji === 1,
            call_to_action: row.default_call_to_action ?? "",
        },
        training: {
            min_likes: row.min_training_post_likes,
            max_posts_to_read: row.max_training_posts_to_read,
        },
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}
function safeJsonParse(val, fallback) {
    if (!val)
        return fallback;
    try {
        return JSON.parse(val);
    }
    catch {
        return fallback;
    }
}
// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const postContentConfigRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // ── CREATE ────────────────────────────────────────────────────────────────
    fastify.post("/api/v1/post-content-config", async (req, reply) => {
        const body = POST_CONTENT_CONFIG_BODY.parse(req.body);
        const id = randomUUID();
        const now = new Date();
        await execute(`INSERT INTO post_content_configs
         (id, workspace_id, user_id, name, is_active,
          voice_prompt, voice_example_post_ids, voice_tone, voice_audience,
          sop_content, post_format, post_style,
          system_prompt, forbidden_words, required_elements,
          default_max_length, default_include_hashtags, default_include_emoji, default_call_to_action,
          min_training_post_likes, max_training_posts_to_read,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            id,
            body.workspace_id,
            req.auth.userId,
            body.name,
            body.voice_prompt ?? null,
            body.voice_example_post_ids ? JSON.stringify(body.voice_example_post_ids) : null,
            body.voice_tone,
            body.voice_audience ?? null,
            body.sop_content ?? null,
            body.post_format,
            body.post_style,
            body.system_prompt ?? null,
            body.forbidden_words ?? null,
            body.required_elements ?? null,
            body.default_max_length,
            body.default_include_hashtags ? 1 : 0,
            body.default_include_emoji ? 1 : 0,
            body.default_call_to_action ?? null,
            body.min_training_post_likes,
            body.max_training_posts_to_read,
            now,
            now,
        ]);
        return reply.code(201).send({ success: true, data: { id } });
    });
    // ── LIST ─────────────────────────────────────────────────────────────────
    fastify.post("/api/v1/post-content-config/list", async (req, reply) => {
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        const rows = await query(`SELECT * FROM post_content_configs WHERE workspace_id = ? ORDER BY is_active DESC, created_at DESC`, [body.workspace_id]);
        return reply.send({ success: true, data: rows.map(mapConfig) });
    });
    // ── GET ONE ───────────────────────────────────────────────────────────────
    fastify.get("/api/v1/post-content-config/:id", async (req, reply) => {
        const { id } = req.params;
        const query2 = req.query;
        const workspace_id = query2.workspace_id;
        if (!workspace_id) {
            return reply.code(400).send({ success: false, error: "workspace_id query param required" });
        }
        const row = await queryOne(`SELECT * FROM post_content_configs WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspace_id]);
        if (!row)
            return reply.code(404).send({ success: false, error: "Not found" });
        return reply.send({ success: true, data: mapConfig(row) });
    });
    // ── UPDATE ────────────────────────────────────────────────────────────────
    fastify.post("/api/v1/post-content-config/update", async (req, reply) => {
        const body = UPDATE_BODY.parse(req.body);
        if (!body.id)
            return reply.code(400).send({ success: false, error: "id is required" });
        const set = ["updated_at = NOW(3)"];
        const params = [];
        if (body.name !== undefined) {
            set.push("name = ?");
            params.push(body.name);
        }
        if (body.voice_prompt !== undefined) {
            set.push("voice_prompt = ?");
            params.push(body.voice_prompt ?? null);
        }
        if (body.voice_example_post_ids !== undefined) {
            set.push("voice_example_post_ids = ?");
            params.push(body.voice_example_post_ids ? JSON.stringify(body.voice_example_post_ids) : null);
        }
        if (body.voice_tone !== undefined) {
            set.push("voice_tone = ?");
            params.push(body.voice_tone);
        }
        if (body.voice_audience !== undefined) {
            set.push("voice_audience = ?");
            params.push(body.voice_audience ?? null);
        }
        if (body.sop_content !== undefined) {
            set.push("sop_content = ?");
            params.push(body.sop_content ?? null);
        }
        if (body.post_format !== undefined) {
            set.push("post_format = ?");
            params.push(body.post_format);
        }
        if (body.post_style !== undefined) {
            set.push("post_style = ?");
            params.push(body.post_style);
        }
        if (body.system_prompt !== undefined) {
            set.push("system_prompt = ?");
            params.push(body.system_prompt ?? null);
        }
        if (body.forbidden_words !== undefined) {
            set.push("forbidden_words = ?");
            params.push(body.forbidden_words ?? null);
        }
        if (body.required_elements !== undefined) {
            set.push("required_elements = ?");
            params.push(body.required_elements ?? null);
        }
        if (body.default_max_length !== undefined) {
            set.push("default_max_length = ?");
            params.push(body.default_max_length);
        }
        if (body.default_include_hashtags !== undefined) {
            set.push("default_include_hashtags = ?");
            params.push(body.default_include_hashtags ? 1 : 0);
        }
        if (body.default_include_emoji !== undefined) {
            set.push("default_include_emoji = ?");
            params.push(body.default_include_emoji ? 1 : 0);
        }
        if (body.default_call_to_action !== undefined) {
            set.push("default_call_to_action = ?");
            params.push(body.default_call_to_action ?? null);
        }
        if (body.min_training_post_likes !== undefined) {
            set.push("min_training_post_likes = ?");
            params.push(body.min_training_post_likes);
        }
        if (body.max_training_posts_to_read !== undefined) {
            set.push("max_training_posts_to_read = ?");
            params.push(body.max_training_posts_to_read);
        }
        params.push(body.id, body.workspace_id);
        await execute(`UPDATE post_content_configs SET ${set.join(", ")} WHERE id = ? AND workspace_id = ?`, params);
        return reply.send({ success: true, updated: true });
    });
    // ── DELETE ───────────────────────────────────────────────────────────────
    fastify.post("/api/v1/post-content-config/delete", async (req, reply) => {
        const body = z.object({ id: z.string().min(1), workspace_id: workspaceIdSchema }).parse(req.body);
        await execute(`DELETE FROM post_content_configs WHERE id = ? AND workspace_id = ?`, [body.id, body.workspace_id]);
        return reply.send({ success: true, deleted: true });
    });
    // ── ACTIVATE (set as the active config) ──────────────────────────────────
    fastify.post("/api/v1/post-content-config/activate", async (req, reply) => {
        const body = z.object({ id: z.string().min(1), workspace_id: workspaceIdSchema }).parse(req.body);
        // Deactivate all others for this workspace
        await execute(`UPDATE post_content_configs SET is_active = 0, updated_at = NOW(3) WHERE workspace_id = ?`, [body.workspace_id]);
        // Activate the chosen one
        await execute(`UPDATE post_content_configs SET is_active = 1, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [body.id, body.workspace_id]);
        return reply.send({ success: true, activated: true });
    });
    // ── COLLECTION POSTS (the user's viral training posts) ─────────────────
    // Lists feed_training_posts scoped to the workspace, sorted by engagement.
    // Users pick IDs from here to add as voice_example_post_ids.
    fastify.post("/api/v1/post-content-config/collection-posts", async (req, reply) => {
        const body = z.object({
            workspace_id: workspaceIdSchema,
            min_likes: z.number().int().min(0).default(0),
            limit: z.number().int().min(1).max(100).default(20),
            cursor: z.string().optional(),
        }).parse(req.body);
        const cursorCond = body.cursor
            ? `AND total_engagement < (SELECT total_engagement FROM feed_training_posts WHERE id = ? LIMIT 1) AND id != ?`
            : "";
        const cursorParams = body.cursor ? [body.cursor, body.cursor] : [];
        const rows = await query(`SELECT id, workspace_id, author_name, profile_url, content,
              likes, comments, shares, total_engagement, collected_at, source
       FROM feed_training_posts
       WHERE (workspace_id = ? OR workspace_id IS NULL)
         AND likes >= ?
         ${cursorCond}
       ORDER BY total_engagement DESC, collected_at DESC
       LIMIT ?`, [body.workspace_id, body.min_likes, ...cursorParams, body.limit]);
        const hasMore = rows.length === body.limit;
        const nextCursor = hasMore && rows.length > 0 ? String(rows[rows.length - 1].id) : null;
        return reply.send({
            success: true,
            data: {
                items: rows.map((r) => ({
                    id: r.id,
                    author_name: r.author_name ?? "",
                    profile_url: r.profile_url ?? "",
                    content_preview: r.content ? r.content.slice(0, 300) : "",
                    likes: r.likes,
                    comments: r.comments,
                    shares: r.shares,
                    total_engagement: r.total_engagement,
                    collected_at: r.collected_at,
                    source: r.source ?? "",
                })),
                cursor: nextCursor,
                has_more: hasMore,
            },
        });
    });
    // ── PREVIEW SYSTEM PROMPT ────────────────────────────────────────────────
    // Shows the full system prompt the AI will see — helpful for the user to
    // verify their config is set up correctly before generating posts.
    fastify.post("/api/v1/post-content-config/preview", async (req, reply) => {
        const body = z.object({
            workspace_id: workspaceIdSchema,
            config_id: z.string().optional(), // if omitted, uses active config
        }).parse(req.body);
        // Fetch config
        let config = null;
        if (body.config_id) {
            config = await queryOne(`SELECT * FROM post_content_configs WHERE id = ? AND workspace_id = ? LIMIT 1`, [body.config_id, body.workspace_id]);
        }
        else {
            config = await queryOne(`SELECT * FROM post_content_configs WHERE workspace_id = ? AND is_active = 1 LIMIT 1`, [body.workspace_id]);
        }
        if (!config) {
            return reply.send({
                success: true,
                data: {
                    compiled_system_prompt: "No active post content config found. Please configure your Voice, SOP, and System Prompt.",
                    sources: { training_posts: [], sop_chunks: [] },
                },
            });
        }
        // Fetch training posts
        const examplePostIds = safeJsonParse(config.voice_example_post_ids, []);
        let trainingPosts = [];
        if (examplePostIds.length > 0) {
            const [posts] = await fastify.db.query(`SELECT id, content, likes FROM feed_training_posts WHERE id IN (${examplePostIds.map(() => "?").join(",")})`, examplePostIds);
            trainingPosts = posts.map((p) => ({
                id: p.id,
                content: p.content ?? "",
                likes: p.likes,
            }));
        }
        // Build the preview prompt (sop_content is stored directly as markdown text)
        // Docs tagged for content creation add rules next to the inline SOP (migration 66); previews do not note usage
        const docRules = await loadContentDocRules(body.workspace_id, "content_creation", { recordUsage: false });
        const compiled = buildPreviewPrompt(docRules.text ? { ...config, sop_content: [config.sop_content, docRules.text].filter(Boolean).join("\n\n") } : config, trainingPosts);
        return reply.send({
            success: true,
            data: {
                config_id: config.id,
                config_name: config.name,
                compiled_system_prompt: compiled,
                sources: {
                    training_posts: trainingPosts,
                },
            },
        });
    });
};
// ---------------------------------------------------------------------------
// Prompt builder helper (mirrors what generate-post.service.ts uses)
// ---------------------------------------------------------------------------
function buildPreviewPrompt(config, trainingPosts) {
    const lines = [];
    lines.push("You are a LinkedIn ghostwriter.");
    lines.push("Output the post body only — no preamble, no 'Here is your post'.");
    // Voice
    if (config.voice_tone) {
        lines.push(`\nVoice tone: ${config.voice_tone}`);
    }
    if (config.voice_audience) {
        lines.push(`Target audience: ${config.voice_audience}`);
    }
    if (config.voice_prompt) {
        lines.push(`\nVoice description: ${config.voice_prompt}`);
    }
    // Forbidden words
    if (config.forbidden_words) {
        const words = config.forbidden_words.split(",").map((w) => w.trim()).filter(Boolean);
        if (words.length > 0) {
            lines.push(`\nNever use these words or phrases: ${words.join(", ")}`);
        }
    }
    // Required elements
    if (config.required_elements) {
        const elements = config.required_elements.split(",").map((e) => e.trim()).filter(Boolean);
        if (elements.length > 0) {
            lines.push(`\nPost must include: ${elements.join(", ")}`);
        }
    }
    // SOP — stored as plain markdown text
    lines.push(`\nPost format: ${config.post_format}`);
    lines.push(`Post style: ${config.post_style}`);
    if (config.sop_content) {
        lines.push("\nWriter's SOP (follow these structural rules exactly):");
        lines.push(config.sop_content.trim());
    }
    // Training posts (voice examples)
    if (trainingPosts.length > 0) {
        lines.push("\n\nThese are example posts from the writer's previous viral content. Use them as STYLE reference only — do NOT copy content:");
        for (const post of trainingPosts) {
            lines.push(`\n--- Example (${post.likes} likes) ---`);
            lines.push(post.content.slice(0, 500));
        }
    }
    // User system prompt override
    if (config.system_prompt) {
        lines.push(`\n\nAdditional instructions from the writer:\n${config.system_prompt}`);
    }
    return lines.join("\n");
}
export default postContentConfigRoutes;
