/**
 * Provider adapters. Master talks to every provider through the `openai` SDK (OpenAI-compatible endpoints), always through the PostHog wrapper
 * (@posthog/ai/openai), so one adapter with per-provider settings covers Groq, OpenAI, MiniMax, NVIDIA NIM and any custom endpoint.
 * The Groq and MiniMax clients are the existing factories (services/ai/groq.ts, minimax.ts); OpenAI and NVIDIA are built the same way their
 * current callers build them (services/ai/openai-trends.ts, lib/profile-analysis-llm.ts).
 *
 * This file does NOT meter anything: the gateway calls gateModelCall()/reportModelUsage() itself, once per real model call.
 */
import { OpenAI } from "@posthog/ai/openai";
import { posthogAI } from "../../lib/posthog-ai-client.js";
import { classifyLlmError } from "../../lib/profile-analysis-llm.js";
import { createGroqClient, lowReasoning } from "../ai/groq.js";
import { createMiniMaxClient } from "../ai/minimax.js";
import type { ChatMessage, FailureKind, ModelTarget, ProviderId, TaskDef } from "./types.js";

export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";

/** The SDK client for a provider, or null when its key is not configured (the gateway then moves to the next target). */
export function createProviderClient(provider: ProviderId, env: NodeJS.ProcessEnv = process.env): any | null {
    switch (provider) {
        case "groq":
            return createGroqClient();
        case "minimax":
            return createMiniMaxClient();
        case "openai": {
            const apiKey = env.OPENAI_API_KEY;
            if (!apiKey) return null;
            return new OpenAI({ apiKey, baseURL: env.OPENAI_BASE_URL || "https://api.openai.com/v1", posthog: posthogAI });
        }
        case "nvidia": {
            const apiKey = env.NVIDIA_API_KEY;
            if (!apiKey) return null;
            return new OpenAI({ apiKey, baseURL: NVIDIA_BASE_URL, posthog: posthogAI });
        }
        default: {
            // custom:<PREFIX>: a provider needs both its key and its URL (the same rule as services/bot/llm.ts llmEndpoint)
            const prefix = provider.slice("custom:".length);
            const apiKey = (env[`${prefix}_API_KEY`] ?? "").trim();
            const baseURL = (env[`${prefix}_BASE_URL`] ?? "").trim().replace(/\/+$/, "");
            if (!apiKey || !baseURL) return null;
            return new OpenAI({ apiKey, baseURL, posthog: posthogAI });
        }
    }
}

/** The label reported to the credit meter's usage record (hostname for a custom endpoint, as services/bot/llm.ts does). */
export function providerLabel(provider: ProviderId, env: NodeJS.ProcessEnv = process.env): string {
    if (!provider.startsWith("custom:")) return provider;
    try {
        return new URL(String(env[`${provider.slice(7)}_BASE_URL`] ?? "")).hostname || provider;
    } catch {
        return provider;
    }
}

export function extraBodyFor(provider: ProviderId, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
    if (!provider.startsWith("custom:")) return {};
    const raw = (env[`${provider.slice(7)}_EXTRA_BODY`] ?? "").trim();
    if (!raw) return {};
    try {
        const v = JSON.parse(raw);
        return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
        return {};
    }
}

/**
 * The GPT-5 and o-series models reject max_tokens (they need max_completion_tokens) and the o-series rejects a custom temperature.
 * Same rule as openAiTokenParams in services/ai/openai-trends.ts (a test keeps the two equal).
 */
export function tokenParams(model: string, maxTokens: number, temperature: number): Record<string, number> {
    const newStyle = /^(gpt-5|o\d)/.test(model);
    const noTemperature = /^o\d/.test(model);
    return { ...(newStyle ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }), ...(noTemperature ? {} : { temperature }) };
}

export interface BodyInput {
    target: ModelTarget;
    task: TaskDef;
    messages: ChatMessage[];
    json: boolean;
    temperature: number;
    maxTokens: number;
    posthog: { distinctId?: string; traceId: string; sessionId?: string; properties: Record<string, unknown> };
}

/** The chat.completions request for one attempt. */
export function buildBody(i: BodyInput, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
    const { provider, model } = i.target;
    return {
        model,
        messages: i.messages,
        ...tokenParams(model, i.maxTokens, i.temperature),
        // Groq's reasoning models take reasoning_effort; another provider may reject an unknown field
        ...(i.task.reasoning === "low" && provider === "groq" ? lowReasoning(model) : {}),
        ...(i.task.extraParams?.[provider] ?? {}),
        ...extraBodyFor(provider, env),
        ...(i.json ? { response_format: { type: "json_object" } } : {}),
        posthogDistinctId: i.posthog.distinctId,
        posthogTraceId: i.posthog.traceId,
        // No message content goes to PostHog: the wrapper's own $ai_generation events are sent in privacy mode.
        posthogPrivacyMode: true,
        posthogProperties: { $ai_session_id: i.posthog.sessionId ?? i.posthog.traceId, $ai_provider: i.task.posthogProviderLabel?.[provider] ?? provider, ...i.posthog.properties },
    };
}

/**
 * JSON mode is refused by OpenAI and Groq when no message mentions "json". Existing callers always do; a gateway caller that forgot gets one
 * extra system line (the same fix groqChatJson applies to a bare prompt).
 */
export function ensureJsonAnchor(messages: ChatMessage[]): ChatMessage[] {
    if (messages.some((m) => /json/i.test(m.content))) return messages;
    return [{ role: "system", content: "Respond with a single valid JSON object only. No prose, no markdown fences." }, ...messages];
}

export function classifyFailure(err: unknown): { kind: FailureKind; retryable5xx: boolean } {
    const e = err as any;
    if (e?.code === "gateway_no_key") return { kind: "no_key", retryable5xx: false };
    const c = classifyLlmError(err);
    if (c.kind === "request_too_large") return { kind: "too_large", retryable5xx: false };
    if (c.kind === "rate_limited") return { kind: "rate_limited", retryable5xx: false };
    const status = Number(e?.status);
    const msg = String(e?.message ?? err);
    if (e?.name === "APIConnectionTimeoutError" || /timed? ?out|ETIMEDOUT|ECONNABORTED/i.test(msg)) return { kind: "timeout", retryable5xx: true };
    if (status >= 500 || e?.name === "APIConnectionError" || /ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up/i.test(msg)) return { kind: "server", retryable5xx: true };
    if (status >= 400) return { kind: "client", retryable5xx: false };
    return { kind: "other", retryable5xx: false };
}

export interface RetryDeps {
    sleep: (ms: number) => Promise<void>;
    baseDelayMs: number;
    /** HTTP requests this target may still make, shared by every kind of retry and re-ask (see TaskDef.maxAttempts). Decremented here. */
    budget: { left: number };
    log?: any;
}

/**
 * How long to wait before retry number `n` (0 based). 429: what the provider says ("try again in 1.5s"), else base * 2^n, the rule of
 * lib/groq-retry.ts. 5xx, connection errors and timeouts: base/4 * 2^n.
 */
export function retryDelayMs(err: unknown, kind: FailureKind, n: number, baseDelayMs: number): number {
    if (kind === "rate_limited") {
        const m = String((err as any)?.message ?? err).match(/try again in ([0-9.]+)s/);
        return m ? Math.ceil(parseFloat(m[1]!) * 1000) + 500 : baseDelayMs * 2 ** n;
    }
    return Math.max(1, Math.floor(baseDelayMs / 4)) * 2 ** n;
}

/**
 * One request with retries under ONE attempt budget. Every HTTP request, first or repeated, spends one unit of `budget`; a 429, a 5xx, a
 * connection error or a timeout is retried while budget is left, a 413 (too large), a 4xx or anything else is thrown at once. The SDK's own
 * retries are switched off (maxRetries: 0 on the request), so this is the only retry layer and the request count is bounded by the budget.
 */
export async function requestWithRetry<T>(apiCall: () => Promise<T>, deps: RetryDeps): Promise<T> {
    for (let n = 0; ; n++) {
        deps.budget.left--;
        try {
            return await apiCall();
        } catch (err) {
            const { kind, retryable5xx } = classifyFailure(err);
            if (deps.budget.left > 0 && (kind === "rate_limited" || retryable5xx)) {
                deps.log?.warn?.({ kind, retry: n + 1 }, "[llm-gateway] retrying");
                await deps.sleep(retryDelayMs(err, kind, n, deps.baseDelayMs));
                continue;
            }
            throw err;
        }
    }
}
