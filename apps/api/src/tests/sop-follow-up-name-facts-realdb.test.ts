/**
 * AI follow-ups use the lead's name and several facts, on a real database (migrations 103 and 104), through the real send service,
 * the real SOP reader and the real audit table. Only the model and Unipile are faked.
 *
 * Skipped unless SOP_FOLLOWUP_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GOOD, llmOk, sopFixture, TWO_FACTS, type Fixture } from "./helpers/sop-fixture.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";

const URL_ = process.env.SOP_FOLLOWUP_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ llm: vi.fn(), increment: vi.fn(), profile: vi.fn(), posts: vi.fn(), groq: vi.fn() }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../services/bot/llm.js", async (importOriginal) => ({ ...((await importOriginal()) as any), groqLlm: (req: any) => mocks.llm(req) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: (...a: any[]) => mocks.posts(...a), fetchLinkedInProfile: (...a: any[]) => mocks.profile(...a), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-nf", row: { id: "x" } }) }));
vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: (...a: any[]) => mocks.groq(...a) }));

describe.skipIf(!URL_)("AI follow-ups: name and facts (real database)", () => {
    let execute: any, queryOne: any, closePool: any, sendFollowUpMessage: any, previewSopFollowUp: any;
    let F: Fixture;
    let CAMP: string;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const sent: string[] = [];
    const STEPS = [{ mode: "ai_sop", message: "Hi {{first_name}}, did you see my note? Happy to share details.", delay: 1, ai_goal: "Ask if they saw my note" }, { message: "Plain second follow-up", delay: 2 }];
    const NO_GREETING = "As Head of Sales at Northwind you likely juggle a lot of pipeline. Would a free 15 minute pipeline review help?";
    const send = (leadId: string, over: Record<string, any> = {}) =>
        sendFollowUpMessage(null, { lead_id: leadId, account_id: F.ACC, message: STEPS[0]!.message, message_index: 0, campaign_id: CAMP, sop_mode: true, ...over }, log);
    const prompt = (call = 0) => JSON.stringify(mocks.llm.mock.calls[call]![0].messages);
    const userMsg = (call = 0) => String(mocks.llm.mock.calls[call]![0].messages[1].content);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ sendFollowUpMessage } = await import("../services/send-follow-up-message.service.js"));
        ({ previewSopFollowUp } = await import("../services/follow-ups/sop-follow-up.service.js"));
        const { query } = (await import("@plutomis/db")) as any;
        F = sopFixture("nf", { execute, query, queryOne });
        await F.seed();
        CAMP = await F.campaign({ name: "Name and facts", follow_up_messages: STEPS });
        mocks.increment.mockResolvedValue({ success: true });
        vi.stubGlobal("fetch", async (_url: string, init: any) => {
            sent.push(String(init?.body?.get?.("text") ?? ""));
            return { ok: true, status: 200, text: async () => JSON.stringify({ chat_id: "chat-nf", id: `m-${sent.length}` }), json: async () => ({}) };
        });
    });
    afterAll(async () => {
        await F?.cleanup();
        vi.unstubAllGlobals();
        await closePool?.();
    });
    beforeEach(async () => {
        sent.length = 0;
        mocks.llm.mockReset();
        mocks.llm.mockResolvedValue(llmOk());
        mocks.profile.mockReset();
        mocks.posts.mockReset();
        mocks.groq.mockReset();
        mocks.profile.mockResolvedValue({ summary: "I build outbound teams that book meetings with logistics buyers.", public_identifier: "jordan-lee" });
        mocks.posts.mockResolvedValue({ items: [] });
        await F.tagDoc(true);
    });

    describe("the name", () => {
        it("a message the model wrote without a greeting leaves with one: the lead is greeted by first name, and the stored text is what was sent", async () => {
            const lead = await F.lead(CAMP);
            mocks.llm.mockResolvedValue(llmOk(NO_GREETING));
            await send(lead);
            expect(sent).toEqual([`Hi Jordan,\n${NO_GREETING}`]);
            const [row] = await F.rows(lead);
            expect(row).toMatchObject({ mode: "ai", final_text: `Hi Jordan,\n${NO_GREETING}` });
        });
        it("a message that already greets them is sent as written (never a second greeting)", async () => {
            const lead = await F.lead(CAMP);
            await send(lead);
            expect(sent).toEqual([GOOD()]);
        });
        it("a lead whose name is not a real first name is not greeted by name, and the prompt has no first_name line for them", async () => {
            const lead = await F.lead(CAMP, { name: "Acme Marketing Agency", first_name: "Acme" });
            mocks.llm.mockResolvedValue(llmOk(NO_GREETING));
            await send(lead);
            expect(sent).toEqual([NO_GREETING]);
            expect(userMsg()).not.toContain("first_name:");
        });
        it("a title in front of the name and an ALL CAPS name still give a normal greeting", async () => {
            const lead = await F.lead(CAMP, { name: "DR. JORDAN LEE", first_name: "DR." });
            mocks.llm.mockResolvedValue(llmOk(NO_GREETING));
            await send(lead);
            expect(sent).toEqual([`Hi Jordan,\n${NO_GREETING}`]);
            expect(userMsg()).toContain("first_name: Jordan");
        });
        it("the preview shows the same message the send writes, greeting included", async () => {
            const lead = await F.lead(CAMP);
            mocks.llm.mockResolvedValue(llmOk(NO_GREETING));
            const p = await previewSopFollowUp({ workspaceId: F.WS, campaignId: CAMP, leadId: lead, stepIndex: 0, step: STEPS[0], log });
            expect(p).toMatchObject({ source: "ai", text: `Hi Jordan,\n${NO_GREETING}` });
            expect(userMsg()).toContain("Most useful to mention");
        });
    });

    describe("several facts", () => {
        const ONE = [{ source: "lead", quote: "Head of Sales at Northwind" }];
        it("the prompt carries the ranked list of things to mention and the rule for two or three facts", async () => {
            const lead = await F.lead(CAMP);
            await send(lead);
            expect(prompt()).toContain("two or three concrete facts");
            expect(userMsg()).toMatch(/Most useful to mention[\s\S]*1\. /);
            expect(userMsg()).toContain("About, in their words: I build outbound teams that book meetings with logistics buyers.");
        });
        it("a hiring signal of a Daily ICP lead is offered as a fact", async () => {
            const lead = await F.lead(CAMP, { signal_job_title: "Sales Development Representative" });
            await send(lead);
            expect(userMsg()).toContain("currently hiring for: Sales Development Representative");
            expect(userMsg()).toContain("hiring: Sales Development Representative");
        });
        it("a valid message with one fact is asked ONCE more for a second fact, and the richer one is sent", async () => {
            const lead = await F.lead(CAMP);
            mocks.llm.mockResolvedValueOnce(llmOk(GOOD(), ONE)).mockResolvedValueOnce(llmOk(`Hi Jordan, as Head of Sales at Northwind you build outbound teams that book meetings with logistics buyers. Would a free 15 minute pipeline review help?`, TWO_FACTS));
            await send(lead);
            expect(mocks.llm).toHaveBeenCalledTimes(2);
            expect(JSON.stringify(mocks.llm.mock.calls[1]![0].messages)).toContain("weaves in a second concrete fact");
            expect(sent[0]).toContain("outbound teams that book meetings");
            const [row] = await F.rows(lead);
            expect(JSON.parse(row.facts_used)).toEqual(TWO_FACTS);
            expect(row.tokens_in).toBe(200);
        });
        it.each([
            ["the second call fails", () => mocks.llm.mockResolvedValueOnce(llmOk(GOOD(), ONE)).mockRejectedValueOnce(Object.assign(new Error("Model call failed: 503"), { retryable: true }))],
            ["the second message breaks a rule (an invented company)", () => mocks.llm.mockResolvedValueOnce(llmOk(GOOD(), ONE)).mockResolvedValueOnce(llmOk("Hi Jordan, Zenith Summit was great, as Head of Sales at Northwind you know. A free 15 minute pipeline review?", TWO_FACTS))],
            ["the second message is unreadable", () => mocks.llm.mockResolvedValueOnce(llmOk(GOOD(), ONE)).mockResolvedValueOnce({ text: "nope", tokensIn: 5, tokensOut: 5, model: "fake-writer" })],
            ["the second message is no richer", () => mocks.llm.mockResolvedValueOnce(llmOk(GOOD(), ONE)).mockResolvedValueOnce(llmOk(`${GOOD()} `.replace("likely ", ""), ONE))],
        ])("the first valid message is sent when %s (never the template, never a third call)", async (_why, setup) => {
            const lead = await F.lead(CAMP);
            setup();
            await send(lead);
            expect(mocks.llm).toHaveBeenCalledTimes(2);
            expect(sent).toEqual([GOOD()]);
            expect((await F.rows(lead))[0]).toMatchObject({ mode: "ai", fallback_reason: null });
        });
        it("a lead with only one usable fact is not asked a second time", async () => {
            const lead = await F.lead(CAMP, { headline: null, occupation: null, current_company: "Northwind", location: null, signal_job_title: null });
            mocks.profile.mockResolvedValue({ summary: "" });
            mocks.llm.mockResolvedValue(llmOk("Hi Jordan, Northwind looks like a busy place. Would a free 15 minute pipeline review help your team?", [{ source: "lead", quote: "Northwind" }]));
            await send(lead);
            expect(mocks.llm).toHaveBeenCalledTimes(1);
            expect(sent).toHaveLength(1);
        });
        it("a rejected first message still gets its one repair, as before (two calls at most)", async () => {
            const lead = await F.lead(CAMP);
            mocks.llm.mockResolvedValueOnce(llmOk("Hi Jordan, I guarantee a free 15 minute pipeline review helps Head of Sales at Northwind.", ONE)).mockResolvedValueOnce(llmOk());
            await send(lead);
            expect(mocks.llm).toHaveBeenCalledTimes(2);
            expect(sent).toEqual([GOOD()]);
        });
    });

    describe("thin data and why", () => {
        it("a lead with nothing but a name, when LinkedIn would not give About and posts (rate limit): the reason says so, and the model is not asked", async () => {
            const lead = await F.lead(CAMP, { headline: null, occupation: null, current_company: null, location: null });
            mocks.profile.mockRejectedValue(new LinkedInServiceError(429, "Too Many Requests"));
            mocks.posts.mockRejectedValue(new LinkedInServiceError(429, "Too Many Requests"));
            await send(lead);
            expect(mocks.llm).not.toHaveBeenCalled();
            expect(sent[0]).toMatch(/^Hi Jordan, did you see my note/);
            const [row] = await F.rows(lead);
            expect(row).toMatchObject({ mode: "fallback", fallback_reason: "profile_extras_unavailable", extras_status: "rate_limited" });
            expect(row.fallback_detail).toMatch(/could not be read from LinkedIn/);
        });
        it("a lead with nothing public is still no_lead_facts (nothing was withheld)", async () => {
            const lead = await F.lead(CAMP, { headline: null, occupation: null, current_company: null, location: null });
            mocks.profile.mockResolvedValue({ summary: "" });
            await send(lead);
            expect((await F.rows(lead))[0]).toMatchObject({ fallback_reason: "no_lead_facts", extras_status: "none" });
        });
        it("when only the headline is there and About could not be read, the message is still written with the name and that fact", async () => {
            const lead = await F.lead(CAMP, { current_company: null, occupation: null, location: null });
            mocks.profile.mockRejectedValue(new LinkedInServiceError(500, "boom"));
            mocks.posts.mockRejectedValue(new LinkedInServiceError(500, "boom"));
            mocks.llm.mockResolvedValue(llmOk(NO_GREETING, [{ source: "lead", quote: "Head of Sales at Northwind" }]));
            await send(lead);
            expect(sent).toEqual([`Hi Jordan,\n${NO_GREETING}`]);
            expect((await F.rows(lead))[0]).toMatchObject({ mode: "ai", extras_status: "error" });
        });
    });
});
