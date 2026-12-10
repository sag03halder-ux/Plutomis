/**
 * LLM gateway: shared types. One module owns every model call: registry (task -> provider/model), versioned prompts, structured output,
 * fallbacks, optional cache, the existing AI credit meter and PostHog tracing. See v2/docs/llm-gateway.md.
 */
import type { ZodType } from "zod";
import type { MeterSpec } from "../ai-credits/meter.js";

/** "openai" | "groq" | "minimax" | "nvidia" | "custom:<ENV_PREFIX>" (reads <PREFIX>_API_KEY, <PREFIX>_BASE_URL, optional <PREFIX>_EXTRA_BODY) */
export type ProviderId = "openai" | "groq" | "minimax" | "nvidia" | `custom:${string}`;

export interface ModelTarget {
    provider: ProviderId;
    model: string;
}

export type OutputSpec =
    | {
          kind: "text";
          /** strip <think> blocks from the reply (reasoning models) */
          clean?: "think_tags";
          /** a reply shorter than this (after cleaning) is treated as empty and asked for again */
          minChars?: number;
          /** how many extra calls an empty reply may cost (each one is a real, reported model call) */
          emptyRetries?: number;
      }
    | {
          kind: "json";
          /** re-ask once when the reply does not parse or validate (default true). Off: the first invalid reply fails the target. */
          repair?: boolean;
      };

export interface TaskDef {
    /** "area.thing", lowercase. The env override prefix is LLM_<ID with . and - as _>_ */
    id: string;
    description: string;
    /** a function so the legacy env vars a task has always honoured are read at call time */
    primary: (env: NodeJS.ProcessEnv) => ModelTarget;
    fallbacks: (env: NodeJS.ProcessEnv) => ModelTarget[];
    temperature: number;
    maxTokens: number;
    /** per attempt; the SDK's own 10 minute default is far too long for a web request */
    timeoutMs: number;
    /** "low": send reasoning_effort low (Groq gpt-oss models only, as lib lowReasoning) */
    reasoning?: "low";
    /** provider specific request fields, keyed by provider id (e.g. groq: { include_reasoning: false }); another provider never receives them */
    extraParams?: Record<string, Record<string, unknown>>;
    output: OutputSpec;
    /** 0 = never cached. Only schema-validated output is cached. */
    cacheTtlSeconds: number;
    /** a call without a workspace id is cached only when the task says its answer is the same for everyone */
    cacheGlobal?: boolean;
    /**
     * HTTP requests per target, ALL kinds together: the first request, retries after a 429, a 5xx or a timeout, an empty-reply re-ask and the
     * JSON repair re-ask. Default 3 (LLM_GATEWAY_MAX_ATTEMPTS or LLM_<TASK>_MAX_ATTEMPTS). Worst case per call = maxAttempts x (1 + fallbacks).
     */
    maxAttempts?: number;
    /** the $ai_provider label the wrapper's own events carried before the task moved (keeps dashboards continuous), by provider id */
    posthogProviderLabel?: Partial<Record<string, string>>;
    /** documentation only: the ai_credit_rates key the CALLER meters this task under. The gateway never opens a charge by itself. */
    creditKey?: string;
    promptId: string;
}

export interface PromptTemplate {
    id: string;
    version: number;
    system: string;
    user: string;
    /** every {{variable}} the template uses; rendering fails loudly on a missing one */
    variables: string[];
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export interface BrandRequest {
    /** the sender whose own voice is preferred over the workspace default voice */
    userId?: string | null;
    /** also include the Company Brain docs tagged for this job */
    docsJob?: "content_creation" | "comment_engagement";
    /** total size cap of the block, default 3000 characters */
    maxChars?: number;
}

export interface CallContext {
    workspaceId?: string | null;
    userId?: string | null;
    sessionId?: string | null;
    log?: any;
}

export interface LlmCall<T = unknown> {
    task: string;
    /** render a registered template ... */
    prompt?: { vars: Record<string, string> };
    /** ... or pass messages already built by the caller, naming the prompt they came from */
    messages?: ChatMessage[];
    promptRef?: { id: string; version: number };
    /** required for json tasks (must describe a JSON object) */
    schema?: ZodType<T>;
    ctx?: CallContext;
    brand?: BrandRequest | true;
    /** open a credit charge through withCredits (same behaviour as every existing caller). Without it the ambient scope of the route/job applies. */
    meter?: MeterSpec;
    noCache?: boolean;
    overrides?: { model?: string; maxTokens?: number; temperature?: number };
}

export interface CallMeta {
    task: string;
    provider: string;
    model: string;
    promptId: string;
    promptVersion: number;
    tokensIn: number;
    tokensOut: number;
    latencyMs: number;
    costUsd: number | null;
    cacheHit: boolean;
    fallbackUsed: boolean;
    /** real model calls made (retries of a 429 inside the SDK call are not counted) */
    modelCalls: number;
    repaired: boolean;
}

export interface LlmResult<T = unknown> {
    /** parsed + validated object for json tasks, the text for text tasks */
    data: T;
    /** the model's raw reply */
    text: string;
    meta: CallMeta;
}

export type FailureKind = "bad_call" | "brand_unavailable" | "no_key" | "rate_limited" | "too_large" | "timeout" | "server" | "client" | "invalid_output" | "empty_output" | "other";

export class LlmGatewayError extends Error {
    code: "all_providers_failed" | "bad_call" | "brand_unavailable";
    attempts: { provider: string; model: string; kind: FailureKind }[];
    status?: number;
    cause?: unknown;
    constructor(code: LlmGatewayError["code"], message: string, attempts: LlmGatewayError["attempts"] = [], cause?: unknown) {
        super(message);
        this.name = "LlmGatewayError";
        this.code = code;
        this.attempts = attempts;
        this.cause = cause;
        this.status = (cause as any)?.status;
    }
}
