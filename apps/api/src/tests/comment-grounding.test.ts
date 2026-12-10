/**
 * Every AI comment is told to react only to what the post says (GROUNDING_RULES, 2026-11-20): two comments on a freight recruiter's post
 * claimed things the post never said ("agents must front insurance and compliance costs each month") and the author replied "I am sorry, I do
 * not understand".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ calls: [] as any[] }));
vi.mock("../services/ai/groq.js", async (importOriginal) => {
    const real: any = await importOriginal();
    return {
        ...real,
        createGroqClient: () => ({ chat: { completions: { create: async (args: any) => { mocks.calls.push(args); return { choices: [{ message: { content: "You make a fair point about the trade-off." } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }; } } } }),
    };
});
vi.mock("../services/ai-credits/meter.js", () => ({ gateModelCall: async () => undefined, reportModelUsage: () => undefined }));

import { GROUNDING_RULES, generateInsightfulComment } from "../services/ai/generate-insightful-comment.service.js";
import { commentAuthorOf } from "../lib/comment-author-name.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
beforeEach(() => { mocks.calls.length = 0; process.env.GROQ_API_KEY = "k"; });

describe("what a comment may say", () => {
    it("the rules forbid claims the post does not make, steering to a product, and guessing", () => {
        expect(GROUNDING_RULES).toMatch(/React only to what the post itself says/);
        expect(GROUNDING_RULES).toMatch(/Do not add facts, numbers, problems or claims that are not in the post/);
        expect(GROUNDING_RULES).toMatch(/Do not steer the comment toward a product, a service or anything you sell/);
        expect(GROUNDING_RULES).toMatch(/ask about the author's own point/);
        expect(GROUNDING_RULES).not.toMatch(/—/); // no em dashes in what we ask for
    });

    it("they reach the model on the feed path (with the author) and the manual path (without), after the customer's own prompt", async () => {
        const customer = "You write LinkedIn comments as the account owner. Voice: Write for freight brokers. Add a real observation.";
        await generateInsightfulComment({ system_prompt: customer, post_content: "A W-2 broker vs a 1099 agent", author: commentAuthorOf({ author_name: "Bob Ripple", author_urn: "urn:li:fsd_profile:ACoAAB1234567" }) }, log);
        await generateInsightfulComment({ system_prompt: customer, post_content: "A W-2 broker vs a 1099 agent" }, log);
        for (const call of mocks.calls) {
            const system = String(call.messages[0].content);
            expect(system).toContain(GROUNDING_RULES);
            expect(system.indexOf(GROUNDING_RULES)).toBeGreaterThan(system.indexOf(customer));
        }
        expect(String(mocks.calls[0].messages[0].content)).toMatch(/NAMES: the post's author is given/);
    });
});
