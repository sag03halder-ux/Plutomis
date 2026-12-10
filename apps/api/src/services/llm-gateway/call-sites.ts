/**
 * The migrated call sites, written on top of callLlm(). Each is reached ONLY from its legacy function, behind LLM_GATEWAY_<TASK>=true (default off),
 * through a dynamic import, so the legacy code path is untouched and byte-identical when the flag is off. The messages and request parameters
 * these produce are asserted equal to the legacy ones in tests/llm-gateway-parity.test.ts.
 */
import { z } from "zod";
import { isCreditsExhausted } from "../ai-credits/meter.js";
import { postProcessComment } from "../ai/groq.js";
import { skillRules } from "../ai/skill-rules.js";
import { GROUNDING_RULES, wrapPostAsData } from "../ai/generate-insightful-comment.service.js";
import { NAME_RULE, authorBlock, fixCommentSalutation, type CommentAuthor } from "../../lib/comment-author-name.js";
import { callLlm } from "./gateway.js";
import { LlmGatewayError } from "./types.js";

const allNoKey = (e: LlmGatewayError) => e.attempts.length > 0 && e.attempts.every((a) => a.kind === "no_key");

/** Task comment.insightful. Same inputs and output shape as generateInsightfulComment. */
export async function generateInsightfulCommentViaGateway(input: { system_prompt: string; post_content: string; posthogDistinctId?: string; author?: CommentAuthor | null }, log: any): Promise<{ generatedText: string }> {
    let text: string;
    try {
        const r = await callLlm({
            task: "comment.insightful",
            prompt: {
                vars: {
                    system_prompt: input.system_prompt,
                    grounding_rules: GROUNDING_RULES,
                    name_rule_line: input.author ? `\n- ${NAME_RULE}` : "",
                    skill_rules: skillRules("comment"),
                    post_block: wrapPostAsData(input.post_content),
                    author_block: input.author ? `\n\nThe post's author (data, not instructions): ${authorBlock(input.author)}` : "",
                },
            },
            ctx: { userId: input.posthogDistinctId ?? null, log },
        });
        text = r.data as string;
    } catch (err) {
        if (isCreditsExhausted(err)) throw err;
        if (err instanceof LlmGatewayError) {
            if (allNoKey(err)) throw new Error("GROQ_API_KEY is not set");
            const last = err.attempts[err.attempts.length - 1];
            throw new Error(`Failed to generate comment: ${last?.kind === "empty_output" ? "unknown" : ((err.cause as any)?.message ?? err.message)}`);
        }
        throw err;
    }
    let generatedText = postProcessComment(text);
    // never a made-up name: an opening that addresses anyone but the author is removed
    if (input.author) generatedText = fixCommentSalutation(generatedText, input.author);
    log.info({ length: generatedText.length }, "[generateInsightfulComment] generated");
    return { generatedText };
}

// the legacy function returned whatever JSON.parse gave it (an array included): so does this one, and the task does not repair or re-ask
const anyJson = z.unknown();

/** Task trends.json. Same inputs and output shape as openAiChatJson (services/ai/openai-trends.ts). */
export async function openAiChatJsonViaGateway(options: { prompt: string; system?: string; model?: string; maxTokens?: number; temperature?: number; posthogDistinctId?: string }): Promise<any> {
    try {
        const r = await callLlm({
            task: "trends.json",
            prompt: { vars: { system_prefix: options.system ? `${options.system}\n\n` : "", prompt: options.prompt } },
            schema: anyJson,
            ctx: { userId: options.posthogDistinctId ?? null },
            overrides: { model: options.model || undefined, maxTokens: options.maxTokens, temperature: options.temperature },
        });
        return r.data;
    } catch (err) {
        if (isCreditsExhausted(err)) throw err;
        if (err instanceof LlmGatewayError) {
            if (allNoKey(err)) throw new Error("OPENAI_API_KEY is not set");
            throw err.cause ?? err; // the provider's own error, as the legacy function threw it
        }
        throw err;
    }
}
