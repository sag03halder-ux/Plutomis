import { OpenAI } from "@posthog/ai/openai";
import { posthogAI } from "../../lib/posthog-ai-client.js";
import { parseJsonFromLlmContent } from "../../lib/profile-analysis-llm.js";
import { gateModelCall, reportModelUsage } from "../ai-credits/meter.js";
export const GROQ_REWRITE_MODEL = "openai/gpt-oss-120b";
/**
 * Model for AI trend analysis — llama-3.3-70b-versatile has 128k context window
 * vs llama-3.1-8b-instant's 8k. This lets us send 8,000+ chars per article
 * instead of 2,000, giving the AI real article bodies to work with.
 */
export const GROQ_JSON_MODEL = "llama-3.3-70b-versatile";
export function createGroqClient() {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey)
        return null;
    return new OpenAI({ apiKey, baseURL: "https://api.groq.com/openai/v1", posthog: posthogAI });
}
export function cleanThinkTags(text) {
    if (!text)
        return "";
    let cleaned = text.trim();
    cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    if (cleaned.startsWith("<think>")) {
        const thinkEnd = cleaned.indexOf("</think>");
        if (thinkEnd !== -1) {
            cleaned = cleaned.substring(thinkEnd + "</think>".length).trim();
        }
        else {
            const breaks = ["\n\n", "\n---\n", "\nOkay,", "\nSo,", "\nHey", "\nHi"];
            for (const b of breaks) {
                const idx = cleaned.indexOf(b);
                if (idx > 50) {
                    cleaned = cleaned.substring(idx).trim();
                    break;
                }
            }
            if (cleaned.startsWith("<think>"))
                return "";
        }
    }
    return cleaned.replace(/<\/?think>/gi, "").trim();
}
/**
 * gpt-oss-120b is a reasoning model. By default it spends ~1,300 of a
 * 1,000 to 1,500 token budget thinking, so about 1 in 3 writing calls ended with
 * finish_reason "length" and an empty or cut-off reply (the Compose edit
 * actions showed "AI returned empty result"). Measured on Groq: reasoning_effort
 * "low" cuts that to ~40 tokens and every reply completes. Only gpt-oss models
 * take the parameter.
 */
export function lowReasoning(model): { reasoning_effort?: "low" } {
    return /^openai\/gpt-oss/.test(String(model ?? "")) ? { reasoning_effort: "low" } : {};
}
/** The model sometimes emits a non-breaking hyphen inside words; use a plain one. */
export function plainHyphens(text) {
    return String(text ?? "").replace(/[\u2010\u2011]/g, "-");
}
/**
 * Product rule: no em or en dashes in anything we write for the user. Same
 * treatment generatePostFromTrend gives drafts; a numeric range keeps a hyphen.
 */
export function stripDashes(text) {
    return String(text ?? "")
        .replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1-$2")
        .replace(/\s*[\u2013\u2014]\s*/g, ", ")
        .replace(/\s+,/g, ",")
        .replace(/,\s*,/g, ",");
}
export function postProcessComment(text) {
    if (!text)
        return "";
    return text
        .replace(/[\u2010\u2011]/g, "-")
        .replace(/—/g, ", ")
        .replace(/–/g, ", ")
        .replace(/\s+,/g, ",")
        .replace(/,\s*,/g, ",")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/^["']|["']$/g, "")
        .replace(/^-\s*/, "")
        .replace(/\n+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}
export async function groqChatJson(options) {
    const client = createGroqClient();
    if (!client) {
        throw new Error("GROQ_API_KEY is not set");
    }
    // AI credits: the first model call of a metered action is charged here (a no-op outside one)
    await gateModelCall();
    const maxRetries = 3;
    let attempt = 0;
    const startedAt = Date.now();
    const traceId = crypto.randomUUID();
    // Groq's response_format: json_object rejects requests whose messages never
    // mention "json". Existing callers already do, and their messages are sent
    // untouched. Only a prompt that omits the word (e.g. /ai/chat) is wrapped
    // with a json-anchored system + user message.
    const messages = /json/i.test(options.prompt)
        ? [{ role: "user", content: options.prompt }]
        : [
            { role: "system", content: "You output JSON only. Output valid JSON matching the user's schema. No prose, no markdown fences." },
            { role: "user", content: `Output JSON for: ${options.prompt}` },
        ];
    while (attempt <= maxRetries) {
        try {
            const completion = await client.chat.completions.create({
                model: options.model ?? GROQ_JSON_MODEL,
                messages,
                response_format: { type: "json_object" },
                max_tokens: options.maxTokens ?? 2000,
                temperature: options.temperature ?? 0.5,
                // Opt-in: other callers (scoring, message generation) keep their behaviour.
                ...(options.lowReasoning ? lowReasoning(options.model ?? GROQ_JSON_MODEL) : {}),
                posthogDistinctId: options.posthogDistinctId,
                posthogTraceId: traceId,
                posthogProperties: { $ai_session_id: traceId, $ai_provider: "groq" },
            });
            reportModelUsage({ provider: "groq", model: options.model ?? GROQ_JSON_MODEL, tokensIn: completion.usage?.prompt_tokens, tokensOut: completion.usage?.completion_tokens, latencyMs: Date.now() - startedAt });
            const raw = completion.choices[0]?.message?.content ?? "";
            return parseJsonFromLlmContent(raw);
        }
        catch (err) {
            const error = err;
            attempt++;
            // 413 = Request too large (token limit exceeded) — do NOT retry on same prompt size
            // 429 = rate limited — retry with backoff
            const isRateLimit = error.status === 429 || error.code === "rate_limit_exceeded";
            const isTooLarge = error.status === 413;
            if (isTooLarge) {
                throw Object.assign(new Error(error.message ?? "Request too large"), { _tokenLimit: true });
            }
            if (isRateLimit && attempt <= maxRetries) {
                const waitMs = 2000 * Math.pow(2, attempt - 1) + 500;
                await new Promise((r) => setTimeout(r, waitMs));
                continue;
            }
            throw err;
        }
    }
    throw new Error("groqChatJson: max retries exceeded");
}
export async function generateGroqResponseText(input, log) {
    const { prompt } = input;
    if (!prompt) {
        return { generatedText: prompt, warning: "Empty prompt" };
    }
    const client = createGroqClient();
    if (!client) {
        return { generatedText: prompt, warning: "GROQ_API_KEY not set" };
    }
    await gateModelCall();
    const maxRetries = 3;
    let retryCount = 0;
    const startedAt = Date.now();
    const uniqueRequestSeed = `${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const traceId = crypto.randomUUID();
    while (retryCount <= maxRetries) {
        try {
            const chatCompletion = await client.chat.completions.create({
                messages: [
                    {
                        role: "system",
                        content: `You are a casual, friendly copywriter. Your ONLY task is to **REPHRASE** the user's text to sound like a REAL HUMAN texting a friend or colleague.

CRITICAL: DO NOT ANSWER QUESTIONS. DO NOT REPLY TO THE TEXT.
If the input is 'What is your name?', acceptable output is 'What's your name?' or 'Who am I speaking with?'.
BAD OUTPUT: 'I am an AI'.

Your goal is to provide a casual, natural variation of the input text.

RULES:
1. SOUND HUMAN: Write like you're texting a colleague. Casual contractions (it's, don't, I'm), simple words.
2. AVOID CORPORATE SPEAK: Never use phrases like "It's great to be in touch", "I hope this finds you well", "looking forward to connecting".
3. LENGTH: Output MUST be EQUAL OR SHORTER than input. Never add fluff.
4. FORMATTING: Preserve ALL line breaks exactly as given.
5. NO META: Output ONLY the raw text. No introductions, no quotes, no markdown.
6. NO GREETINGS/SIGNOFFS: Do NOT add "Hey", "Hi", "Hello", "Best", "Cheers" etc. UNLESS they are in the original text.

Request ID: ${uniqueRequestSeed}`,
                    },
                    {
                        role: "user",
                        content: `Rewrite the following text. Do NOT add any greetings like "Hi" or "Hey". Do NOT add any sign-offs like "Cheers". ONLY rewrite the content itself.

Content to rewrite:
"${prompt}"`,
                    },
                ],
                model: GROQ_REWRITE_MODEL,
                max_tokens: 1500,
                temperature: 0.7,
                presence_penalty: 0.7,
                frequency_penalty: 0.3,
                ...lowReasoning(GROQ_REWRITE_MODEL),
                posthogDistinctId: input.posthogDistinctId,
                posthogTraceId: traceId,
                posthogProperties: { $ai_session_id: traceId, $ai_provider: "groq" },
            });
            reportModelUsage({ provider: "groq", model: GROQ_REWRITE_MODEL, tokensIn: chatCompletion.usage?.prompt_tokens, tokensOut: chatCompletion.usage?.completion_tokens, latencyMs: Date.now() - startedAt });
            let generatedText = chatCompletion.choices[0]?.message?.content || "";
            generatedText = cleanThinkTags(generatedText);
            generatedText = generatedText
                .replace(/^(Here is|Sure,|Here's).+?\n/i, "")
                .replace(/^["']|["']$/g, "")
                .replace(/—/g, ", ")
                .replace(/–/g, ", ")
                .replace(/\s+,/g, ",")
                .replace(/,\s*,/g, ",")
                .replace(/\*([^*]+)\*/g, "$1")
                .replace(/^["']|["']$/g, "")
                .trim();
            if (!generatedText && retryCount < maxRetries) {
                retryCount++;
                continue;
            }
            log.info({ promptLength: prompt.length, resultLength: generatedText.length }, "[GROQ] Text generated");
            return { generatedText };
        }
        catch (error) {
            const err = error;
            log.warn({ attempt: retryCount + 1, error: err.message }, "[GROQ] Attempt failed");
            if (err.message?.includes("429") || err.message?.includes("Rate limit")) {
                if (retryCount < maxRetries) {
                    const waitTime = 2000 * Math.pow(2, retryCount) + 500;
                    await new Promise((resolve) => setTimeout(resolve, waitTime));
                    retryCount++;
                    continue;
                }
                return { generatedText: prompt, warning: "Rate limited - using original text" };
            }
            break;
        }
    }
    return { generatedText: prompt, warning: "AI generation failed - using original text" };
}
