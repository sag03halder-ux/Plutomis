/**
 * Post Generation Service — Phase 11
 *
 * Enhancements over v1:
 * - Loads `post_content_config` (Voice + SOP + System Prompt) per workspace
 * - Reads training posts from `feed_training_posts` as style examples
 * - Reads SOP chunks from `sop_chunks` for structural rules
 * - Builds the system prompt dynamically from the user's config
 *
 * Priority: post_content_config > template > built-in defaults
 */
import { queryOne, execute, query } from "@plutomis/db";
import { isStyleExample } from "../../lib/style-examples.js";
import { postDraftDayKey, postDraftLimitMessage, postDraftsUsed, releasePostDraftSlot, reservePostDraftSlot } from "../../lib/post-draft-usage.js";
import { miniMaxChatJson, MINIMAX_MODEL } from "../ai/minimax.js";
import { openAiChatJson, POST_DRAFT_OPENAI_MODEL } from "../ai/openai-trends.js";
import { draftPost } from "../ai/post-draft.js";
import { reserveCredits, withUsageScope } from "../ai-credits/meter.js";
import { randomUUID } from "node:crypto";
import { loadContentDocRules } from "../docs-brain/content-rules.js";
const DEFAULT_DAILY_QUOTA = Number.isFinite(Number(process.env.ML_DAILY_QUOTA))
    ? Number(process.env.ML_DAILY_QUOTA)
    : 200;
// ---------------------------------------------------------------------------
// Which model drafts the post. OpenAI gpt-5.4-mini by default; set
// POST_DRAFT_PROVIDER=minimax to go back to MiniMax. Read per call so it can
// be switched without a restart in tests.
// ---------------------------------------------------------------------------
export function postDraftProvider() {
    return process.env.POST_DRAFT_PROVIDER === "minimax"
        ? { name: "minimax", model: MINIMAX_MODEL, chatJson: miniMaxChatJson }
        : { name: "openai", model: POST_DRAFT_OPENAI_MODEL, chatJson: (o) => openAiChatJson({ ...o, model: POST_DRAFT_OPENAI_MODEL }) };
}
/** One call shape for both providers: MiniMax has no separate system message, so it is folded into the prompt. */
export function draftJson(provider, { system, prompt, ...rest }) {
    return provider.name === "minimax"
        ? provider.chatJson({ ...rest, prompt: `${system}\n\n${prompt}` })
        : provider.chatJson({ ...rest, system, prompt });
}
/**
 * Add the model's hashtags to the post, except ones the body already has: the
 * model often writes them into the text and also lists them, which produced
 * "#SaaS #Cybersecurity #SaaS #Cybersecurity" at the end of real drafts.
 */
export function appendMissingHashtags(content, hashtags) {
    const have = new Set((content.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.toLowerCase()));
    const tags = [];
    for (const h of hashtags.filter(Boolean)) {
        const tag = h.startsWith("#") ? h : `#${h.replace(/\s+/g, "")}`;
        const key = tag.toLowerCase();
        if (have.has(key))
            continue;
        have.add(key);
        tags.push(tag);
    }
    return tags.length ? `${content.trim()}\n\n${tags.slice(0, 5).join(" ")}` : content;
}
// ---------------------------------------------------------------------------
// Safe JSON parse
// ---------------------------------------------------------------------------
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
// Build the enriched system prompt from post_content_config
// ---------------------------------------------------------------------------
export function buildEnrichedSystemPrompt(config) {
    const parts = [];
    // Base role
    parts.push(
      "You're a real person sharing a take on something you noticed — not a marketer, not a copywriter, not selling anything.",
      "Write the way you'd talk to one smart friend over coffee. Plain language. No polish, no pep.",
      "Output the post body only — no preamble, no 'Here's your post:', no surrounding quotes.",
      "Never use em-dashes (—) or en-dashes (–). Use commas or rewrite the sentence."
    );
    // Voice: tone
    if (config.voice_tone) {
        parts.push(`\nVoice tone: ${config.voice_tone}`);
    }
    // Voice: audience
    if (config.voice_audience) {
        parts.push(`Target audience: ${config.voice_audience}`);
    }
    // Voice: free-text description
    if (config.voice_prompt) {
        parts.push(`\nVoice description:\n${config.voice_prompt.trim()}`);
    }
    // Forbidden words (Phase 11)
    if (config.forbidden_words) {
        const words = config.forbidden_words
            .split(",")
            .map((w) => w.trim())
            .filter(Boolean);
        if (words.length > 0) {
            parts.push(`\nFORBIDDEN — never use these words or phrases:\n${words.map((w) => `  - ${w}`).join("\n")}`);
        }
    }
    // Required elements (Phase 11)
    if (config.required_elements) {
        const elements = config.required_elements
            .split(",")
            .map((e) => e.trim())
            .filter(Boolean);
        if (elements.length > 0) {
            const descriptions = {
                hook: "an opening line that's specific and earns attention without clickbait",
                stat: "a single concrete number — not a vague percentage range",
                question: "a question the reader might genuinely want to answer",
                cta: "an invitation to react, share a counter-take, or try something specific",
                story: "a short true-feeling scene with one concrete detail",
                emoji: "at most one or two emoji — only where they add, never as decoration",
            };
            parts.push(`\nRequired post elements (only use if they fit naturally — never force them):\n${elements.map((e) => `  - ${e}: ${descriptions[e] ?? e}`).join("\n")}`);
        }
    }
    // SOP: format + style
    parts.push(`\nPost format: ${config.post_format || "story"}`);
    parts.push(`Post style: ${config.post_style || "conversational"}`);
    // SOP: markdown text written by the user
    if (config.sop_content) {
        parts.push(`\nWriter's SOP (follow these structural rules exactly):\n${config.sop_content.trim()}`);
    }
    // User's custom system prompt override (Phase 11)
    if (config.system_prompt) {
        parts.push(`\nAdditional instructions from the writer:\n${config.system_prompt.trim()}`);
    }
    return parts.join("\n");
}
// ---------------------------------------------------------------------------
// Load training posts for voice reference
// ---------------------------------------------------------------------------
export async function loadTrainingPosts(db, config) {
    const maxPosts = config.max_training_posts_to_read ?? 0;
    if (maxPosts === 0)
        return [];
    // Option 1: specific example post IDs chosen by the user
    const exampleIds = safeJsonParse(config.voice_example_post_ids, []);
    if (exampleIds.length > 0) {
        const placeholders = exampleIds.map(() => "?").join(",");
        const [rows] = await db.query(`SELECT id, content, likes, author_name FROM feed_training_posts
       WHERE id IN (${placeholders}) AND content IS NOT NULL AND content != ''
       ORDER BY likes DESC LIMIT ?`, [...exampleIds, maxPosts]);
        return rows;
    }
    // Option 2: top posts by engagement (workspace-scoped, then global). A niche rarely has many posts over the like threshold, so when fewer than
    // two clear it the best-performing ones are used. Requests and job posts ("Looking for an agency", "We're hiring") get comments from vendors,
    // not readers, and teach nothing about writing: they are left out.
    const minLikes = config.min_training_post_likes ?? 300;
    const pick = async (likes: number) => {
        const [rows] = await db.query(`SELECT id, content, likes, author_name FROM feed_training_posts
         WHERE (workspace_id = ? OR workspace_id IS NULL)
           AND likes >= ?
           AND content IS NOT NULL AND content != ''
         ORDER BY total_engagement DESC, likes DESC
         LIMIT ?`, [config.workspace_id, likes, maxPosts * 3]);
        return (rows as any[]).filter((r) => isStyleExample(r.content)).slice(0, maxPosts);
    };
    const strict = await pick(minLikes);
    return strict.length >= 2 ? strict : pick(Math.min(minLikes, 50));
}

// ---------------------------------------------------------------------------
// Main function
// ---------------------------------------------------------------------------
/**
 * Daily AI post-draft limit for a workspace (shared by trend drafts, agent drafts, Refine and Compose): ML_DAILY_QUOTA, default 200.
 * Counted in its own table (post_draft_daily_usage, migration 197), not in the lead analysis tracker: the lead job rewrote that row's
 * quota to the daily connection limit (14), which blocked post writing.
 *
 * The slot is taken here, atomically, so two clicks at the limit cannot both pass. The caller then calls spend() when the draft came out
 * (the slot stays used) and release() in a finally (gives the slot back unless spend() ran). Only drafts that came out count, as before.
 */
export async function checkDraftQuota(db, workspaceId, log) {
    const day = postDraftDayKey();
    const quota = DEFAULT_DAILY_QUOTA;
    if (!(await reservePostDraftSlot(workspaceId, day, quota))) {
        const used = await postDraftsUsed(workspaceId, day).catch(() => quota);
        log?.warn({ workspace_id: workspaceId, used, quota }, "[generatePost] quota exceeded");
        return { ok: false, used, quota, message: postDraftLimitMessage(quota) };
    }
    let settled = false;
    return {
        ok: true,
        quota,
        spend: async () => { settled = true; },
        release: async () => {
            if (settled) return;
            settled = true;
            await releasePostDraftSlot(workspaceId, day).catch((err) => log?.warn({ workspace_id: workspaceId, err: String(err) }, "[generatePost] could not give the draft slot back"));
        },
    };
}
/** Brand Voice, ICP sentence and style examples for a workspace: everything drafting needs besides the request. */
export async function loadDraftContext(db, workspaceId, configId = null) {
    let config = null;
    if (configId) {
        config = await queryOne(`SELECT * FROM post_content_configs WHERE id = ? AND workspace_id = ? LIMIT 1`, [configId, workspaceId]);
    }
    if (!config) {
        config = await queryOne(`SELECT * FROM post_content_configs WHERE workspace_id = ? AND is_active = 1 LIMIT 1`, [workspaceId]);
    }
    const trainingPosts = config ? await loadTrainingPosts(db, config) : [];
    // Docs tagged for content creation add post structure rules next to the inline SOP (migration 66); the inline SOP is untouched
    const docRules = await loadContentDocRules(workspaceId, "content_creation");
    if (docRules.text) {
        config = config
            ? { ...config, sop_content: [config.sop_content, docRules.text].filter(Boolean).join("\n\n") }
            : { workspace_id: workspaceId, sop_content: docRules.text };
    }
    let audience = null;
    try {
        const row = await queryOne(`SELECT icp FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
        audience = row?.icp ? JSON.parse(row.icp)?.summary || null : null;
    }
    catch {
        audience = null; // the table is created by migration 31; drafting works without it
    }
    return { config, trainingPosts, audience: audience ?? config?.voice_audience ?? null, perspective: await loadPerspective(workspaceId) };
}

/**
 * The author's own point of view from the Business Profile (2026-11-20): what their audience struggles with and their angle, from the primary
 * ICP segment. The customer wrote them, so a post may say them as the author's view. Posts that do well take a position; a writer that only
 * has the news can only repeat it. Null when there is no profile.
 */
export async function loadPerspective(workspaceId: string): Promise<{ pains: string[]; angle: string | null } | null> {
    try {
        const rows = (await query(`SELECT pains, angle, is_primary FROM business_icp_segments WHERE workspace_id = ? ORDER BY is_primary DESC, position ASC, created_at ASC LIMIT 1`, [workspaceId])) as any[];
        const r = rows[0];
        if (!r) return null;
        let pains: string[] = [];
        try { pains = (typeof r.pains === "string" ? JSON.parse(r.pains) : r.pains) ?? []; } catch { pains = []; }
        pains = (Array.isArray(pains) ? pains : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 5);
        const angle = r.angle ? String(r.angle).trim().slice(0, 500) : null;
        return pains.length || angle ? { pains, angle } : null;
    } catch {
        return null; // drafting works without a Business Profile
    }
}
/**
 * Write a post and save it as a `review` draft. From a trend (`trend_id`) or from
 * a topic the user gave (`topic`). The writing itself is draftPost() in
 * ai/post-draft.ts: the post-writer skill plus the chosen hook formula's own
 * section, in the workspace Brand Voice. Optional: formula_code (F1-F20), goal,
 * length, angle_code (A1-A10), tone, direction.
 */
export async function generatePostFromTrend(db, log, input) {
    // 1. Quota: a slot is taken now and given back unless a draft is saved
    const quota = await checkDraftQuota(db, input.workspace_id, log);
    if (!quota.ok)
        return { ok: false, reason: "quota_exceeded", error: quota.message };
    try {
        return await writeDraft(db, log, input, quota);
    }
    finally {
        await quota.release();
    }
}
async function writeDraft(db, log, input, quota) {
    // 2. Load the trend (or require a topic)
    let trend = null;
    if (input.trend_id) {
        trend = await queryOne(`SELECT * FROM trending_topics WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.trend_id, input.workspace_id]);
        if (!trend)
            return { ok: false, reason: "trend_not_found" };
        if (trend.expires_at && new Date(trend.expires_at) < new Date()) {
            return { ok: false, reason: "trend_expired" };
        }
    }
    else if (!input.topic?.trim()) {
        return { ok: false, reason: "no_topic" };
    }
    // 3. Brand Voice, ICP and style examples, then the legacy template
    const { config, trainingPosts, audience, perspective } = await loadDraftContext(db, input.workspace_id, input.post_content_config_id);
    let template = null;
    if (input.template_id) {
        template = await queryOne(`SELECT * FROM post_templates WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.template_id, input.workspace_id]);
    }
    const includeHashtags = template ? template.include_hashtags === 1 : config ? config.default_include_hashtags === 1 : true;
    // 4. Write it. AI credits (off unless switched on): one draft is one charge, given back when the model fails; with none left in enforce mode nothing is written.
    const credit = await reserveCredits({ workspaceId: input.workspace_id, userId: input.user_id ?? null, action: "content.post_draft", idempotencyKey: `post-draft:${randomUUID()}`, entity: input.trend_id ? { type: "trend", id: String(input.trend_id) } : null }, { log });
    if (credit.blocked)
        return { ok: false, reason: "credits_exhausted" };
    const provider = postDraftProvider();
    const started = Date.now();
    const draft = await withUsageScope(credit, { workspaceId: input.workspace_id, action: "content.post_draft" }, () => draftPost({
        topic: input.topic,
        trend,
        formulaCode: input.formula_code,
        goal: input.goal,
        length: input.length,
        angleCode: input.angle_code,
        tone: input.tone ?? template?.tone ?? config?.voice_tone,
        direction: input.direction,
        audience,
        perspective,
    }, {
        voiceConfig: config,
        examples: trainingPosts,
        template: template?.template_text || null,
        allowHashtags: includeHashtags,
        log,
        provider,
    }));
    if (!draft.ok) {
        await credit.refund("The draft was not written");
        log.error({ reason: draft.reason, trend_id: input.trend_id }, "[generatePost] draft failed");
        return { ok: false, reason: draft.reason === "model_failed" ? "groq_failed" : draft.reason };
    }
    const generation_time_ms = Date.now() - started;
    // 5. Save the draft (status review: never published automatically)
    const id = randomUUID();
    const promptLog = JSON.stringify({ system: draft.system, user: draft.prompt });
    await execute(`INSERT INTO generated_posts
       (id, workspace_id, user_id, trend_id, template_id, post_content_config_id,
        content, prompt_used, post_type, primary_topic, model_used,
        generation_time_ms, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'review', NOW(3), NOW(3))`, [
        id,
        input.workspace_id,
        input.user_id,
        input.trend_id ?? null,
        input.template_id ?? null,
        config?.id ?? null,
        draft.content,
        promptLog,
        draft.formula?.code ?? template?.template_type ?? config?.post_format ?? "default",
        (trend?.topic_title ?? input.topic ?? "").slice(0, 255),
        draft.model,
        generation_time_ms,
    ]);
    await execute(`INSERT INTO post_generation_history
       (id, workspace_id, generated_post_id, trend_id, template_id, action, new_status, created_at)
     VALUES (?, ?, ?, ?, ?, 'generated', 'review', NOW(3))`, [randomUUID(), input.workspace_id, id, input.trend_id ?? null, input.template_id ?? null]);
    if (input.trend_id) {
        await execute(`UPDATE trending_topics SET status = 'used' WHERE id = ? AND status = 'active'`, [input.trend_id]);
    }
    await quota.spend();
    log.info({
        generated_post_id: id,
        trend_id: input.trend_id ?? null,
        formula: draft.formula?.code ?? null,
        config_id: config?.id ?? "none",
        training_posts_used: trainingPosts.length,
        generation_time_ms,
    }, "[generatePost] done");
    return {
        ok: true,
        generated_post_id: id,
        content: draft.content,
        formula: draft.formula,
        needs_input: draft.needs_input,
        unverified_numbers: draft.unverified_numbers,
        unsupported_removed: draft.unsupported_removed,
        short_on_material: draft.short_on_material,
        model: draft.model,
        generation_time_ms,
    };
}
