import { OpenAI } from "@posthog/ai/openai";
import { posthogAI } from "./posthog-ai-client.js";
import { runGroqChatWith429Retry } from "./groq-retry.js";
import { gateModelCall, reportModelUsage } from "../services/ai-credits/meter.js";
const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const DEFAULT_NVIDIA_MODEL = "mistralai/mistral-large-3-675b-instruct-2512";
const DEFAULT_GROQ_MODEL = "llama-3.1-8b-instant";
export function resolveProfileAnalysisProvider() {
    const raw = (process.env.PROFILE_ANALYSIS_LLM_PROVIDER || "nvidia")
        .toLowerCase()
        .trim();
    return raw === "groq" ? "groq" : "nvidia";
}
export function profileAnalysisProviderLabel() {
    return resolveProfileAnalysisProvider() === "groq" ? "Groq" : "NVIDIA NIM";
}
function modelForProvider(provider) {
    if (provider === "groq") {
        return (process.env.PROFILE_ANALYSIS_GROQ_MODEL ||
            process.env.GROQ_PROFILE_MODEL ||
            DEFAULT_GROQ_MODEL);
    }
    return process.env.PROFILE_ANALYSIS_NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL;
}
function maxTokensForProvider(provider) {
    const n = parseInt(process.env.PROFILE_ANALYSIS_MAX_TOKENS || "", 10);
    if (Number.isFinite(n) && n > 0)
        return Math.min(n, 8192);
    return provider === "groq" ? 1200 : 2048;
}
export function profileJsonMaxCharsForProvider(provider = resolveProfileAnalysisProvider()) {
    const n = parseInt(process.env.PROFILE_ANALYSIS_MAX_PROFILE_CHARS || "", 10);
    if (Number.isFinite(n) && n > 0)
        return n;
    return provider === "groq" ? 4000 : 8000;
}
function createClient(provider) {
    if (provider === "groq") {
        const apiKey = process.env.GROQ_API_KEY;
        if (!apiKey)
            throw new Error("GROQ_API_KEY is not set");
        return new OpenAI({ apiKey, baseURL: GROQ_BASE_URL, posthog: posthogAI });
    }
    const apiKey = process.env.NVIDIA_API_KEY;
    if (!apiKey)
        throw new Error("NVIDIA_API_KEY is not set");
    return new OpenAI({ apiKey, baseURL: NVIDIA_BASE_URL, posthog: posthogAI });
}
export function parseJsonFromLlmContent(content) {
    if (content == null || content === "") {
        throw new Error("Empty LLM response");
    }
    let text = String(content);
    // Strip thinking/reasoning blocks that MiniMax-M2 sometimes emits (XML-style tags)
    while (true) {
        const o = text.indexOf("<think>");
        if (o === -1)
            break;
        const c = text.indexOf("</think>", o);
        if (c === -1)
            break;
        text = text.slice(0, o) + text.slice(c + 8);
    }
    text = text.replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, "");
    // Strip markdown fences that may wrap the JSON
    text = text.replace(/^```(?:json)?\s*/im, "").replace(/\s*```\s*$/im, "");
    // Find first { and last } using brace-counting (string-aware)
    // This is immune to any formatting (fences, whitespace, extra text around JSON)
    const firstBrace = text.indexOf("{");
    if (firstBrace === -1)
        throw new Error("No JSON object in LLM response");
    let depth = 0;
    let inString = false;
    let escape = false;
    let lastGood = -1;
    for (let i = firstBrace; i < text.length; i++) {
        const ch = text[i];
        if (escape) {
            escape = false;
            continue;
        }
        if (ch === "\\") {
            escape = true;
            continue;
        }
        if (ch === '"') {
            inString = !inString;
            continue;
        }
        if (inString)
            continue;
        if (ch === "{") {
            depth++;
            lastGood = i;
        }
        else if (ch === "}") {
            depth--;
            lastGood = i;
            if (depth === 0)
                break;
        }
    }
    if (depth !== 0 || lastGood === -1) {
        throw new Error("No JSON object in LLM response");
    }
    return JSON.parse(text.slice(firstBrace, lastGood + 1));
}
export function classifyLlmError(error) {
    const err = error;
    const message = err?.message || String(error);
    const status = err?.status;
    const isRequestTooLarge = status === 413 ||
        /\b413\b/.test(message) ||
        /request too large/i.test(message) ||
        /reduce your message size/i.test(message) ||
        (/tokens per minute/i.test(message) &&
            /requested/i.test(message) &&
            /limit/i.test(message));
    if (isRequestTooLarge) {
        return { kind: "request_too_large", message };
    }
    const is429 = status === 429 ||
        /\b429\b/.test(message) ||
        (/rate limit/i.test(message) && !isRequestTooLarge) ||
        message.includes("TPD") ||
        (message.includes("RPM") && !/requested/i.test(message));
    if (is429) {
        return { kind: "rate_limited", message };
    }
    return { kind: "other", message };
}
export async function runProfileAnalysisChat(params) {
    const log = params.log ?? (() => { });
    const provider = resolveProfileAnalysisProvider();
    const client = createClient(provider);
    const model = modelForProvider(provider);
    const max_tokens = maxTokensForProvider(provider);
    const temperature = provider === "groq" ? 0.3 : 0.15;
    log(`Calling ${profileAnalysisProviderLabel()} (model=${model}, max_tokens=${max_tokens})`);
    await gateModelCall();
    const startedAt = Date.now();
    const traceId = crypto.randomUUID();
    const call = async () => {
        const completion = await client.chat.completions.create({
        model,
        messages: [
            { role: "system", content: params.systemPrompt },
            { role: "user", content: params.userPrompt },
        ],
        max_tokens,
        temperature,
        stream: false,
        posthogTraceId: traceId,
        posthogProperties: { $ai_session_id: traceId, $ai_provider: provider },
        });
        reportModelUsage({ provider, model, tokensIn: completion.usage?.prompt_tokens, tokensOut: completion.usage?.completion_tokens, latencyMs: Date.now() - startedAt });
        return completion;
    };
    if (provider === "groq") {
        return runGroqChatWith429Retry(call, { log });
    }
    return call();
}
