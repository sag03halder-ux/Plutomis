/**
 * OpenAI client for the agent. Same PostHog-instrumented wrapper the other AI
 * clients use (groq.ts, minimax.ts). The model has its own setting, so pinning
 * TRENDS_OPENAI_MODEL does not affect the agent.
 */
import { OpenAI as PostHogOpenAI } from "@posthog/ai/openai";
import { posthogAI } from "../../lib/posthog-ai-client.js";

export const AGENT_MODEL = process.env.AGENT_OPENAI_MODEL || "gpt-5.4-mini";
/**
 * Building things (a campaign, a lead sheet, the whole setup) is a long chain of reads, drafts and a plan. The small model stopped after the first
 * two cards and never proposed the outreach plan; the larger one finished all of it. Everyday chat and content keep the small model.
 */
export const AGENT_BUILD_MODEL = process.env.AGENT_BUILD_OPENAI_MODEL || "gpt-5.4";
/** Output budget of one model call. GPT-5 models count their reasoning in it, so a plan with messages needs far more than a chat answer. */
export const AGENT_BUILD_MAX_TOKENS = 8000;

/**
 * Pluto talks to any OpenAI-compatible chat API. By default it is OpenAI (OPENAI_API_KEY, OPENAI_BASE_URL). To use another provider for the
 * Pluto only, set AGENT_API_KEY and AGENT_BASE_URL (for Mistral: https://api.mistral.ai/v1) together with AGENT_OPENAI_MODEL and
 * AGENT_BUILD_OPENAI_MODEL; every other feature keeps its own settings.
 */
export function agentEndpoint() {
    const apiKey = process.env.AGENT_API_KEY || process.env.OPENAI_API_KEY;
    const baseURL = process.env.AGENT_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
    return { apiKey, baseURL };
}

export function createAgentClient() {
    const { apiKey, baseURL } = agentEndpoint();
    if (!apiKey)
        return null;
    return new PostHogOpenAI({ apiKey, baseURL, posthog: posthogAI });
}

/**
 * GPT-5 and o-series models reject `max_tokens` (HTTP 400): they need
 * `max_completion_tokens`. Older chat models still take `max_tokens`.
 * (Same rule as openAiTokenParams in ai/openai-trends.ts; kept local so this
 * module does not depend on that PR.)
 */
export const agentTokenParams = (model, maxTokens) =>
    /^(gpt-5|o\d)/.test(model) ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens };
