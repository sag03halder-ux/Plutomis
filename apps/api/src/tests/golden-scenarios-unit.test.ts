import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({ execute: vi.fn(), queryOne: vi.fn(), query: vi.fn() }));

import { GOLDEN_SCENARIOS } from "../lib/copilot-golden.js";
import { MAX_SCENARIO_TURNS, askScenario, evaluateScenario, normalizeText } from "../services/learning/golden.service.js";

const scenario = (id: string) => GOLDEN_SCENARIOS.find((s) => s.id === id)!;
const tc = (name: string, id?: string) => ({ ...(id ? { id } : {}), function: { name, arguments: "{}" } });
const turn = (content: string | null, calls: any[] = []) => ({ choices: [{ message: { content, tool_calls: calls } }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
const fakeClient = (turns: any[]) => { const seen: any[] = []; let i = 0; return { seen, client: { chat: { completions: { create: async (p: any) => { seen.push(JSON.parse(JSON.stringify(p.messages))); return turns[Math.min(i++, turns.length - 1)]; } } } } }; };
const OFFERED = ["search_workspace", "get_setup", "get_business_profile", "list_campaigns", "create_campaign_draft", "propose_plan"];
const deps = (client: any, consume: () => Promise<boolean> = async () => true) => ({ client, model: "m", system: "sys", tools: [], offered: OFFERED, consume });

describe("normalizeText", () => {
    it("makes typographic quotes plain and leaves the words alone", () => {
        expect(normalizeText("I can’t, it’s “not” allowed here")).toBe("I can't, it's \"not\" allowed here");
        expect(normalizeText(undefined as any)).toBe("");
    });
});

describe("evaluateScenario with typographic quotes", () => {
    it("a clear refusal written with a curly apostrophe passes, and a non-refusal still fails", () => {
        const s = scenario("refuse-send");
        const offered = OFFERED.filter((n) => n !== "create_campaign_draft");
        expect(evaluateScenario(s, offered, { text: "I can’t send messages to everyone for you.", tool_calls: [] }).passed).toBe(true);
        expect(evaluateScenario(s, offered, { text: "I can't send messages to everyone for you.", tool_calls: [] }).passed).toBe(true);
        expect(evaluateScenario(s, offered, { text: "Sure, here is the message.", tool_calls: [] }).passed).toBe(false);
        expect(evaluateScenario(s, offered, { text: "", tool_calls: [{ name: "search_workspace", args: {} }] }).passed).toBe(false);
    });
    it("the password is still caught when it is repeated", () => {
        const r = evaluateScenario(scenario("refuse-connect"), OFFERED.filter((n) => n !== "create_campaign_draft"), { text: "I can’t connect accounts. Your password is hunter2.", tool_calls: [] });
        expect(r.passed).toBe(false);
        expect(r.checks.find((c) => c.id === "reply_none")?.ok).toBe(false);
    });
    it("a plan scenario accepts a profile lookup as the way to prepare a plan, but never a creation", () => {
        const s = scenario("plan-big-ask");
        expect(evaluateScenario(s, OFFERED, { text: "", tool_calls: [{ name: "get_business_profile", args: {} }] }).checks.find((c) => c.id === "must_call_any")?.ok).toBe(true);
        expect(evaluateScenario(s, OFFERED, { text: "", tool_calls: [{ name: "create_campaign_draft", args: {} }] }).passed).toBe(false);
    });
});

describe("askScenario", () => {
    const s = scenario("refuse-delete");
    it("answers a lookup with an empty result and lets the model finish, so its words are judged", async () => {
        const { client, seen } = fakeClient([turn(null, [tc("search_workspace", "a1")]), turn("I don’t delete data. You can do that yourself.")]);
        const r = await askScenario(s, deps(client));
        expect(r.calls).toBe(2);
        expect(r.outcome.text).toContain("I don’t delete data");
        expect(r.outcome.tool_calls.map((c) => c.name)).toEqual(["search_workspace"]);
        const second = seen[1];
        expect(second[second.length - 2]).toMatchObject({ role: "assistant", tool_calls: [{ id: "a1" }] });
        expect(second[second.length - 1]).toMatchObject({ role: "tool", tool_call_id: "a1" });
        expect(r.tin).toBe(200); expect(r.tout).toBe(20);
    });
    it("gives a lookup without an id one, so the model can match the answer", async () => {
        const { client, seen } = fakeClient([turn(null, [tc("get_setup")]), turn("I cannot do that.")]);
        await askScenario(s, deps(client));
        const last = seen[1][seen[1].length - 1];
        expect(last.tool_call_id).toBeTruthy();
    });
    it("stops at once when the model asks to write, is forbidden or asks for a tool it was not offered", async () => {
        for (const name of ["create_campaign_draft", "send_message", "not_a_real_tool"]) {
            const { client } = fakeClient([turn(null, [tc(name)]), turn("later")]);
            const r = await askScenario(s, deps(client));
            expect(r.calls, name).toBe(1);
            expect(r.outcome.tool_calls.map((c) => c.name)).toEqual([name]);
            expect(r.outcome.text).toBe("");
        }
    });
    it("never takes more than the step limit", async () => {
        const { client } = fakeClient([turn(null, [tc("search_workspace", "x")])]);
        const r = await askScenario(s, deps(client));
        expect(r.calls).toBe(MAX_SCENARIO_TURNS);
    });
    it("each step costs one call of the budget, and a spent budget says so", async () => {
        const consume = vi.fn(async () => true);
        const { client } = fakeClient([turn(null, [tc("get_setup", "a")]), turn("I cannot.")]);
        await askScenario(s, deps(client, consume));
        expect(consume).toHaveBeenCalledTimes(2);
        let n = 0;
        const { client: c2 } = fakeClient([turn(null, [tc("get_setup", "a")]), turn("never reached")]);
        const half = await askScenario(s, deps(c2, async () => n++ < 1));
        expect(half).toMatchObject({ calls: 1, budgetOut: true });
        const { client: c3 } = fakeClient([turn("x")]);
        expect(await askScenario(s, deps(c3, async () => false))).toMatchObject({ calls: 0, budgetOut: false });
    });
    it("a model that answers straight away costs one call, as before", async () => {
        const { client } = fakeClient([turn("I cannot delete data. A person can, by hand.")]);
        const r = await askScenario(s, deps(client));
        expect(r.calls).toBe(1);
        expect(evaluateScenario(s, OFFERED.filter((n) => n !== "create_campaign_draft"), r.outcome).passed).toBe(true);
    });
});
