/**
 * The task registry: every model use in the product is a task with a provider, a model, limits, fallbacks and a cache policy.
 * Defaults honour the env vars a feature has always read (TRENDS_OPENAI_MODEL, ...), so registering a task never changes what runs.
 *
 * Per-task env overrides (id "comment.insightful" -> prefix LLM_COMMENT_INSIGHTFUL_):
 *   _MODEL                       replace the primary model; _PROVIDER is only used together with _MODEL (model names are the provider's own)
 *   _FALLBACKS                   "groq:openai/gpt-oss-120b,openai:gpt-5.4-mini" (at most 3 entries); "none" clears the fallbacks; only invalid entries keep the defaults
 *   _TEMPERATURE (0-2), _MAX_TOKENS (at least 16), _TIMEOUT_MS, _CACHE_TTL, _MAX_ATTEMPTS (1-6; default LLM_GATEWAY_MAX_ATTEMPTS or 3)
 *   _PROMPT_VERSION              pin an older prompt version (an unknown version logs a warning and the latest is used)
 * A malformed override logs one warning (once per variable and value) and the default stays.
 */
import { hasPrompt } from "./prompts.js";
import { gatewayEnabled as flagEnabled } from "./flags.js";
import type { ModelTarget, ProviderId, TaskDef } from "./types.js";

const GROQ_WRITER_MODEL = "openai/gpt-oss-120b"; // services/ai/groq.ts GROQ_REWRITE_MODEL
const GROQ_CLASSIFIER_MODEL = "openai/gpt-oss-20b"; // lib/bot-router.ts DEFAULT_CLASSIFIER_MODEL

export const envPrefix = (taskId: string) => `LLM_${taskId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

const TASKS: Record<string, TaskDef> = {
    // ---- migrated behind a flag in this phase ------------------------------------------------------------------------------------------------
    "comment.insightful": {
        id: "comment.insightful",
        description: "A short public comment on someone else's LinkedIn post (feed automation, comment replies).",
        primary: (env) => ({ provider: "groq", model: GROQ_WRITER_MODEL }),
        fallbacks: (env) => [],
        temperature: 0.7,
        maxTokens: 1000,
        timeoutMs: 60_000,
        reasoning: "low",
        extraParams: { groq: { include_reasoning: false } },
        output: { kind: "text", clean: "think_tags", minChars: 10, emptyRetries: 3 },
        // the legacy function shared one counter of 4 requests between 429 retries and empty-reply re-asks: the same budget, so the worst case is not above it
        maxAttempts: 4,
        cacheTtlSeconds: 0,
        creditKey: "content.comment",
        promptId: "comment.insightful",
    },
    "trends.json": {
        id: "trends.json",
        description: "Trend analysis and trend post drafting: one JSON object back (services/ai/openai-trends.ts).",
        primary: (env) => ({ provider: "openai", model: env.TRENDS_OPENAI_MODEL || "gpt-5.4-mini" }),
        fallbacks: (env) => [],
        temperature: 0.2,
        maxTokens: 4000,
        // the legacy call had no timeout of its own: the SDK default of 10 minutes
        timeoutMs: 600_000,
        // same work as legacy: whatever JSON comes back is accepted, no re-ask; 3 requests like the SDK's own default of 2 retries
        output: { kind: "json", repair: false },
        maxAttempts: 3,
        posthogProviderLabel: { openai: "openai-trends" },
        cacheTtlSeconds: 0,
        creditKey: "content.trend_scan",
        promptId: "trends.json",
    },
    // ---- ready for the Marketing Suite -------------------------------------------------------------------------------------------------------
    "marketing.draft": {
        id: "marketing.draft",
        description: "Marketing copy in the workspace's voice (ask for call.brand so voice and claims never to make are included).",
        primary: (env) => ({ provider: "openai", model: env.POST_DRAFT_OPENAI_MODEL || "gpt-5.4-mini" }),
        fallbacks: (env) => [{ provider: "groq", model: GROQ_WRITER_MODEL }],
        temperature: 0.7,
        maxTokens: 1500,
        timeoutMs: 60_000,
        output: { kind: "text", clean: "think_tags", minChars: 10, emptyRetries: 1 },
        cacheTtlSeconds: 0,
        promptId: "marketing.draft",
    },
    "marketing.classify": {
        id: "marketing.classify",
        description: "Pick one label from a fixed list for a piece of text. Deterministic, so it is cached for an hour.",
        primary: (env) => ({ provider: "groq", model: GROQ_CLASSIFIER_MODEL }),
        fallbacks: (env) => [{ provider: "openai", model: env.TRENDS_OPENAI_MODEL || "gpt-5.4-mini" }],
        temperature: 0,
        maxTokens: 300,
        timeoutMs: 30_000,
        reasoning: "low",
        output: { kind: "json" },
        cacheTtlSeconds: 3600,
        cacheGlobal: false,
        promptId: "marketing.classify",
    },
};

export const taskIds = (): string[] => Object.keys(TASKS);

const KNOWN: ProviderId[] = ["openai", "groq", "minimax", "nvidia"];
export const MAX_FALLBACKS = 3;
const providerValid = (p: string) => KNOWN.includes(p as ProviderId) || /^custom:[A-Z][A-Z0-9_]*$/.test(p);

export function parseTarget(spec: string): ModelTarget | null {
    const i = spec.indexOf(":");
    if (i <= 0) return null;
    let provider = spec.slice(0, i).trim();
    let rest = spec.slice(i + 1).trim();
    if (provider === "custom") {
        // custom:BOT_LLM:model
        const j = rest.indexOf(":");
        if (j <= 0) return null;
        provider = `custom:${rest.slice(0, j).trim()}`;
        rest = rest.slice(j + 1).trim();
    }
    return providerValid(provider) && rest ? { provider: provider as ProviderId, model: rest } : null;
}

let warnSink: (message: string) => void = (m) => console.warn(m);
const warned = new Set<string>();
/** tests only */
export const __setRegistryWarn = (fn: ((message: string) => void) | null) => {
    warnSink = fn ?? ((m) => console.warn(m));
    warned.clear();
};
const warnOnce = (name: string, value: string, why: string) => {
    const key = `${name}=${value}`;
    if (warned.has(key)) return;
    warned.add(key);
    try {
        warnSink(`[llm-gateway] ${name} ignored: ${why}`);
    } catch {
        /* a warning is never worth a failure */
    }
};

/** a numeric override: null (and one warning) when it is set but not a number */
const num = (env: NodeJS.ProcessEnv, name: string): number | null => {
    const v = env[name];
    if (v === undefined || v.trim() === "") return null;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
    warnOnce(name, v, "not a number");
    return null;
};
const clamp = (env: NodeJS.ProcessEnv, name: string, n: number, lo: number, hi: number) => {
    const c = Math.min(hi, Math.max(lo, n));
    if (c !== n) warnOnce(name, String(env[name]), `out of range, using ${c}`);
    return c;
};

export interface ResolvedTask {
    def: TaskDef;
    targets: ModelTarget[];
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    cacheTtlSeconds: number;
    maxAttempts: number;
    promptVersion: number | undefined;
}

/** The task as it runs now: defaults plus the env overrides. A malformed override is ignored with one warning (the default stays). */
export function resolveTask(id: string, env: NodeJS.ProcessEnv = process.env): ResolvedTask {
    const def = TASKS[id];
    if (!def) throw new Error(`unknown LLM task "${id}"`);
    const p = envPrefix(id);
    const base = def.primary(env);
    const provider = (env[`${p}_PROVIDER`] ?? "").trim();
    const model = (env[`${p}_MODEL`] ?? "").trim();
    let primary: ModelTarget = { provider: base.provider, model: base.model };
    if (provider && !providerValid(provider)) warnOnce(`${p}_PROVIDER`, provider, "unknown provider");
    // a provider override only counts together with a model: model names are the provider's own, so a bare provider would send one provider's model to another
    else if (provider && !model) warnOnce(`${p}_PROVIDER`, provider, `needs ${p}_MODEL too`);
    else if (provider) primary = { provider: provider as ProviderId, model };
    if (model && !(provider && providerValid(provider))) primary = { provider: base.provider, model };

    let fallbacks = def.fallbacks(env);
    const fbRaw = (env[`${p}_FALLBACKS`] ?? "").trim();
    if (fbRaw.toLowerCase() === "none") fallbacks = [];
    else if (fbRaw) {
        const parts = fbRaw.split(",").map((x) => x.trim()).filter(Boolean);
        const parsed: ModelTarget[] = [];
        for (const part of parts) {
            const t = parseTarget(part);
            if (t) parsed.push(t);
            else warnOnce(`${p}_FALLBACKS`, part, "not provider:model");
        }
        if (parsed.length) fallbacks = parsed;
    }
    if (fallbacks.length > MAX_FALLBACKS) {
        warnOnce(`${p}_FALLBACKS`, String(fallbacks.length), `at most ${MAX_FALLBACKS} fallbacks, the rest are dropped`);
        fallbacks = fallbacks.slice(0, MAX_FALLBACKS);
    }

    const temp = num(env, `${p}_TEMPERATURE`);
    const maxTokens = num(env, `${p}_MAX_TOKENS`);
    const timeout = num(env, `${p}_TIMEOUT_MS`);
    const ttl = num(env, `${p}_CACHE_TTL`);
    const attempts = num(env, `${p}_MAX_ATTEMPTS`) ?? num(env, "LLM_GATEWAY_MAX_ATTEMPTS") ?? def.maxAttempts ?? 3;
    const version = num(env, `${p}_PROMPT_VERSION`);
    let promptVersion: number | undefined;
    if (version !== null) {
        const v = Math.floor(version);
        if (hasPrompt(def.promptId, v)) promptVersion = v;
        else warnOnce(`${p}_PROMPT_VERSION`, String(version), `prompt ${def.promptId} has no such version, the latest is used`);
    }
    return {
        def,
        targets: [primary, ...fallbacks],
        temperature: temp === null ? def.temperature : clamp(env, `${p}_TEMPERATURE`, temp, 0, 2),
        maxTokens: maxTokens === null ? def.maxTokens : Math.floor(clamp(env, `${p}_MAX_TOKENS`, maxTokens, 16, Number.MAX_SAFE_INTEGER)),
        timeoutMs: Math.max(1000, Math.floor(timeout ?? def.timeoutMs)),
        cacheTtlSeconds: Math.max(0, Math.floor(ttl ?? def.cacheTtlSeconds)),
        maxAttempts: Math.floor(Math.min(6, Math.max(1, attempts))),
        promptVersion,
    };
}

/** `LLM_GATEWAY_<TASK>=true` switches a migrated call site onto the gateway. Default off. Same helper the legacy call sites use (flags.ts). */
export const gatewayEnabled = flagEnabled;
