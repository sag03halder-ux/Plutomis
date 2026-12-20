/**
 * LLM analytics privacy (lib/posthog-ai-client.ts). Prompts and answers carry customers' email and LinkedIn text, so the PostHog
 * `$ai_generation` events must hold metadata only. These tests drive the REAL @posthog/ai/openai wrapper (the one every call site
 * uses) against a canned provider and a real posthog-node client whose network `fetch` is intercepted, then inspect the exact batch
 * PostHog would receive. Nothing reaches a network.
 */
import { describe, expect, it } from "vitest";
import { PostHog } from "posthog-node";
import { OpenAI } from "@posthog/ai/openai";
import { createAiPostHogClient, resolveAiCaptureContent, scrubAiEvent } from "../lib/posthog-ai-client.js";

const SYSTEM = "SENTINEL_SYSTEM_PROMPT you are writing for Acme";
const USER = "SENTINEL_USER_MESSAGE hi, my email is jane.doe@example.com, call me";
const ANSWER = "SENTINEL_MODEL_ANSWER Dear Jane, thanks for your note";
const TOOL_ARGS = "SENTINEL_TOOL_ARGS jane.doe@example.com";
const ERROR_TEXT = `SENTINEL_ERROR_ECHO failed_generation: ${ANSWER}`;
const SENTINELS = ["SENTINEL_SYSTEM_PROMPT", "SENTINEL_USER_MESSAGE", "jane.doe@example.com", "SENTINEL_MODEL_ANSWER", "SENTINEL_TOOL_ARGS", "SENTINEL_ERROR_ECHO"];

function makePostHog(env: Record<string, string | undefined>) {
    const batches: any[] = [];
    const warnings: string[] = [];
    const client = createAiPostHogClient({
        apiKey: "phc_test",
        host: "http://posthog.invalid",
        env,
        warn: (m) => warnings.push(m),
        clientOptions: {
            flushAt: 1,
            flushInterval: 0,
            disableCompression: true,
            fetch: async (_url: string, options: any) => {
                try { batches.push(JSON.parse(options.body)); } catch { /* not a capture body */ }
                return { status: 200, text: async () => "{}", json: async () => ({}) };
            },
        },
    });
    const events = async () => {
        await client.flush();
        return batches.flatMap((b) => (Array.isArray(b?.batch) ? b.batch : b?.event ? [b] : []));
    };
    return { client, events, warnings };
}

function completion(content: string | null, toolCalls?: any[]) {
    return {
        id: "chatcmpl-1", object: "chat.completion", created: 1, model: "gpt-oss-test",
        choices: [{ index: 0, finish_reason: toolCalls ? "tool_calls" : "stop", message: { role: "assistant", content, ...(toolCalls ? { tool_calls: toolCalls } : {}) } }],
        usage: { prompt_tokens: 111, completion_tokens: 22, total_tokens: 133 },
    };
}

function sse(chunks: any[]) {
    return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

function makeLlm(posthog: any, respond: (body: any) => Response) {
    return new OpenAI({
        apiKey: "k", baseURL: "http://llm.invalid/v1", posthog,
        fetch: (async (_u: any, init: any) => respond(JSON.parse(init.body))) as any,
    });
}

const json = (body: any, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const base = { model: "gpt-oss-test", messages: [{ role: "system", content: SYSTEM }, { role: "user", content: USER }] } as any;
const meta = { posthogDistinctId: "user-42", posthogTraceId: "trace-abc", posthogProperties: { $ai_session_id: "sess-1", $ai_provider: "groq", bot_role: "writer" } };

function expectNoContent(events: any[]) {
    const dump = JSON.stringify(events);
    for (const s of SENTINELS) expect(dump, `leaked ${s}`).not.toContain(s);
}

function expectMetadata(event: any) {
    const p = event.properties;
    expect(event.event).toBe("$ai_generation");
    expect(event.distinct_id).toBe("user-42");
    expect(p.$ai_model).toBe("gpt-oss-test");
    expect(p.$ai_input_tokens).toBe(111);
    expect(p.$ai_output_tokens).toBe(22);
    expect(typeof p.$ai_latency).toBe("number");
    expect(p.$ai_trace_id).toBe("trace-abc");
    expect(p.$ai_session_id).toBe("sess-1");
    expect(p.$ai_provider).toBe("groq");
    expect(p.bot_role).toBe("writer");
    expect(p.$ai_http_status).toBe(200);
}

describe("default settings (privacy mode on)", () => {
    it("sets privacy_mode on the client, which is what @posthog/ai actually reads", () => {
        const { client } = makePostHog({});
        expect((client as any).privacy_mode).toBe(true);
    });

    it("non-streaming chat: no prompt or answer in the payload, metadata kept", async () => {
        const { client, events } = makePostHog({});
        const llm = makeLlm(client, () => json(completion(ANSWER)));
        const res = await llm.chat.completions.create({ ...base, ...meta });
        expect(res.choices[0].message.content).toBe(ANSWER); // the caller still gets the answer
        const evs = await events();
        expect(evs).toHaveLength(1);
        expectNoContent(evs);
        expectMetadata(evs[0]);
        expect(evs[0].properties.$ai_input).toBeNull();
        expect(evs[0].properties.$ai_output_choices).toBeNull();
    });

    it("streaming chat: no content, metadata kept", async () => {
        const { client, events } = makePostHog({});
        const chunk = (delta: any, extra: any = {}) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "gpt-oss-test", choices: [{ index: 0, delta, finish_reason: null }], ...extra });
        const body = sse([
            chunk({ role: "assistant", content: "SENTINEL_MODEL_ANSWER Dear " }),
            chunk({ content: "Jane" }),
            { ...chunk({}), choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 111, completion_tokens: 22, total_tokens: 133 } },
        ]);
        const llm = makeLlm(client, () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
        const stream: any = await llm.chat.completions.create({ ...base, stream: true, stream_options: { include_usage: true }, ...meta });
        let text = "";
        for await (const part of stream) text += part.choices?.[0]?.delta?.content ?? "";
        expect(text).toContain("SENTINEL_MODEL_ANSWER");
        const evs = await events();
        expect(evs).toHaveLength(1);
        expectNoContent(evs);
        expectMetadata(evs[0]);
    });

    it("tool calls: tool-call arguments in input and output are not sent", async () => {
        const { client, events } = makePostHog({});
        const toolCalls = [{ id: "call_1", type: "function", function: { name: "send_email", arguments: JSON.stringify({ to: TOOL_ARGS }) } }];
        const llm = makeLlm(client, () => json(completion(null, toolCalls)));
        await llm.chat.completions.create({
            ...base, ...meta,
            messages: [...base.messages, { role: "assistant", content: null, tool_calls: toolCalls }, { role: "tool", tool_call_id: "call_1", content: TOOL_ARGS }],
            tools: [{ type: "function", function: { name: "send_email", description: "Send an email", parameters: { type: "object", properties: { to: { type: "string" } } } } }],
        });
        const evs = await events();
        expect(evs).toHaveLength(1);
        expectNoContent(evs);
        expectMetadata(evs[0]);
    });

    it("provider error: the error text (which can echo the prompt or generated text) is not sent, status is", async () => {
        const { client, events } = makePostHog({});
        const llm = makeLlm(client, () => json({ error: { message: ERROR_TEXT, type: "invalid_request_error", code: "json_validate_failed" } }, 400));
        await expect(llm.chat.completions.create({ ...base, ...meta, maxRetries: 0 } as any)).rejects.toBeTruthy();
        const evs = await events();
        expect(evs).toHaveLength(1);
        expectNoContent(evs);
        const p = evs[0].properties;
        expect(p.$ai_is_error).toBe(true);
        expect(p.$ai_http_status).toBe(400);
        expect(p.$ai_model).toBe("gpt-oss-test");
        expect(p.$ai_trace_id).toBe("trace-abc");
        expect(JSON.parse(p.$ai_error)).toMatchObject({ redacted: true, status: 400 });
    });

    it("posthogCaptureImmediate: true (captureImmediate path): no content, metadata kept", async () => {
        const { client, events } = makePostHog({});
        const llm = makeLlm(client, () => json(completion(ANSWER)));
        await llm.chat.completions.create({ ...base, ...meta, posthogCaptureImmediate: true });
        const evs = await events();
        expect(evs).toHaveLength(1);
        expectNoContent(evs);
        expectMetadata(evs[0]);
    });

    it("embeddings: the input text is not sent, tokens and model are", async () => {
        const { client, events } = makePostHog({});
        const llm = makeLlm(client, () => json({ object: "list", model: "embed-test", data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 7, total_tokens: 7 } }));
        await llm.embeddings.create({ model: "embed-test", input: USER, ...meta } as any);
        const evs = await events();
        expect(evs).toHaveLength(1);
        expectNoContent(evs);
        const p = evs[0].properties;
        expect(evs[0].event).toBe("$ai_embedding");
        expect(evs[0].distinct_id).toBe("user-42");
        expect(p.$ai_model).toBe("embed-test");
        expect(p.$ai_input_tokens).toBe(7);
        expect(p.$ai_trace_id).toBe("trace-abc");
        expect(p.$ai_input).toBeNull();
    });

    it("a per-call posthogPrivacyMode: false cannot opt a call back in", async () => {
        const { client, events } = makePostHog({});
        const llm = makeLlm(client, () => json(completion(ANSWER)));
        await llm.chat.completions.create({ ...base, ...meta, posthogPrivacyMode: false });
        const evs = await events();
        expectNoContent(evs);
        expectMetadata(evs[0]);
    });

    it("garbage values of the flag keep privacy on", () => {
        for (const v of ["", "false", "0", "yes", "1", "TRUEISH"]) {
            expect(resolveAiCaptureContent({ POSTHOG_AI_CAPTURE_CONTENT: v })).toBe(false);
        }
    });
});

describe("POSTHOG_AI_CAPTURE_CONTENT opt-in", () => {
    it("outside production, true sends full content (and still sends metadata)", async () => {
        const { client, events, warnings } = makePostHog({ POSTHOG_AI_CAPTURE_CONTENT: "true", NODE_ENV: "development" });
        expect((client as any).privacy_mode).toBe(false);
        const llm = makeLlm(client, () => json(completion(ANSWER)));
        await llm.chat.completions.create({ ...base, ...meta });
        const evs = await events();
        const dump = JSON.stringify(evs);
        expect(dump).toContain("SENTINEL_SYSTEM_PROMPT");
        expect(dump).toContain("SENTINEL_USER_MESSAGE");
        expect(dump).toContain("SENTINEL_MODEL_ANSWER");
        expectMetadata(evs[0]);
        expect(warnings).toEqual([]);
    });

    it("is honoured only when NODE_ENV is exactly development or test (trimmed, any case)", () => {
        for (const env of ["development", "test", " Development ", "TEST"]) {
            expect(resolveAiCaptureContent({ POSTHOG_AI_CAPTURE_CONTENT: "TRUE ", NODE_ENV: env }), `NODE_ENV=${env}`).toBe(true);
        }
    });

    it("fails closed for production in any spelling, staging, junk and unset NODE_ENV", async () => {
        for (const env of ["production", "Production", " PRODUCTION ", "prod", "staging", "dev", "", "undefined", undefined]) {
            const refused: string[] = [];
            expect(resolveAiCaptureContent({ POSTHOG_AI_CAPTURE_CONTENT: "true", NODE_ENV: env }, (m) => refused.push(m)), `NODE_ENV=${env}`).toBe(false);
            expect(refused, `NODE_ENV=${env}`).toHaveLength(1);
        }
        // and end to end: unset NODE_ENV sends no content
        const { client, events, warnings } = makePostHog({ POSTHOG_AI_CAPTURE_CONTENT: "true" });
        const llm = makeLlm(client, () => json(completion(ANSWER)));
        await llm.chat.completions.create({ ...base, ...meta });
        const evs = await events();
        expectNoContent(evs);
        expectMetadata(evs[0]);
        expect(warnings).toHaveLength(1);
    });

    it("in production the flag is ignored: no content is sent and one warning is logged", async () => {
        const { client, events, warnings } = makePostHog({ POSTHOG_AI_CAPTURE_CONTENT: "true", NODE_ENV: "production" });
        expect((client as any).privacy_mode).toBe(true);
        const llm = makeLlm(client, () => json(completion(ANSWER)));
        await llm.chat.completions.create({ ...base, ...meta });
        await llm.chat.completions.create({ ...base, ...meta });
        const evs = await events();
        expect(evs).toHaveLength(2);
        expectNoContent(evs);
        expectMetadata(evs[0]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/POSTHOG_AI_CAPTURE_CONTENT.*production/);
    });

    it("resolveAiCaptureContent reports the refusal", () => {
        const refused: string[] = [];
        expect(resolveAiCaptureContent({ POSTHOG_AI_CAPTURE_CONTENT: "true", NODE_ENV: "production" }, (m) => refused.push(m))).toBe(false);
        expect(refused).toHaveLength(1);
        expect(resolveAiCaptureContent({ NODE_ENV: "production" }, (m) => refused.push(m))).toBe(false);
        expect(refused).toHaveLength(1);
    });
});

describe("$exception events (exception autocapture enabled later on this client)", () => {
    it("drops message text, source lines and locals; keeps type, module and frame locations", async () => {
        const { client, events } = makePostHog({});
        // What posthog-node builds for captureException: the error text can quote the prompt, and frames can carry source lines and locals.
        const err = new Error(`${USER} / ${ANSWER}`);
        err.name = "ProviderError";
        client.captureException(err, "user-42", { $ai_trace_id: "trace-abc" });
        const evs = await events();
        const ex = evs.find((e: any) => e.event === "$exception");
        expect(ex).toBeTruthy();
        for (const s of ["SENTINEL_USER_MESSAGE", "SENTINEL_MODEL_ANSWER", "jane.doe@example.com"]) expect(JSON.stringify(ex), `leaked ${s}`).not.toContain(s);
        expect(ex.properties.$exception_list[0].type).toBe("ProviderError");
        expect(ex.properties.$exception_list[0]).not.toHaveProperty("value");
        expect(ex.properties.$ai_trace_id).toBe("trace-abc");
    });

    it("scrubAiEvent strips every free-text exception field and keeps the rest", () => {
        const out: any = scrubAiEvent({
            event: "$exception",
            properties: {
                $exception_message: USER, $exception_values: [USER], $exception_level: "error", $ai_trace_id: "t",
                $exception_list: [{
                    type: "Error", value: USER, module: "m", mechanism: { handled: true, type: "generic" },
                    stacktrace: { type: "raw", frames: [{ platform: "node:javascript", filename: "a.ts", function: "f", lineno: 3, colno: 4, in_app: true, context_line: USER, pre_context: [USER], post_context: [ANSWER], vars: { prompt: USER } }] },
                }],
            },
        });
        const dump = JSON.stringify(out);
        expect(dump).not.toContain("SENTINEL_USER_MESSAGE");
        expect(dump).not.toContain("SENTINEL_MODEL_ANSWER");
        expect(out.properties).toMatchObject({ $exception_level: "error", $ai_trace_id: "t" });
        const [ex] = out.properties.$exception_list;
        expect(ex).toMatchObject({ type: "Error", module: "m", mechanism: { handled: true } });
        expect(ex.stacktrace.frames[0]).toEqual({ platform: "node:javascript", filename: "a.ts", function: "f", lineno: 3, colno: 4, in_app: true });
    });
});

describe("scrubAiEvent (before_send hook)", () => {
    it("nulls content on any $ai_* event, even when the wrapper did not redact", () => {
        const out = scrubAiEvent({
            event: "$ai_generation",
            properties: { $ai_input: [{ role: "user", content: USER }], $ai_output_choices: [{ content: ANSWER }], $ai_input_state: USER, $ai_output_state: ANSWER, $ai_model: "m", $ai_input_tokens: 5 },
        });
        expect(out!.properties).toMatchObject({ $ai_input: null, $ai_output_choices: null, $ai_input_state: null, $ai_output_state: null, $ai_model: "m", $ai_input_tokens: 5 });
    });

    it("leaves non-AI events untouched and does not mutate its input", () => {
        const plain = { event: "checkout.started", properties: { $ai_input: "keep", seats: 3 } };
        expect(scrubAiEvent(plain)).toBe(plain);
        const ai = { event: "$ai_span", properties: { $ai_input_state: "x" } };
        scrubAiEvent(ai);
        expect(ai.properties.$ai_input_state).toBe("x");
        expect(scrubAiEvent(null)).toBeNull();
    });
});

describe("harness control", () => {
    it("an unprotected PostHog client (the old behaviour) DOES leak the sentinels, so the checks above can fail", async () => {
        const batches: any[] = [];
        const raw = new PostHog("phc_test", {
            host: "http://posthog.invalid", flushAt: 1, flushInterval: 0, disableCompression: true,
            fetch: async (_u: string, o: any) => { batches.push(JSON.parse(o.body)); return { status: 200, text: async () => "{}", json: async () => ({}) }; },
        } as any);
        const llm = makeLlm(raw, () => json(completion(ANSWER)));
        await llm.chat.completions.create({ ...base, ...meta });
        await raw.flush();
        const dump = JSON.stringify(batches);
        expect(dump).toContain("SENTINEL_USER_MESSAGE");
        expect(dump).toContain("SENTINEL_MODEL_ANSWER");
    });
});
