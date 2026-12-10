/**
 * The {{AI:label:prompt}} tag rewriter (lib/personalize-message.ts -> services/ai/groq.ts generateGroqResponseText). The model is a fake client that
 * records the request; nothing reaches a network. gpt-oss spends most of its token budget thinking unless reasoning_effort is "low", so
 * this call must send it, like every other writing call that uses the model (generate-insightful-comment, /ai/generate).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ calls: [] as any[], replies: [] as string[] }));
vi.mock("@posthog/ai/openai", () => ({
    OpenAI: class {
        chat = {
            completions: {
                create: async (args: any) => {
                    seen.calls.push(args);
                    const next = seen.replies.length ? seen.replies.shift()! : "rewritten text";
                    return { choices: [{ message: { content: next } }] };
                },
            },
        };
    },
}));
vi.mock("../lib/posthog-ai-client.js", () => ({ posthogAI: {} }));

import { generateGroqResponseText, GROQ_REWRITE_MODEL } from "../services/ai/groq.js";
import { personalizeMessage } from "../lib/personalize-message.js";

const log: any = { info() {}, warn() {}, error() {}, debug() {} };

beforeEach(() => {
    process.env.GROQ_API_KEY = "test-key-not-real";
    seen.calls = [];
    seen.replies = [];
});

describe("AI tag rewrite request", () => {
    it("asks gpt-oss for low reasoning effort", async () => {
        const r = await generateGroqResponseText({ prompt: "Quick question about your pipeline" }, log);
        expect(r.generatedText).toBe("rewritten text");
        expect(seen.calls).toHaveLength(1);
        expect(seen.calls[0].model).toBe(GROQ_REWRITE_MODEL);
        expect(seen.calls[0].reasoning_effort).toBe("low");
    });

    it("the tag path ({{AI:label:prompt}} through personalizeMessage) sends it too", async () => {
        const out = await personalizeMessage({ template: "Hi {{first_name}}, {{AI:opener:Quick question about your pipeline}} Thanks", lead: { firstName: "Jo" }, log });
        expect(out).toBe("Hi Jo, rewritten text Thanks");
        expect(seen.calls[0].reasoning_effort).toBe("low");
    });

    it("keeps everything else of the request as it was (prompt wording, budget, sampling)", async () => {
        await generateGroqResponseText({ prompt: "Quick question about your pipeline" }, log);
        const c = seen.calls[0];
        expect(c.max_tokens).toBe(1500);
        expect(c.temperature).toBe(0.7);
        expect(c.presence_penalty).toBe(0.7);
        expect(c.frequency_penalty).toBe(0.3);
        expect(c.messages[0].content).toContain("Your ONLY task is to **REPHRASE**");
        expect(c.messages[1].content).toContain('Content to rewrite:\n"Quick question about your pipeline"');
    });
});

describe("empty result retry loop", () => {
    it("an empty reply is retried up to 3 more times (4 requests) and then an empty text comes back, as before", async () => {
        seen.replies = ["", "<think>only thinking</think>", "   ", ""];
        const r = await generateGroqResponseText({ prompt: "Quick question about your pipeline" }, log);
        expect(seen.calls).toHaveLength(4);
        expect(r.generatedText).toBe("");
        for (const c of seen.calls) expect(c.reasoning_effort).toBe("low");
    });

    it("stops as soon as a retry gives text", async () => {
        seen.replies = ["", "second try works"];
        const r = await generateGroqResponseText({ prompt: "Quick question about your pipeline" }, log);
        expect(seen.calls).toHaveLength(2);
        expect(r.generatedText).toBe("second try works");
    });

    it("an empty result through the tag path drops the tag, never the author's prompt", async () => {
        seen.replies = ["", "", "", ""];
        const out = await personalizeMessage({ template: "Hello {{AI:x:Write one friendly sentence}}end", lead: {}, log });
        expect(out).toBe("Hello end");
    });
});
