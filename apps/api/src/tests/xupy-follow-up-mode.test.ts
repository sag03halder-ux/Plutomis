/**
 * Pluto asks HOW follow-ups are written before it writes them (2026-11-16: it wrote a whole email sequence as fixed text without asking).
 * assertFollowUpModeChosen refuses follow-up steps in a chat until the person answered the follow_up_mode question or said it in their own words,
 * and the steps must match the answer.
 */
import { describe, expect, it } from "vitest";
import { assertFollowUpModeChosen } from "../services/agent/suite/tools-copilot-build.js";
import { SETUP_FLOW_PROMPT } from "../services/agent/suite/copilot-prompt.js";

const ctxWith = (userMessages: any[][], extra: Record<string, any> = {}) => ({
    workspaceId: "ws", userId: "u", conversationId: "conv-1",
    db: { query: async (sql: string) => (/FROM agent_messages/.test(sql) ? userMessages.map((parts) => ({ parts_json: JSON.stringify(parts) })) : []), queryOne: async () => null },
    ...extra,
}) as any;
const text = (t: string) => [{ type: "text", text: t }];
const answer = (id: string) => [{ type: "text", text: "My answers:" }, { type: "choice", question_id: "q", answers: [{ topic: "follow_up_mode", id, label: id }] }];
const fixed = [{ message: "Hi" }, { message: "Again" }];
const ai = [{ message: "Hi", mode: "ai_sop" }, { message: "Again", mode: "ai_sop" }];

describe("assertFollowUpModeChosen", () => {
    it("refuses follow-ups in a chat where the person was never asked how they are written (the 2026-11-16 case)", async () => {
        await expect(assertFollowUpModeChosen(ctxWith([text("write a dedicated email followup sequence for My Ultimate ICP Outreach, educate them")]), fixed)).rejects.toMatchObject({ code: "ask_follow_up_mode" });
    });
    it("lets them through after the person answered the question, and checks the steps match the answer", async () => {
        await expect(assertFollowUpModeChosen(ctxWith([answer("ai_sop"), text("write email follow-ups")]), ai)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([answer("ai_sop")]), fixed)).rejects.toMatchObject({ code: "follow_up_mode_mismatch" });
        await expect(assertFollowUpModeChosen(ctxWith([answer("template")]), fixed)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([answer("template")]), ai)).rejects.toMatchObject({ code: "follow_up_mode_mismatch" });
    });
    it("accepts the person's own words", async () => {
        await expect(assertFollowUpModeChosen(ctxWith([text("make them Pluto follow-ups please")]), ai)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([text("I'll write them, use my own text")]), fixed)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([text("written by AI from my SOP")]), fixed)).rejects.toMatchObject({ code: "follow_up_mode_mismatch" });
    });
    it("the latest answer wins", async () => {
        await expect(assertFollowUpModeChosen(ctxWith([answer("template"), answer("ai_sop")]), fixed)).resolves.toBeUndefined();
    });
    it("does not check calls with no steps, outside a chat, approved cards or plan runs", async () => {
        const none = ctxWith([text("rename the campaign")]);
        await expect(assertFollowUpModeChosen(none, [])).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(none, undefined)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([text("x")], { conversationId: null }), fixed)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([text("x")], { confirmed: true }), fixed)).resolves.toBeUndefined();
        await expect(assertFollowUpModeChosen(ctxWith([text("x")], { fromPlan: true }), fixed)).resolves.toBeUndefined();
    });
    it("never blocks when the history cannot be read", async () => {
        const broken = { workspaceId: "ws", userId: "u", conversationId: "c", db: { query: async () => { throw new Error("db down"); }, queryOne: async () => null } } as any;
        await expect(assertFollowUpModeChosen(broken, fixed)).resolves.toBeUndefined();
    });
    it("the prompt tells Pluto to ask first", () => {
        expect(String(SETUP_FLOW_PROMPT)).toMatch(/Before you write or replace follow-ups .* ask HOW they are written/);
    });
});
