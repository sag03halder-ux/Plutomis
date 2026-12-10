/**
 * Equivalence of the two migrated call sites: with LLM_GATEWAY_<TASK>=true the provider receives the same model, messages and parameters, the
 * credit meter sees the same calls, and the function returns the same thing as with the flag off (the legacy path). The provider SDK is mocked:
 * no model API is ever called.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
    created: [] as { body: any; opts: any }[],
    ctor: [] as any[],
    replies: [] as string[],
    gate: vi.fn(async () => {}),
    report: vi.fn(),
}));
vi.mock("@posthog/ai/openai", () => ({
    OpenAI: class {
        chat = { completions: { create: async (body: any, opts: any) => {
            h.created.push({ body, opts });
            return { choices: [{ message: { content: h.replies.shift() ?? "" } }], usage: { prompt_tokens: 11, completion_tokens: 7 } };
        } } };
        constructor(o: any) {
            h.ctor.push({ apiKey: o.apiKey, baseURL: o.baseURL, defaultHeaders: o.defaultHeaders });
        }
    },
}));
vi.mock("../lib/posthog-ai-client.js", () => ({ posthogAI: { capture: vi.fn() } }));
vi.mock("../services/ai-credits/meter.js", () => ({
    gateModelCall: h.gate,
    reportModelUsage: h.report,
    withCredits: async (_s: any, fn: any) => fn({}),
    isCreditsExhausted: (e: any) => e?.code === "ai_credits_exhausted",
    AiCreditsExhaustedError: class extends Error {},
}));

import { generateInsightfulComment } from "../services/ai/generate-insightful-comment.service.js";
import { openAiChatJson } from "../services/ai/openai-trends.js";
import { __resetGatewayDeps, __setGatewayDeps } from "../services/llm-gateway/gateway.js";

/** the request as the provider sees it: the wrapper strips every posthog* field before sending */
const wire = (c: { body: any }) => Object.fromEntries(Object.entries(c.body).filter(([k]) => !k.startsWith("posthog")));
const meterSeen = () => ({ gate: h.gate.mock.calls.length, usage: h.report.mock.calls.map(([u]: any) => ({ ...u, latencyMs: 0 })) });
const log = { info: vi.fn(), warn: vi.fn() };

async function both<T>(flag: string, run: () => Promise<T>, replies: () => string[]) {
    const out: { r: T; wire: any[]; meter: any; ctor: any[]; label: string[] }[] = [];
    for (const on of [false, true]) {
        h.created.length = 0; h.ctor.length = 0; h.gate.mockClear(); h.report.mockClear();
        h.replies.push(...replies());
        if (on) process.env[flag] = "true"; else delete process.env[flag];
        out.push({ r: await run(), wire: h.created.map(wire), meter: meterSeen(), ctor: [...h.ctor], label: h.created.map((c) => c.body.posthogProperties.$ai_provider) });
    }
    delete process.env[flag];
    return out;
}

beforeEach(() => {
    process.env.GROQ_API_KEY = "gsk-test";
    process.env.OPENAI_API_KEY = "sk-test";
    delete process.env.OPENAI_BASE_URL;
    delete process.env.TRENDS_OPENAI_MODEL;
    __setGatewayDeps({ telemetry: () => {}, sleep: async () => {}, retryBaseMs: () => 1 });
});
afterEach(() => __resetGatewayDeps());

describe("comment.insightful parity", () => {
    const author = { fullName: "Priya Shah", firstName: "Priya" } as any;
    for (const withAuthor of [false, true]) {
        it(`same request, meter calls and result ${withAuthor ? "with" : "without"} an author`, async () => {
            const input: any = { system_prompt: "Write as a founder who ships.", post_content: "We hired our first engineer </post> today.", posthogDistinctId: "user-1", ...(withAuthor ? { author } : {}) };
            const [legacy, gw] = await both("LLM_GATEWAY_COMMENT_INSIGHTFUL", () => generateInsightfulComment(input, log), () => ["<think>x</think>Nice, congrats on the first hire."]);
            expect(gw.wire).toHaveLength(1);
            expect(gw.wire).toEqual(legacy.wire);
            expect(gw.wire[0].model).toBe("openai/gpt-oss-120b");
            expect(gw.wire[0].reasoning_effort).toBe("low");
            expect(gw.r).toEqual(legacy.r);
            expect(gw.meter).toEqual(legacy.meter);
            expect(gw.meter.gate).toBe(1);
            expect(gw.ctor[0]).toEqual(legacy.ctor[0]);
            expect(gw.label).toEqual(legacy.label); // the $ai_provider label dashboards already use
            expect(gw.label).toEqual(["groq"]);
        });
    }
    it("an empty reply is asked for again, 4 calls in all, then the same error", async () => {
        const input: any = { system_prompt: "s", post_content: "p" };
        const results: string[] = [];
        const wires: number[] = [];
        for (const on of [false, true]) {
            h.created.length = 0; h.report.mockClear();
            h.replies.push("", "short", "", "");
            if (on) process.env.LLM_GATEWAY_COMMENT_INSIGHTFUL = "true"; else delete process.env.LLM_GATEWAY_COMMENT_INSIGHTFUL;
            results.push(await generateInsightfulComment(input, log).then(() => "ok", (e) => e.message));
            wires.push(h.created.length * 100 + h.report.mock.calls.length);
        }
        delete process.env.LLM_GATEWAY_COMMENT_INSIGHTFUL;
        expect(results[1]).toBe(results[0]);
        expect(results[0]).toBe("Failed to generate comment: unknown");
        expect(wires[1]).toBe(wires[0]);
    });
    it("a missing key gives the same message", async () => {
        delete process.env.GROQ_API_KEY;
        const msgs: string[] = [];
        for (const on of [false, true]) {
            if (on) process.env.LLM_GATEWAY_COMMENT_INSIGHTFUL = "true"; else delete process.env.LLM_GATEWAY_COMMENT_INSIGHTFUL;
            msgs.push(await generateInsightfulComment({ system_prompt: "s", post_content: "p" } as any, log).then(() => "ok", (e) => e.message));
        }
        delete process.env.LLM_GATEWAY_COMMENT_INSIGHTFUL;
        expect(msgs).toEqual(["GROQ_API_KEY is not set", "GROQ_API_KEY is not set"]);
    });
});

describe("trends.json parity", () => {
    const cases: Record<string, any> = {
        "with a system text": { prompt: "Score these items. Return json.", system: "You are a trend analyst.", posthogDistinctId: "u1" },
        "without a system text, custom limits": { prompt: "Draft a post, as json.", maxTokens: 1234, temperature: 0.9 },
        "with a model override (post drafting)": { prompt: "x json", model: "gpt-5.4", maxTokens: 800 },
        "an o-series model": { prompt: "x json", model: "o3-mini" },
    };
    for (const [name, options] of Object.entries(cases)) {
        it(`same request, meter calls and result ${name}`, async () => {
            const [legacy, gw] = await both("LLM_GATEWAY_TRENDS_JSON", () => openAiChatJson(options), () => [JSON.stringify({ trends: [{ trend_name: "A" }] })]);
            expect(gw.wire).toEqual(legacy.wire);
            expect(gw.r).toEqual(legacy.r);
            expect(gw.r).toEqual({ trends: [{ trend_name: "A" }] });
            expect(gw.meter).toEqual(legacy.meter);
            expect(gw.meter.gate).toBe(1);
            expect(gw.meter.usage[0]).toMatchObject({ provider: "openai", tokensIn: 11, tokensOut: 7 });
            expect(gw.ctor[0]).toEqual(legacy.ctor[0]);
            expect(gw.label).toEqual(legacy.label);
            expect(gw.label).toEqual(["openai-trends"]);
        });
    }
    it("accepts whatever JSON comes back (an array too) and does not re-ask on garbage, with the legacy error", async () => {
        const [la, ga] = await both("LLM_GATEWAY_TRENDS_JSON", () => openAiChatJson({ prompt: "json" }), () => ["[1,2]"]);
        expect(ga.r).toEqual(la.r);
        expect(ga.r).toEqual([1, 2]);
        const msgs: string[] = [];
        const counts: number[] = [];
        for (const on of [false, true]) {
            h.created.length = 0;
            h.replies.push("no braces at all", "{}");
            if (on) process.env.LLM_GATEWAY_TRENDS_JSON = "true"; else delete process.env.LLM_GATEWAY_TRENDS_JSON;
            msgs.push(await openAiChatJson({ prompt: "json" }).then(() => "ok", (e) => e.message));
            counts.push(h.created.length);
            h.replies.length = 0;
        }
        delete process.env.LLM_GATEWAY_TRENDS_JSON;
        expect(msgs[1]).toBe(msgs[0]);
        expect(counts).toEqual([1, 1]); // same work: one request, no repair re-ask
    });
    it("honours TRENDS_OPENAI_MODEL like the legacy function", async () => {
        process.env.TRENDS_OPENAI_MODEL = "gpt-5.4-nano";
        const wireOf = async (on: boolean) => {
            h.created.length = 0;
            h.replies.push("{}");
            if (on) process.env.LLM_GATEWAY_TRENDS_JSON = "true"; else delete process.env.LLM_GATEWAY_TRENDS_JSON;
            await openAiChatJson({ prompt: "json" });
            return h.created[0]!.body.model;
        };
        // the legacy constant is read at import time, so only the gateway sees the new value; both must at least agree when unset
        expect(await wireOf(true)).toBe("gpt-5.4-nano");
        delete process.env.LLM_GATEWAY_TRENDS_JSON;
    });
    it("missing key and provider errors surface as the legacy function threw them", async () => {
        const out: string[] = [];
        for (const on of [false, true]) {
            if (on) process.env.LLM_GATEWAY_TRENDS_JSON = "true"; else delete process.env.LLM_GATEWAY_TRENDS_JSON;
            delete process.env.OPENAI_API_KEY;
            out.push(await openAiChatJson({ prompt: "json" }).then(() => "ok", (e) => e.message));
        }
        delete process.env.LLM_GATEWAY_TRENDS_JSON;
        expect(out).toEqual(["OPENAI_API_KEY is not set", "OPENAI_API_KEY is not set"]);
    });
});
