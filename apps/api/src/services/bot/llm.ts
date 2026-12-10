/**
 * The model client of the bot pipeline: Groq through the same OpenAI-compatible client and PostHog wrapper the AI reply has always used.
 * One function (`groqLlm`) behind the `LlmFn` type, so the pipeline never imports a provider and tests inject a fake.
 *
 * Failures are surfaced, never swapped for another provider (a 429 is retried with backoff three times, anything else throws `LlmError`).
 * Nothing here logs a prompt or a reply: lead messages never reach a log line.
 */
import { randomUUID } from "node:crypto";
import { OpenAI } from "@posthog/ai/openai";
import { posthogAI } from "../../lib/posthog-ai-client.js";
import { routeModel, DEFAULT_WRITER_MODEL, type ModelTier } from "../../lib/bot-router.js";
import { gateModelCall, reportModelUsage } from "../ai-credits/meter.js";

export type ChatMsg = { role: "system" | "user" | "assistant"; content: string };
export type LlmRequest = {
    role: "classifier" | "writer";
    /** the writer's escalation tier (only used when BOT_WRITER_STRONG_MODEL is set, see lib/bot-router.ts) */
    tier?: ModelTier;
    messages: ChatMsg[];
    temperature: number;
    maxTokens: number;
    /** PostHog attribution */
    userId?: string | null;
    sessionId?: string | null;
    /** ask the provider for a JSON object (response_format json_object); the caller still validates the reply against its own schema */
    jsonMode?: boolean;
};
export type LlmResponse = { text: string; tokensIn: number; tokensOut: number; model: string };
export type LlmFn = (req: LlmRequest) => Promise<LlmResponse>;

export class LlmError extends Error {
    retryable: boolean;
    constructor(message: string, retryable: boolean) {
        super(message);
        this.name = "LlmError";
        this.retryable = retryable;
    }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The standard writer model (BOT_MODEL overrides it, as before). The per-role routing lives in lib/bot-router.ts. */
export function botModel(): string {
    return process.env.BOT_MODEL || DEFAULT_WRITER_MODEL;
}

/**
 * Where the model calls go. Groq by default (GROQ_API_KEY). Each group of callers can be pointed at another OpenAI-compatible provider, such as NVIDIA NIM
 * (https://integrate.api.nvidia.com/v1), with its own settings (model names are the provider's own):
 *   BOT_LLM_*    the reply bot, the AI follow-ups and the other bot-side callers:  BOT_LLM_API_KEY, BOT_LLM_BASE_URL, BOT_LLM_EXTRA_BODY, BOT_MODEL / BOT_WRITER_MODEL / BOT_CLASSIFIER_MODEL
 *   BRAIN_LLM_*  the Brain check and playbooks (long prompts):  BRAIN_LLM_API_KEY, BRAIN_LLM_BASE_URL, BRAIN_LLM_EXTRA_BODY, BRAIN_MODEL; anything not set falls back to BOT_LLM_*, then Groq
 * Groq's free tier allows 8,000 tokens a minute, which a Brain check or a playbook compile over a few long SOP docs exceeds ("413 Request too large").
 * A provider needs both its key and its URL; with only one of them set the group stays on Groq, so a typo cannot send traffic nowhere.
 */
export function llmEndpoint(env: NodeJS.ProcessEnv = process.env, prefix: "BOT_LLM" | "BRAIN_LLM" = "BOT_LLM"): { apiKey: string | undefined; baseURL: string; provider: "groq" | "custom"; prefix: string } {
    for (const pre of prefix === "BRAIN_LLM" ? ["BRAIN_LLM", "BOT_LLM"] : ["BOT_LLM"]) {
        const key = (env[`${pre}_API_KEY`] ?? "").trim();
        const url = (env[`${pre}_BASE_URL`] ?? "").trim();
        if (key && url) return { apiKey: key, baseURL: url.replace(/\/+$/, ""), provider: "custom", prefix: pre };
    }
    return { apiKey: env.GROQ_API_KEY, baseURL: "https://api.groq.com/openai/v1", provider: "groq", prefix: "" };
}

/**
 * Extra fields sent with every call to a custom provider, as a JSON object in <prefix>_EXTRA_BODY. NVIDIA's reasoning models spend the whole output
 * budget thinking and return an empty answer unless thinking is switched off:
 *   BRAIN_LLM_EXTRA_BODY={"chat_template_kwargs":{"enable_thinking":false}}
 * Ignored for Groq. Invalid JSON is ignored (nothing extra is sent).
 */
export function extraBody(env: NodeJS.ProcessEnv = process.env, prefix: string = "BOT_LLM"): Record<string, unknown> {
    const raw = (env[`${prefix}_EXTRA_BODY`] ?? "").trim();
    if (!raw) return {};
    try {
        const v = JSON.parse(raw);
        return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/**
 * A sliding-window pacer: at most `rpm` calls in any 60 seconds for one provider key, shared by every caller in this process. A call that would go over
 * waits for a slot instead of failing (the provider answers 429 past its limit). `now` and `sleep` are injectable for tests.
 */
const callTimes = new Map<string, number[]>();
export async function takeSlot(key: string, rpm: number, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = wait): Promise<number> {
    let waited = 0;
    for (;;) {
        const t = now();
        const recent = (callTimes.get(key) ?? []).filter((x) => t - x < 60_000);
        if (recent.length < rpm) {
            recent.push(t);
            callTimes.set(key, recent);
            return waited;
        }
        callTimes.set(key, recent);
        const ms = Math.max(50, 60_000 - (t - recent[0]!) + 20);
        waited += ms;
        await sleep(ms);
    }
}

/** The pace for a custom provider: <prefix>_RPM, default 38 (NVIDIA NIM allows 40 a minute, with nothing per day). 0 turns pacing off. */
export function providerRpm(env: NodeJS.ProcessEnv = process.env, prefix: string = "BOT_LLM"): number {
    const raw = (env[`${prefix}_RPM`] ?? "").trim();
    if (raw === "") return 38;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 38;
}

/**
 * The output budget for a custom provider: <prefix>_MAX_TOKENS when set (a reasoning model counts its thinking in it, so 4000 can leave nothing for the
 * answer; 16384 is what NVIDIA's own example uses), never less than what the caller asked for.
 */
export function outputBudget(asked: number, env: NodeJS.ProcessEnv = process.env, prefix: string = "BOT_LLM"): number {
    const n = Number((env[`${prefix}_MAX_TOKENS`] ?? "").trim());
    return Number.isFinite(n) && n > 0 ? Math.max(asked, Math.floor(n)) : asked;
}

function makeLlm(group: "BOT_LLM" | "BRAIN_LLM", modelEnv?: string): LlmFn {
    return async (req) => {
    const { apiKey, baseURL, provider, prefix } = llmEndpoint(process.env, group);
    if (!apiKey) throw new LlmError(provider === "groq" ? "GROQ_API_KEY is not set" : `${prefix}_API_KEY is not set`, false);
    const client = new OpenAI({ apiKey, baseURL, posthog: posthogAI });
    const route = routeModel({ role: req.role, tier: req.tier });
    const model = (modelEnv ? (process.env[modelEnv] ?? "").trim() : "") || route.model;
    const trace = randomUUID();
    await gateModelCall();
    const startedAt = Date.now();
    for (let attempt = 0; ; attempt++) {
        try {
            if (provider === "custom") { const rpm = providerRpm(process.env, prefix); if (rpm > 0) await takeSlot(`${baseURL}|${prefix}`, rpm); }
            const completion: any = await client.chat.completions.create({
                messages: req.messages,
                model,
                max_tokens: provider === "custom" ? outputBudget(req.maxTokens, process.env, prefix) : req.maxTokens,
                temperature: req.temperature,
                // Groq's reasoning models take this; another provider may reject an unknown field
                ...(provider === "groq" ? { reasoning_effort: route.reasoning } : extraBody(process.env, prefix)),
                ...(req.jsonMode ? { response_format: { type: "json_object" } } : {}),
                posthogDistinctId: req.userId ?? undefined,
                posthogTraceId: trace,
                posthogProperties: { $ai_session_id: req.sessionId ?? undefined, $ai_provider: provider === "groq" ? "groq" : new URL(baseURL).hostname, bot_role: req.role, bot_tier: route.tier },
            } as any);
            const tokensIn = Number(completion?.usage?.prompt_tokens ?? 0) || 0;
            const tokensOut = Number(completion?.usage?.completion_tokens ?? 0) || 0;
            reportModelUsage({ provider: provider === "groq" ? "groq" : new URL(baseURL).hostname, model, tokensIn, tokensOut, latencyMs: Date.now() - startedAt });
            return {
                text: String(completion?.choices?.[0]?.message?.content ?? ""),
                tokensIn,
                tokensOut,
                model,
            };
        } catch (err: any) {
            const message = String(err?.message ?? err);
            const rateLimited = message.includes("429") || /rate limit/i.test(message);
            if (rateLimited && attempt < 3) {
                await wait(2000 * 2 ** attempt);
                continue;
            }
            throw new LlmError(`Model call failed: ${message}`, rateLimited || /5\d\d|timeout|ECONN/i.test(message));
        }
    }
    };
}

export const groqLlm: LlmFn = makeLlm("BOT_LLM");
/** The Brain check and playbooks: long prompts, so they can have their own provider and model (BRAIN_LLM_*, BRAIN_MODEL). */
export const brainLlm: LlmFn = makeLlm("BRAIN_LLM", "BRAIN_MODEL");

