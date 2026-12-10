/**
 * Per-call telemetry: one PostHog event per gateway call (not per attempt). Ids, counts and names only: never a message, a reply, a brand
 * text or an error message. It does not touch activity_events (that table is user-facing history).
 *
 * Cost is an estimate from LLM_PRICES_JSON, e.g. {"openai/gpt-oss-120b":{"in":0.15,"out":0.75}} (USD per 1M tokens). There is no built-in
 * price list, so costUsd is null for a model that is not listed.
 */
import type { CallMeta, FailureKind } from "./types.js";

export type TelemetryEvent = CallMeta & { ok: boolean; workspaceId: string | null; userId: string | null; errorKinds?: FailureKind[] };
export type TelemetrySink = (e: TelemetryEvent) => void;

export const EVENT_NAME = "llm_gateway_call";

export function estimateCostUsd(model: string, tokensIn: number, tokensOut: number, env: NodeJS.ProcessEnv = process.env): number | null {
    const raw = (env.LLM_PRICES_JSON ?? "").trim();
    if (!raw) return null;
    try {
        const price = JSON.parse(raw)?.[model];
        if (!price || !Number.isFinite(price.in) || !Number.isFinite(price.out)) return null;
        return Math.round(((tokensIn * price.in + tokensOut * price.out) / 1_000_000) * 1e6) / 1e6;
    } catch {
        return null;
    }
}

export const eventProperties = (e: TelemetryEvent): Record<string, unknown> => ({
    task: e.task, provider: e.provider, model: e.model, prompt_id: e.promptId, prompt_version: e.promptVersion,
    tokens_in: e.tokensIn, tokens_out: e.tokensOut, latency_ms: e.latencyMs, cost_usd: e.costUsd,
    cache_hit: e.cacheHit, fallback_used: e.fallbackUsed, model_calls: e.modelCalls, repaired: e.repaired, ok: e.ok,
    workspace_id: e.workspaceId, ...(e.errorKinds ? { error_kinds: e.errorKinds } : {}),
});

/** Default sink: the server-side PostHog client the AI wrappers already use. A no-op without POSTHOG_PROJECT_API_KEY; never throws. */
export const posthogSink: TelemetrySink = (e) => {
    if (!process.env.POSTHOG_PROJECT_API_KEY) return;
    void import("../../lib/posthog-ai-client.js")
        .then(({ posthogAI }) => posthogAI.capture({ distinctId: e.userId ?? e.workspaceId ?? "system", event: EVENT_NAME, properties: eventProperties(e) }))
        .catch(() => {});
};
