/**
 * callLlm(): the one entry point for a model call.
 *
 *   task -> registry (provider, model, limits, fallbacks, cache policy, env overrides)
 *   prompt -> a versioned template rendered with variables (or caller-built messages naming the prompt they came from)
 *   brand -> optional Business profile + Company Brain block added to the system message
 *   cache -> optional, deterministic tasks only, validated output only
 *   for each target (primary, then fallbacks): request with retry/timeout -> parse -> validate with the zod schema -> repair once by re-asking
 *   telemetry -> one PostHog event per call (no content)
 *
 * Credits (behaviour unchanged, see services/ai-credits/meter.ts): exactly like every existing caller, the gateway calls gateModelCall() right
 * before the first real request and reportModelUsage() after every real model call (repair and fallback calls included). The charge scope is
 * opened by the caller (a deferred route scope, withCredits, reserveCredits + withUsageScope), or by passing `meter`, which runs the whole call
 * inside withCredits (charge, refund when the call throws, AiCreditsExhaustedError in enforce mode without running). The gateway never opens a
 * charge by itself and never writes ai_credit_rates. A cache hit is charged like a call (gateModelCall() inside the same scope) but makes no reportModelUsage(). AiCreditsExhaustedError is
 * never swallowed and never triggers a fallback.
 */
import { randomUUID } from "node:crypto";
import { gateModelCall, isCreditsExhausted, reportModelUsage, withCredits } from "../ai-credits/meter.js";
import { parseJsonFromLlmContent } from "../../lib/profile-analysis-llm.js";
import { cleanThinkTags } from "../ai/groq.js";
import { getCacheStore, cacheKey, type CacheStore } from "./cache.js";
import { loadBrandContext } from "./brand-context.js";
import { withBrand } from "./brand-context.js";
import { getPrompt, renderPrompt } from "./prompts.js";
import { buildBody, classifyFailure, createProviderClient, ensureJsonAnchor, providerLabel, requestWithRetry } from "./providers.js";
import { resolveTask } from "./registry.js";
import { estimateCostUsd, posthogSink, type TelemetrySink } from "./telemetry.js";
import { LlmGatewayError, type CallMeta, type ChatMessage, type FailureKind, type LlmCall, type LlmResult, type ModelTarget, type ProviderId } from "./types.js";

export interface GatewayDeps {
    createClient: (provider: ProviderId) => any | null;
    sleep: (ms: number) => Promise<void>;
    retryBaseMs: () => number;
    telemetry: TelemetrySink;
    loadBrand: typeof loadBrandContext;
    cacheStore: () => Promise<CacheStore | null>;
}
const defaultDeps: GatewayDeps = {
    createClient: (p) => createProviderClient(p),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    retryBaseMs: () => {
        const n = Number(process.env.LLM_GATEWAY_RETRY_BASE_MS);
        return Number.isFinite(n) && n > 0 ? n : 2000;
    },
    telemetry: posthogSink,
    loadBrand: loadBrandContext,
    cacheStore: () => getCacheStore(),
};
let deps: GatewayDeps = defaultDeps;
/** tests only */
export const __setGatewayDeps = (d: Partial<GatewayDeps>) => {
    deps = { ...defaultDeps, ...d };
};
export const __resetGatewayDeps = () => {
    deps = defaultDeps;
};

class GatewayFailure extends Error {
    constructor(message: string, public gatewayKind: FailureKind, public status?: number) {
        super(message);
    }
}
const kindOf = (err: unknown): FailureKind => (err as any)?.gatewayKind ?? classifyFailure(err).kind;

function parseJsonReply(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return parseJsonFromLlmContent(raw);
    }
}

const issueSummary = (err: { issues: { path: (string | number)[]; message: string }[] }) =>
    err.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");

/**
 * A call that fails before any model is reached (a malformed call, an unknown task or prompt, brand context that cannot be read) still leaves one
 * telemetry event, with the failure kind and no content.
 */
export async function callLlm<T = unknown>(call: LlmCall<T>): Promise<LlmResult<T>> {
    try {
        return await callLlmInner(call);
    } catch (err) {
        if (err instanceof LlmGatewayError && (err.code === "bad_call" || err.code === "brand_unavailable")) {
            try {
                deps.telemetry({
                    task: String(call.task), provider: "none", model: "none", promptId: call.promptRef?.id ?? "", promptVersion: call.promptRef?.version ?? 0, tokensIn: 0, tokensOut: 0,
                    latencyMs: 0, costUsd: null, cacheHit: false, fallbackUsed: false, modelCalls: 0, repaired: false, ok: false, workspaceId: call.ctx?.workspaceId ?? null, userId: call.ctx?.userId ?? null, errorKinds: [err.code],
                });
            } catch {
                /* telemetry never breaks a call */
            }
        }
        throw err;
    }
}

const badCall = (message: string) => new LlmGatewayError("bad_call", message);

async function callLlmInner<T = unknown>(call: LlmCall<T>): Promise<LlmResult<T>> {
    let resolved: ReturnType<typeof resolveTask>;
    try {
        resolved = resolveTask(call.task);
    } catch (e) {
        throw badCall(String((e as any)?.message ?? e));
    }
    const def = resolved.def;
    const isJson = def.output.kind === "json";
    if (isJson && !call.schema) throw badCall(`task ${def.id} returns JSON: pass a zod schema`);
    if (!call.prompt && !call.messages) throw badCall("pass prompt (a template) or messages");
    const ctx = call.ctx ?? {};
    const workspaceId = ctx.workspaceId ?? null;

    // ---- prompt
    let messages: ChatMessage[];
    let promptId = def.promptId;
    let promptVersion: number;
    if (call.prompt) {
        try {
            const tpl = getPrompt(def.promptId, resolved.promptVersion);
            messages = renderPrompt(tpl, call.prompt.vars);
            promptVersion = tpl.version;
        } catch (e) {
            throw badCall(String((e as any)?.message ?? e));
        }
    } else {
        if (!call.promptRef) throw badCall("messages need promptRef {id, version}: every call logs the prompt version");
        messages = call.messages!;
        promptId = call.promptRef.id;
        promptVersion = call.promptRef.version;
    }

    // ---- brand context
    if (call.brand) {
        // without a workspace the red lines cannot be loaded: refuse rather than write unguarded in someone's name
        if (!workspaceId) throw badCall("brand needs ctx.workspaceId");
        const brand = await deps.loadBrand(workspaceId, call.brand, {}, ctx.log);
        messages = withBrand(messages, brand);
    }
    if (isJson) messages = ensureJsonAnchor(messages);

    const temperature = call.overrides?.temperature ?? resolved.temperature;
    const maxTokens = call.overrides?.maxTokens ?? resolved.maxTokens;
    const targets: ModelTarget[] = resolved.targets.map((t, i) => (i === 0 && call.overrides?.model ? { ...t, model: call.overrides.model } : t));
    const startedAt = Date.now();

    const baseMeta = (t: ModelTarget): Omit<CallMeta, "tokensIn" | "tokensOut" | "latencyMs" | "costUsd" | "cacheHit" | "fallbackUsed" | "modelCalls" | "repaired"> => ({ task: def.id, provider: t.provider, model: t.model, promptId, promptVersion });
    const emit = (e: Parameters<TelemetrySink>[0]) => {
        try {
            deps.telemetry(e);
        } catch {
            /* telemetry never breaks a call */
        }
    };
    const validateCached = (raw: string): { data: T; text: string; provider: string; model: string } | null => {
        try {
            const v = JSON.parse(raw);
            if (isJson) {
                const r = call.schema!.safeParse(v.data);
                return r.success ? { data: r.data, text: v.text ?? "", provider: v.provider, model: v.model } : null;
            }
            return typeof v.data === "string" ? { data: v.data as T, text: v.text ?? v.data, provider: v.provider, model: v.model } : null;
        } catch {
            return null;
        }
    };

    // ---- cache (a miss on any trouble)
    // a call with no workspace id is cached only by a task that says its answer is the same for everyone (cacheGlobal)
    const cacheOn = resolved.cacheTtlSeconds > 0 && !call.noCache && (!!workspaceId || def.cacheGlobal === true);
    const store = cacheOn ? await deps.cacheStore().catch(() => null) : null;
    const key = store ? cacheKey({ task: def.id, promptId, promptVersion, provider: targets[0]!.provider, model: targets[0]!.model, temperature, maxTokens, workspaceId, messages }) : "";
    const execute = async (): Promise<LlmResult<T>> => {
        // A cache hit is charged like a real call (owner decision 2026-12-06): it runs inside the same scope (and inside withCredits when `meter`
        // is passed) and calls gateModelCall() before answering, so a deferred action is charged and an exhausted workspace in enforce mode gets
        // AiCreditsExhaustedError, exactly as on a miss. It makes no model call, so there is no reportModelUsage().
        if (store) {
            let hit: ReturnType<typeof validateCached> = null;
            try {
                hit = validateCached((await store.get(key)) ?? "");
            } catch {
                hit = null; /* cache trouble is a miss */
            }
            if (hit) {
                await gateModelCall();
                const meta: CallMeta = { ...baseMeta(targets[0]!), provider: hit.provider, model: hit.model, tokensIn: 0, tokensOut: 0, latencyMs: Date.now() - startedAt, costUsd: 0, cacheHit: true, fallbackUsed: false, modelCalls: 0, repaired: false };
                emit({ ...meta, ok: true, workspaceId, userId: ctx.userId ?? null });
                return { data: hit.data, text: hit.text, meta };
            }
        }

        // AI credits: gateModelCall() runs once, right before the first real request (a no-op outside a metered scope), as the existing callers do.
        // With no provider key configured no request is made and nothing is charged.
        let gated = false;
        const attempts: LlmGatewayError["attempts"] = [];
        let lastErr: unknown = null;
        let modelCallsTotal = 0;
        let tokensInTotal = 0;
        let tokensOutTotal = 0;
        let anyRepaired = false;
        const traceId = randomUUID();

        for (let ti = 0; ti < targets.length; ti++) {
            const target = targets[ti]!;
            const client = deps.createClient(target.provider);
            if (!client) {
                attempts.push({ provider: target.provider, model: target.model, kind: "no_key" });
                lastErr = new GatewayFailure(`${target.provider} is not configured (no API key)`, "no_key");
                continue;
            }
            if (!gated) {
                gated = true;
                await gateModelCall();
            }
            // one budget of HTTP requests for this target: retries after a 429, 5xx or timeout, empty-reply re-asks and the JSON repair all draw on it
            const budget = { left: resolved.maxAttempts };
            const callOnce = async (msgs: ChatMessage[]) => {
                const body = buildBody({
                    target, task: def, messages: msgs, json: isJson, temperature, maxTokens,
                    posthog: { distinctId: ctx.userId ?? undefined, traceId, sessionId: ctx.sessionId ?? undefined, properties: { llm_task: def.id, llm_prompt_id: promptId, llm_prompt_version: promptVersion, workspace_id: workspaceId ?? undefined } },
                });
                const t0 = Date.now();
                const completion: any = await requestWithRetry(() => client.chat.completions.create(body, { timeout: resolved.timeoutMs, maxRetries: 0 }), { sleep: deps.sleep, baseDelayMs: deps.retryBaseMs(), budget, log: ctx.log });
                const tokensIn = Number(completion?.usage?.prompt_tokens ?? 0) || 0;
                const tokensOut = Number(completion?.usage?.completion_tokens ?? 0) || 0;
                modelCallsTotal++;
                tokensInTotal += tokensIn;
                tokensOutTotal += tokensOut;
                // one usage record per real model call
                reportModelUsage({ provider: providerLabel(target.provider), model: target.model, tokensIn, tokensOut, latencyMs: Date.now() - t0 });
                return String(completion?.choices?.[0]?.message?.content ?? "");
            };
            try {
                let msgs = messages;
                let repaired = false;
                let emptyTries = 0;
                for (;;) {
                    const raw = await callOnce(msgs);
                    let data: unknown;
                    if (def.output.kind === "text") {
                        const text = def.output.clean === "think_tags" ? cleanThinkTags(raw) : raw.trim();
                        if (text.length < (def.output.minChars ?? 1)) {
                            if (emptyTries < (def.output.emptyRetries ?? 0) && budget.left > 0) {
                                emptyTries++;
                                continue;
                            }
                            throw new GatewayFailure("the model returned an empty reply", "empty_output");
                        }
                        data = text;
                    } else {
                        let problem = "";
                        let parseMessage = "";
                        try {
                            const parsed = parseJsonReply(raw);
                            const r = call.schema!.safeParse(parsed);
                            if (r.success) data = r.data;
                            else problem = issueSummary(r.error);
                        } catch (e) {
                            parseMessage = String((e as any)?.message ?? e);
                            problem = `not a JSON object (${parseMessage.slice(0, 80)})`;
                        }
                        if (problem) {
                            // repair is off for a task that must behave like its legacy call (no second request), or when the budget is spent
                            if (def.output.repair === false) throw new GatewayFailure(parseMessage || problem, "invalid_output");
                            if (repaired || budget.left <= 0) throw new GatewayFailure(`the reply is still invalid${repaired ? " after one repair" : ""}: ${problem}`, "invalid_output");
                            // repair once by re-asking: the invalid reply and the schema problems, never any customer data of ours
                            repaired = anyRepaired = true;
                            msgs = [...messages, { role: "assistant", content: raw.slice(0, 4000) }, { role: "user", content: `Your reply was not accepted: ${problem}. Reply again with ONE corrected JSON object only.` }];
                            continue;
                        }
                    }
                    const meta: CallMeta = {
                        ...baseMeta(target), tokensIn: tokensInTotal, tokensOut: tokensOutTotal, latencyMs: Date.now() - startedAt,
                        costUsd: estimateCostUsd(target.model, tokensInTotal, tokensOutTotal), cacheHit: false, fallbackUsed: ti > 0, modelCalls: modelCallsTotal, repaired: anyRepaired,
                    };
                    emit({ ...meta, ok: true, workspaceId, userId: ctx.userId ?? null });
                    if (store) void store.set(key, JSON.stringify({ data, text: raw, provider: target.provider, model: target.model }), resolved.cacheTtlSeconds).catch(() => {});
                    return { data: data as T, text: raw, meta };
                }
            } catch (err) {
                if (isCreditsExhausted(err)) throw err;
                lastErr = err;
                attempts.push({ provider: target.provider, model: target.model, kind: kindOf(err) });
                (ctx.log?.warn ?? (() => {}))({ task: def.id, provider: target.provider, model: target.model, kind: kindOf(err) }, "[llm-gateway] target failed");
            }
        }
        emit({
            ...baseMeta(targets[0]!), tokensIn: tokensInTotal, tokensOut: tokensOutTotal, latencyMs: Date.now() - startedAt, costUsd: null, cacheHit: false,
            fallbackUsed: targets.length > 1, modelCalls: modelCallsTotal, repaired: anyRepaired, ok: false, workspaceId, userId: ctx.userId ?? null, errorKinds: attempts.map((a) => a.kind),
        });
        throw new LlmGatewayError("all_providers_failed", String((lastErr as any)?.message ?? `task ${def.id} failed`), attempts, lastErr);
    };

    return call.meter ? withCredits(call.meter, () => execute(), { log: ctx.log }) : execute();
}
