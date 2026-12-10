/**
 * OpenAI client for the trends pipeline: the trend analyzer and trend post drafting.
 *
 * The trends feature was migrated from Groq to direct OpenAI on 2026-09-20
 * because the user requested OpenAI's gpt-oss-120b model for trend scoring.
 * All other AI features (chat, post rewrite, comments, profile analysis)
 * continue to use the Groq client at `groq.ts` and the MiniMax client at
 * `minimax.ts`. Do not import this module from non-trends code.
 * (Post drafting from a trend lives in the trends pipeline, so it uses this too.)
 */
import { OpenAI as PostHogOpenAI } from "@posthog/ai/openai";
import { gatewayEnabled } from "../llm-gateway/flags.js";
import { posthogAI } from "../../lib/posthog-ai-client.js";
import { parseJsonFromLlmContent } from "../../lib/profile-analysis-llm.js";
import { gateModelCall, reportModelUsage } from "../ai-credits/meter.js";
export const TRENDS_OPENAI_MODEL = process.env.TRENDS_OPENAI_MODEL || "gpt-5.4-mini";
export const POST_DRAFT_OPENAI_MODEL = process.env.POST_DRAFT_OPENAI_MODEL || "gpt-5.4-mini";
/**
 * The GPT-5 and o-series models reject `max_tokens` (they require
 * `max_completion_tokens`) and the o-series also rejects a custom temperature.
 * Older models (gpt-4o-mini, gpt-4.1-mini) still take `max_tokens`.
 */
export function openAiTokenParams(model, maxTokens, temperature) {
    const newStyle = /^(gpt-5|o\d)/.test(model);
    const noTemperature = /^o\d/.test(model);
    return {
        ...(newStyle ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
        ...(noTemperature ? {} : { temperature }),
    };
}
function createTrendsOpenAIClient() {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey)
        return null;
    // The @posthog/ai/openai wrapper is the standard instrumented client used elsewhere
    // in this codebase (see `minimax.ts` and `groq.ts`). Reusing it keeps PostHog
    // observability consistent across providers. It must be a static ES import:
    // this package is `"type": "module"`, where `require` does not exist (the
    // previous inline `require()` threw on every call and silently emptied trends).
    return new PostHogOpenAI({
        apiKey,
        // gpt-oss-120b is an open-weights model — when served via OpenAI's
        // dedicated endpoint for it the baseURL differs. Default to api.openai.com.
        baseURL: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
        posthog: posthogAI,
    });
}
export async function openAiChatJson(options) {
    // LLM gateway (default off): same prompt, model and output shape, see services/llm-gateway/call-sites.ts
    if (gatewayEnabled("trends.json")) {
        const { openAiChatJsonViaGateway } = await import("../llm-gateway/call-sites.js");
        return openAiChatJsonViaGateway(options);
    }
    const model = options.model || TRENDS_OPENAI_MODEL;
    const client = createTrendsOpenAIClient();
    if (!client)
        throw new Error("OPENAI_API_KEY is not set");
    await gateModelCall();
    const startedAt = Date.now();
    const traceId = crypto.randomUUID();
    const completion = await client.chat.completions.create({
        model,
        messages: [
            { role: "system", content: `${options.system ? `${options.system}\n\n` : ""}You must always respond with valid JSON only. No markdown, no explanation, no text outside the JSON object.` },
            { role: "user", content: options.prompt },
        ],
        ...openAiTokenParams(model, options.maxTokens ?? 4000, options.temperature ?? 0.2),
        response_format: { type: "json_object" },
        posthogDistinctId: options.posthogDistinctId,
        posthogTraceId: traceId,
        posthogProperties: { $ai_session_id: traceId, $ai_provider: "openai-trends" },
    });
    reportModelUsage({ provider: "openai", model, tokensIn: completion.usage?.prompt_tokens, tokensOut: completion.usage?.completion_tokens, latencyMs: Date.now() - startedAt });
    const raw = completion.choices[0]?.message?.content ?? "";
    try {
        return JSON.parse(raw);
    }
    catch {
        return parseJsonFromLlmContent(raw);
    }
}
