/**
 * MiniMax AI client — text generation via chat completion v2
 *
 * API: https://api.minimax.io/v1/text/chatcompletion_v2
 * Compatible with OpenAI SDK.
 */
import { OpenAI } from "@posthog/ai/openai";
import { posthogAI } from "../../lib/posthog-ai-client.js";
import { gateModelCall, reportModelUsage } from "../ai-credits/meter.js";
import { parseJsonFromLlmContent } from "../../lib/profile-analysis-llm.js";
export const MINIMAX_MODEL = "MiniMax-M2.7";
export function createMiniMaxClient() {
    const apiKey = process.env.MINIMAX_API_KEY;
    if (!apiKey)
        return null;
    return new OpenAI({
        apiKey,
        baseURL: "https://api.minimax.io/v1",
        defaultHeaders: {
            "-stream": "false",
        },
        posthog: posthogAI,
    });
}
export async function miniMaxChatJson(options) {
    const client = createMiniMaxClient();
    if (!client)
        throw new Error("MINIMAX_API_KEY is not set");
    await gateModelCall();
    const startedAt = Date.now();
    const traceId = crypto.randomUUID();
    // Use plain text mode. MiniMax sometimes returns thinking blocks mixed with JSON
    // even with json_object mode. Use parseJsonFromLlmContent (brace-counting parser)
    // which reliably strips thinking blocks and extracts the JSON object.
    const completion = await client.chat.completions.create({
        model: MINIMAX_MODEL,
        messages: [
            { role: "system", content: "You must always respond with valid JSON only. No markdown, no explanation, no text outside the JSON object." },
            { role: "user", content: options.prompt },
        ],
        max_tokens: options.maxTokens ?? 2000,
        temperature: options.temperature ?? 0.5,
        response_format: { type: "json_object" },
        posthogDistinctId: options.posthogDistinctId,
        posthogTraceId: traceId,
        posthogProperties: { $ai_session_id: traceId, $ai_provider: "minimax" },
    });
    reportModelUsage({ provider: "minimax", model: MINIMAX_MODEL, tokensIn: completion.usage?.prompt_tokens, tokensOut: completion.usage?.completion_tokens, latencyMs: Date.now() - startedAt });
    const raw = completion.choices[0]?.message?.content ?? "";
    try {
        // Fast path: if raw is clean JSON, parse it directly
        return JSON.parse(raw);
    }
    catch {
        // Slow path: strip thinking blocks and extract JSON using brace-counting
        return parseJsonFromLlmContent(raw);
    }
}
// ---------------------------------------------------------------------------
// Plain text generation (mirrors generateGroqResponseText)
// ---------------------------------------------------------------------------
export async function generateMiniMaxResponseText(prompt, log) {
    if (!prompt.trim())
        return { generatedText: prompt, warning: "Empty prompt" };
    const client = createMiniMaxClient();
    if (!client)
        return { generatedText: prompt, warning: "MINIMAX_API_KEY not set" };
    const maxRetries = 3;
    let retryCount = 0;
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
6. NO GREETINGS/SIGNOFFS: Do NOT add "Hey", "Hi", "Hello", "Best", "Cheers" etc. UNLESS they are in the original text.`,
                    },
                    {
                        role: "user",
                        content: `Rewrite the following text. Do NOT add any greetings like "Hi" or "Hey". Do NOT add any sign-offs like "Cheers". ONLY rewrite the content itself.

Content to rewrite:
"${prompt}"`,
                    },
                ],
                model: MINIMAX_MODEL,
                max_tokens: 1500,
                temperature: 0.7,
                presence_penalty: 0.7,
                frequency_penalty: 0.3,
                posthogTraceId: traceId,
                posthogProperties: { $ai_session_id: traceId, $ai_provider: "minimax" },
            });
            let generatedText = chatCompletion.choices[0]?.message?.content ?? "";
            generatedText = generatedText
                .replace(/^(Here is|Sure,|Here's).+?\n/i, "")
                .replace(/^["']|["']$/g, "")
                .replace(/—/g, ", ")
                .replace(/–/g, ", ")
                .replace(/\s+,/g, ",")
                .replace(/,\s*,/g, ",")
                .replace(/\*([^*]+)\*/g, "$1")
                .trim();
            if (!generatedText && retryCount < maxRetries) {
                retryCount++;
                continue;
            }
            log.info({ promptLength: prompt.length, resultLength: generatedText.length }, "[MiniMax] Text generated");
            return { generatedText };
        }
        catch (error) {
            const err = error;
            log.warn({ attempt: retryCount + 1, error: err.message }, "[MiniMax] Attempt failed");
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
