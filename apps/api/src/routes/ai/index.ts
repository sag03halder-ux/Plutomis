import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { generateGroqResponseText, generateInsightfulComment, groqChatJson, createGroqClient, GROQ_JSON_MODEL, GROQ_REWRITE_MODEL, cleanThinkTags, } from "../../services/ai/index.js";
import { lowReasoning, plainHyphens, stripDashes } from "../../services/ai/groq.js";
import { captureAiMessageSent } from "../../lib/posthog-capture.js";
import { skillRules } from "../../services/ai/skill-rules.js";
import { GOALS, postOptions } from "../../services/ai/post-types.js";
import { draftPost } from "../../services/ai/post-draft.js";
import { checkDraftQuota, loadDraftContext } from "../../services/trends/generate-post.service.js";
import { deferCreditsForRoutes, isCreditsExhausted } from "../../services/ai-credits/meter.js";
const aiRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // AI credits (off unless switched on): the first model call of a request is charged, at the rate of what the route does
    deferCreditsForRoutes(fastify, (request) => {
        const url = String(request.routeOptions?.url ?? "");
        return { action: url.endsWith("/draft-post") ? "content.post_draft" : url.endsWith("/generate-comment") ? "content.comment" : "content.message" };
    });
    fastify.post("/api/v1/ai/generate-text", async (request, reply) => {
        const body = z
            .object({
            prompt: z.string().min(1),
            system: z.string().optional(),
            max_tokens: z.number().int().min(1).max(4000).optional(),
            temperature: z.number().min(0).max(2).optional(),
        })
            .parse(request.body);
        try {
            const result = await generateGroqResponseText({ prompt: body.prompt, posthogDistinctId: request.auth.userId }, fastify.log);
            captureAiMessageSent(fastify, request, {});
            return reply.send({
                success: true,
                data: {
                    text: result.generatedText,
                    generatedText: result.generatedText,
                    model: "openai/gpt-oss-120b",
                    warning: result.warning,
                },
            });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const message = err instanceof Error ? err.message : "AI generation failed";
            return reply.code(503).send({ success: false, error: message });
        }
    });
    /**
     * /api/v1/ai/generate — general-purpose text generation that RESPECTS
     * the caller's system prompt. Use this for the multi-agent post
     * generation pipeline (post writer agent).
     *
     * Distinct from /ai/generate-text which is hardcoded as a rephraser.
     * Distinct from /ai/chat which forces JSON output (uses response_format).
     *
     * Default model: openai/gpt-oss-120b (the only general-purpose model
     * currently available on this Groq account — the 70B llama was
     * decommissioned). With a properly framed system prompt + completion
     * pattern, the 120B model works for our use case.
     */
    fastify.post("/api/v1/ai/generate", async (request, reply) => {
        const body = z
            .object({
            prompt: z.string().min(1),
            system: z.string().optional(),
            // Appends writing rules read from the skill files to the system prompt.
            skills: z.enum(["post", "edit", "humanize"]).optional(),
            model: z.string().optional(),
            max_tokens: z.number().int().min(1).max(4000).optional(),
            temperature: z.number().min(0).max(2).optional(),
        })
            .parse(request.body);
        const client = createGroqClient();
        if (!client) {
            request.log.warn("[ai] GROQ_API_KEY is not set, so the AI request was refused");
            return reply.code(503).send({ success: false, error: "AI is not set up on this server yet. Ask your administrator to add the AI key." });
        }
        const model = body.model ?? GROQ_REWRITE_MODEL;
        try {
            const messages = [];
            const system = `${body.system ?? ""}${body.skills ? skillRules(body.skills) : ""}`.trim();
            if (system)
                messages.push({ role: "system", content: system });
            messages.push({ role: "user", content: body.prompt });
            const completion = await client.chat.completions.create({
                messages,
                model,
                max_tokens: body.max_tokens ?? 2000,
                temperature: body.temperature ?? 0.6,
                ...lowReasoning(model),
            });
            let text = plainHyphens(cleanThinkTags(completion.choices[0]?.message?.content ?? ""));
            // Writing calls (skills set) follow the no-dash rule even when the model slips.
            if (body.skills)
                text = stripDashes(text);
            captureAiMessageSent(fastify, request, {});
            return reply.send({
                success: true,
                data: {
                    text,
                    generatedText: text,
                    model,
                },
            });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const message = err instanceof Error ? err.message : "AI generation failed";
            return reply.code(503).send({ success: false, error: message });
        }
    });
    /**
     * The post types the skills define (hook formulas F1-F20, goals, lengths, founder
     * angles), read from the skill files. The Compose picker and the agent use the
     * same list.
     */
    fastify.get("/api/v1/ai/post-options", async (_request, reply) => {
        return reply.send({ success: true, data: postOptions() });
    });
    /**
     * Compose "Draft with AI". The same engine the agent and "Create post" use:
     * the post-writer skill plus the chosen formula's own section, in the workspace
     * Brand Voice, then a fact audit. Returns text for the editor; nothing is saved.
     */
    fastify.post("/api/v1/ai/draft-post", async (request, reply) => {
        const parsed = z
            .object({
            topic: z.string().trim().min(3).max(2000),
            formula_code: z.string().regex(/^F\d{1,2}$/i).optional(),
            goal: z.enum(GOALS).optional(),
            length: z.enum(["short", "medium", "long"]).optional(),
            angle_code: z.string().regex(/^A\d{1,2}$/i).optional(),
            tone: z.string().trim().max(40).optional(),
        })
            .safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ success: false, error: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") });
        }
        const body = parsed.data;
        const workspaceId = request.workspace.id;
        const quota = await checkDraftQuota(fastify.db, workspaceId, request.log);
        if (!quota.ok) {
            return reply.code(429).send({ success: false, reason: "quota_exceeded", code: "post_draft_daily_limit", error: quota.message });
        }
        try {
            const { config, trainingPosts, audience, perspective } = await loadDraftContext(fastify.db, workspaceId);
            const started = Date.now();
            const draft = await draftPost({
                topic: body.topic,
                formulaCode: body.formula_code,
                goal: body.goal,
                length: body.length,
                angleCode: body.angle_code,
                tone: body.tone,
                audience,
                perspective,
            }, { voiceConfig: config, examples: trainingPosts, allowHashtags: config ? config.default_include_hashtags === 1 : true, log: request.log });
            if (!draft.ok) {
                const status = draft.reason === "model_failed" ? 503 : 400;
                return reply.code(status).send({ success: false, error: { no_topic: "Enter a topic first.", unknown_formula: "That hook formula does not exist.", unknown_angle: "That angle does not exist.", model_failed: "The writing model failed. Try again in a moment." }[draft.reason] ?? "The draft could not be created." });
            }
            await quota.spend();
            captureAiMessageSent(fastify, request, {});
            return reply.send({
                success: true,
                data: {
                    content: draft.content,
                    formula: draft.formula,
                    needs_input: draft.needs_input,
                    unverified_numbers: draft.unverified_numbers,
                    short_on_material: draft.short_on_material,
                    model: draft.model,
                    generation_time_ms: Date.now() - started,
                },
            });
        }
        finally {
            await quota.release(); // gives the slot back unless the draft came out
        }
    });
    /**
     * /api/v1/ai/chat — JSON-mode completion. Forces response_format: json_object
     * so the model can't echo back prose. Used by the brief writer agent.
     *
     * Single message prompt (no system prompt — groqChatJson only takes a
     * prompt; for the brief writer we bake the system instructions into
     * the user prompt).
     *
     * Default model: openai/gpt-oss-120b (forced JSON output works with
     * this model via groqChatJson).
     */
    fastify.post("/api/v1/ai/chat", async (request, reply) => {
        const body = z
            .object({
            prompt: z.string().min(1),
            model: z.string().optional(),
            max_tokens: z.number().int().min(1).max(4000).optional(),
            temperature: z.number().min(0).max(2).optional(),
        })
            .parse(request.body);
        try {
            const result = await groqChatJson({
                prompt: body.prompt,
                model: body.model ?? GROQ_REWRITE_MODEL,
                maxTokens: body.max_tokens ?? 2000,
                temperature: body.temperature ?? 0.3,
                lowReasoning: true,
                posthogDistinctId: request.auth.userId,
            });
            captureAiMessageSent(fastify, request, {});
            // groqChatJson parses the JSON already; return it as both raw text
            // and structured data so the frontend can decide.
            return reply.send({
                success: true,
                data: {
                    text: typeof result === "string" ? result : JSON.stringify(result),
                    json: result,
                    model: body.model ?? GROQ_REWRITE_MODEL,
                },
            });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const message = err instanceof Error ? err.message : "AI chat failed";
            return reply.code(503).send({ success: false, error: message });
        }
    });
    fastify.post("/api/v1/ai/generate-comment", async (request, reply) => {
        const body = z
            .object({
            post_content: z.string().min(1),
            system_prompt: z.string().optional(),
            system: z.string().optional(),
            comment_text: z.string().optional(),
        })
            .parse(request.body);
        const systemPrompt = body.system_prompt ??
            body.system ??
            "Generate a short, conversational LinkedIn comment that adds insight and asks a thoughtful question.";
        const postContent = body.post_content || body.comment_text || "";
        if (!postContent) {
            return reply.code(400).send({ success: false, error: "post_content is required" });
        }
        try {
            const { generatedText } = await generateInsightfulComment({ system_prompt: systemPrompt, post_content: postContent, posthogDistinctId: request.auth.userId }, fastify.log);
            captureAiMessageSent(fastify, request, {});
            return reply.send({
                success: true,
                data: { text: generatedText, generatedText },
            });
        }
        catch (err) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: err.message, code: "ai_credits_exhausted" });
            const message = err instanceof Error ? err.message : "Comment generation failed";
            return reply.code(503).send({ success: false, error: message });
        }
    });
};
export default aiRoutes;
