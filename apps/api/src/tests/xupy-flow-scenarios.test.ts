/**
 * Named scenarios for the Pluto campaign setup flow. A SCRIPTED model (the turns a model could produce, including bad ones) drives the REAL agent loop
 * (runAgentTurn: tool list, setup gate, loop guard, empty results, the end of a turn at a question card, the step limit), while the tools are answered by a
 * small simulated workspace (the `executor` of the loop), so the assertions are about what the loop and the contract guarantee:
 *   which tools were offered, which calls reached the workspace, what the model was told, what the person saw.
 * Real tool behaviour against a real database is in xupy-flow-realdb.test.ts. Live model quality is NOT tested here (see v2/docs/xupy-setup-flow).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({
    query: vi.fn(async () => []), queryOne: vi.fn(async () => null), execute: vi.fn(async () => ({ affectedRows: 1 })), withTransaction: vi.fn(),
}));
vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => "member") }));

import { MAX_STEPS, runAgentTurn } from "../services/agent/agent.service.js";
import { questionBlock } from "../services/agent/ui-blocks.js";
import { GATED_CREATE_TOOLS } from "../services/agent/setup-flow.js";

const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
const say = (t: string) => [{ choices: [{ delta: { content: t } }] }];
const call = (name: string, args: unknown, id = `call_${name}_${Math.random().toString(36).slice(2, 6)}`) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }];
const calls = (...cs: [string, unknown][]) => [{ choices: [{ delta: { tool_calls: cs.map(([name, args], index) => ({ index, id: `c${index}_${name}`, function: { name, arguments: JSON.stringify(args) } })) } }] }];

type State = { campaigns?: { id: string; name: string; status: string; leads: number; sheet?: string }[]; sheets?: { id: string; name: string; leads: number }[]; sop?: { id: string; title: string }[]; accounts?: { id: string; name: string }[] };

/** A small simulated workspace: reads answer from the state, writes only say "waiting for the person" (nothing is stored), ask_choice draws the card. */
function workspace(state: State) {
    const ran: { name: string; args: any }[] = [];
    const executor = async (name: string, rawArgs: string) => {
        const args = rawArgs ? JSON.parse(rawArgs) : {};
        ran.push({ name, args });
        switch (name) {
            case "discover_setup": {
                const n = { campaigns: state.campaigns?.length ?? 0, lead_sheets: state.sheets?.length ?? 0, sender_accounts: state.accounts?.length ?? 0, sop_docs: state.sop?.length ?? 0 };
                return { result: { ok: true, counts: n, summary_line: `Looked at your workspace: ${n.campaigns} campaigns, ${n.lead_sheets} lead sheets`, campaigns: state.campaigns ?? [], lead_sheets: state.sheets ?? [] }, ui: null };
            }
            case "list_follow_up_sops": return { result: { ok: true, count: state.sop?.length ?? 0, docs: state.sop ?? [] }, ui: null };
            case "list_follow_ups": return { result: { ok: true, count: 2, ai_steps: 0, follow_ups: [{ position: 1, mode: "template" }, { position: 2, mode: "template" }] }, ui: null };
            case "list_docs": return { result: { count: 0, docs: [] }, ui: null };
            case "ask_choice": {
                const ui = questionBlock({ id: "q-1", title: "Before I set this up", questions: [{ topic: "campaign", prompt: "Which campaign?", options: [...(state.campaigns ?? []).map((c) => ({ id: c.id, label: c.name })), { id: "__new__", label: "Create a new campaign" }] }] });
                return { result: { ok: true, awaiting_answer: true, question_id: "q-1" }, ui };
            }
            default: return { result: { ok: true, status: "awaiting_user_confirmation", action_id: `a-${ran.length}` }, ui: null };
        }
    };
    return { executor, ran };
}

async function converse(opts: { say: string; turns: any[][]; state?: State; history?: any[]; maxSteps?: number; names?: string[] }) {
    const state = opts.state ?? {};
    const ws = workspace(state);
    const requests: any[] = [];
    let i = 0;
    const client: any = { chat: { completions: { create: async (p: any) => { requests.push(structuredClone(p)); return streamOf(opts.turns[Math.min(i++, opts.turns.length - 1)]!); } } } };
    const events: [string, any][] = [];
    const persisted: any[] = [];
    const names = opts.names ?? [...(state.campaigns ?? []).map((c) => c.name), ...(state.sheets ?? []).map((s) => s.name)];
    const db: any = { query: async (sql: string) => (/FROM campaigns/.test(sql) ? (state.campaigns ?? []).map((c) => ({ name: c.name })) : /FROM lead_sheets/.test(sql) ? (state.sheets ?? []).map((s) => ({ name: s.name })) : []), queryOne: async () => null, execute: async () => ({}) };
    void names;
    const out = await runAgentTurn({
        client, model: "gpt-5.4-mini", history: opts.history ?? [], userMessage: opts.say, maxSteps: opts.maxSteps, executor: ws.executor,
        emit: (e: string, d: any) => events.push([e, d]), persist: async (m: any) => { persisted.push(m); },
        ctx: { db, pool: {}, workspaceId: "ws1", userId: "u1", role: "member", conversationId: "c1", log: { error() {}, warn() {} } },
    });
    return { out, requests, events, persisted, ran: ws.ran, offered: (k = 0) => (requests[k]?.tools ?? []).map((t: any) => t.function.name) as string[] };
}

beforeEach(() => { process.env.XUPY_SETUP_FLOW = "1"; });
afterEach(() => { delete process.env.XUPY_SETUP_FLOW; });

const ONE_CAMPAIGN: State = { campaigns: [{ id: "c1", name: "Recruiters DE", status: "draft", leads: 0, sheet: "s1" }], sheets: [{ id: "s1", name: "Heads of Recruiting DE", leads: 120 }], accounts: [{ id: "a1", name: "Maya" }] };
const MANY: State = {
    campaigns: [{ id: "c1", name: "Recruiters DE", status: "draft", leads: 0 }, { id: "c2", name: "Founders EU", status: "active", leads: 40 }, { id: "c3", name: "CFOs UK", status: "paused", leads: 12 }],
    sheets: [{ id: "s1", name: "Heads of Recruiting DE", leads: 120 }, { id: "s2", name: "Founders EU", leads: 40 }], accounts: [{ id: "a1", name: "Maya" }, { id: "a2", name: "Noah" }],
};
const ANSWER = 'My answers:\n- Campaign: "Recruiters DE" (id c1)\n- Lead sheet: "Heads of Recruiting DE" (id s1)\n- Follow-ups: Pluto follow-ups';

describe("scenario: 'set up the campaign' on a workspace with nothing in it (0 campaigns, 0 lead sheets)", () => {
    it("discovers first, then asks one question card, and the turn ends there: nothing was created", async () => {
        const h = await converse({ say: "set up the campaign", state: {}, turns: [call("discover_setup", {}), call("ask_choice", { questions: [{ topic: "campaign" }, { topic: "lead_sheet" }] }), say("this line is never asked for")] });
        expect(h.ran.map((r) => r.name)).toEqual(["discover_setup", "ask_choice"]);
        expect(h.requests).toHaveLength(2); // no third model call: the card is the question
        expect(h.out).toMatchObject({ awaitingAnswer: true });
        const card = h.events.find(([e, d]) => e === "tool_result" && d.name === "ask_choice")![1].ui;
        expect(card.data.kind).toBe("question");
        const quiet = h.events.find(([e, d]) => e === "tool_result" && d.name === "discover_setup")![1].ui;
        expect(quiet.data).toMatchObject({ kind: "quiet", text: "Looked at your workspace: 0 campaigns, 0 lead sheets" });
        for (const w of GATED_CREATE_TOOLS) expect(h.offered(), w).not.toContain(w);
    });
    it("the question card persists with the conversation (so it can be reloaded) and the model is told to stop", async () => {
        const h = await converse({ say: "set up the campaign", turns: [call("ask_choice", { questions: [{ topic: "campaign" }] })] });
        expect(h.persisted.filter((m) => m.role === "tool")[0].parts[0]).toMatchObject({ type: "tool", name: "ask_choice", ui: { type: "block", data: { kind: "question" } } });
    });
});

describe("scenario: 'set up the campaign' with one campaign and one lead sheet, and with many", () => {
    for (const [label, state] of [["one", ONE_CAMPAIGN], ["many", MANY]] as const) {
        it(`${label}: the creation tools are not offered and a try to create is refused; the existing records are what the question is built from`, async () => {
            const h = await converse({
                say: "set up the campaign", state,
                turns: [calls(["discover_setup", {}]), call("create_lead_sheet", { name: "A brand new sheet", source_type: "custom_list", linkedin_account_id: "a1" }, "try"), call("ask_choice", { questions: [{ topic: "campaign" }] }), say("x")],
            });
            const refused = h.requests[2].messages.filter((m: any) => m.role === "tool").map((m: any) => JSON.parse(m.content)).find((r: any) => r.code === "ask_first");
            expect(refused?.error).toMatch(/Do not create anything before that/);
            expect(h.ran.map((r) => r.name), "the refused creation never reached the workspace").toEqual(["discover_setup", "ask_choice"]);
            const card = h.events.find(([e, d]) => e === "tool_result" && d.name === "ask_choice")![1].ui.data;
            const labels = card.questions[0].options.map((o: any) => o.label);
            for (const c of state.campaigns!) expect(labels).toContain(c.name);
            expect(labels.at(-1)).toBe("Create a new campaign");
        });
    }
    it("after the person answers, the creation tools are offered again and the work happens on the chosen campaign (no duplicate)", async () => {
        const h = await converse({
            say: ANSWER, state: ONE_CAMPAIGN, history: [{ role: "user", content: "set up the campaign" }, { role: "assistant", content: null }],
            turns: [call("use_ai_for_follow_up", { campaign_id: "c1", position: 1, goal: "Thank them for connecting and ask what they do" }), say("Two follow-ups are ready for your review.")],
        });
        expect(h.offered()).toEqual(expect.arrayContaining(["create_lead_sheet", "create_campaign_draft", "use_ai_for_follow_up"]));
        expect(h.ran.map((r) => r.name)).toEqual(["use_ai_for_follow_up"]);
        expect(h.ran[0]!.args.campaign_id).toBe("c1");
    });
    it("a request that names an existing campaign is not vague: no gate", async () => {
        const h = await converse({ say: "set up the campaign Recruiters DE with AI follow-ups", state: ONE_CAMPAIGN, turns: [say("ok")] });
        expect(h.offered()).toContain("create_lead_sheet");
    });
    it("an earlier answer in the same chat keeps the gate open for the next setup request", async () => {
        const h = await converse({ say: "set up another campaign", state: ONE_CAMPAIGN, history: [{ role: "user", content: ANSWER }], turns: [say("ok")] });
        expect(h.offered()).toContain("create_campaign_draft");
    });
});

describe("scenario: 'use the write with AI SOP mode' (the founder's transcript)", () => {
    const state: State = { ...ONE_CAMPAIGN, sop: [{ id: "d1", title: "Follow-up SOP" }] };
    it("with an SOP: reads the steps and the SOP once each, then sets each step with its own goal; every call reaches the workspace exactly once", async () => {
        const h = await converse({
            say: "use the write with AI SOP mode for the follow-ups of Recruiters DE", state,
            turns: [
                calls(["list_follow_ups", { campaign_id: "c1" }], ["list_follow_up_sops", {}]),
                calls(["use_ai_for_follow_up", { campaign_id: "c1", position: 1, goal: "Thank them for connecting and ask what they are working on" }], ["use_ai_for_follow_up", { campaign_id: "c1", position: 2, goal: "Offer a short call and close the loop politely" }]),
                say("Two follow-ups are ready for your review. Each has its own goal."),
            ],
        });
        expect(h.ran.map((r) => r.name)).toEqual(["list_follow_ups", "list_follow_up_sops", "use_ai_for_follow_up", "use_ai_for_follow_up"]);
        expect(new Set(h.ran.map((r) => r.args.goal).filter(Boolean)).size).toBe(2);
        expect(h.offered()).toEqual(expect.arrayContaining(["use_ai_for_follow_up", "edit_follow_up_goal", "use_fixed_follow_up", "list_follow_ups", "list_follow_up_sops"]));
        expect(h.requests.at(-1).messages.some((m: any) => m.role === "tool" && /repeated_call/.test(m.content))).toBe(false);
    });
    it("without an SOP: the empty list is information (one quiet line, a note on the result) and the model answers instead of looping", async () => {
        const h = await converse({
            say: "use the write with AI SOP mode for the follow-ups", state: { ...ONE_CAMPAIGN, sop: [] },
            turns: [call("list_follow_up_sops", {}), call("list_follow_up_sops", {}), say("You have no SOP document for follow-ups yet. I can save one if you paste it here, or we keep fixed texts.")],
        });
        expect(h.ran.map((r) => r.name)).toEqual(["list_follow_up_sops"]); // the second identical call never reached the workspace
        const first = JSON.parse(h.requests[1].messages.filter((m: any) => m.role === "tool")[0].content);
        expect(first).toMatchObject({ count: 0, empty: true });
        expect(first.note).toMatch(/complete answer/);
        const second = JSON.parse(h.requests[2].messages.filter((m: any) => m.role === "tool")[1].content);
        expect(second.repeated_call).toBe(true);
        const lines = h.events.filter(([e, d]) => e === "tool_result" && d.name === "list_follow_up_sops").map(([, d]) => d.ui?.data?.text ?? null);
        expect(lines).toEqual(["Checked your SOP documents: none found", null]);
    });
});

describe("scenario: the same call again and again (the four list_docs in a row)", () => {
    it("runs once, tells the model on the repeat, and from the second repeat takes the tools away for the next call", async () => {
        const h = await converse({ say: "what is in my docs?", turns: [call("list_docs", {}), call("list_docs", {}), call("list_docs", {}), call("list_docs", {}), say("You have no docs.")] });
        expect(h.ran).toHaveLength(1);
        expect(h.requests.map((r) => r.tool_choice)).toEqual(["auto", "auto", "auto", "none", "none"]); // still repeating on the call without tools: it stays without
        const cards = h.events.filter(([e, d]) => e === "tool_result" && d.name === "list_docs");
        expect(cards.map(([, d]) => !!d.ui)).toEqual([true, false, false, false]);
        expect(cards.filter(([, d]) => d.repeated)).toHaveLength(3);
    });
    it("the same arguments in another order are the same call; different arguments are a new call", async () => {
        const h = await converse({ say: "look", turns: [call("list_follow_up_sops", { a: 1, b: 2 }), call("list_follow_up_sops", { b: 2, a: 1 }), call("list_follow_up_sops", { a: 1, b: 3 }), say("done")] });
        expect(h.ran).toHaveLength(2);
    });
    it("a stubborn model that ignores 'no tools' still ends at the step limit, which is unchanged", async () => {
        expect(MAX_STEPS).toBe(20);
        const h = await converse({ say: "what is in my docs?", maxSteps: 6, turns: [call("list_docs", {})] });
        expect(h.requests).toHaveLength(6);
        expect(h.out).toMatchObject({ limited: true });
        expect(h.ran).toHaveLength(1);
    });
    it("a write is not run twice either: an identical create call returns the first result", async () => {
        const args = { campaign_id: "c1", position: 1, goal: "Thank them for connecting and ask what they do" };
        const h = await converse({ say: "use AI for the first follow-up of Recruiters DE", state: ONE_CAMPAIGN, turns: [call("use_ai_for_follow_up", args), call("use_ai_for_follow_up", args), say("ready for your review")] });
        expect(h.ran.map((r) => r.name)).toEqual(["use_ai_for_follow_up"]);
    });
});

describe("scenario: a failed step is a line, not a gap", () => {
    it("the event carries the reason for a failed tool (setup flow on), so the chat can say why", async () => {
        const executor = async () => ({ result: { ok: false, error: "A follow-up written by AI needs a goal." }, ui: null });
        const events: [string, any][] = [];
        const client: any = { chat: { completions: { create: (() => { let i = 0; return async () => streamOf(i++ === 0 ? call("use_ai_for_follow_up", {}) : say("I need a goal for that.")); })() } } };
        await runAgentTurn({ client, model: "m", history: [], userMessage: "use AI", executor, emit: (e: string, d: any) => events.push([e, d]), persist: async () => {}, ctx: { db: {}, workspaceId: "w", userId: "u", role: "member", log: { error() {} } } });
        expect(events.find(([e]) => e === "tool_result")![1]).toMatchObject({ ok: false, error: "A follow-up written by AI needs a goal." });
    });
});

describe("with the flag OFF the loop behaves exactly as before", () => {
    beforeEach(() => { delete process.env.XUPY_SETUP_FLOW; });
    it("no new tools are offered, creation is not gated, and an identical call runs every time", async () => {
        const h = await converse({ say: "set up the campaign", turns: [call("list_docs", {}), call("list_docs", {}), call("list_docs", {}), say("done")] });
        expect(h.offered()).toContain("create_lead_sheet");
        expect(h.offered()).not.toContain("ask_choice");
        expect(h.offered()).not.toContain("use_ai_for_follow_up");
        expect(h.ran).toHaveLength(3);
        expect(h.requests.every((r) => r.tool_choice === "auto")).toBe(true);
        const card = h.events.find(([e]) => e === "tool_result")![1].ui;
        expect(card.data.kind).toBe("generic"); // the old "Count 0" card
    });
    it("a new tool called anyway is an unknown tool", async () => {
        const { executeTool } = await import("../services/agent/tools.js");
        const out = await executeTool("discover_setup", "{}", { db: { query: async () => [], queryOne: async () => null, execute: async () => ({}) }, workspaceId: "w", userId: "u", role: "member" } as any);
        expect(out.result).toMatchObject({ ok: false, error: "Unknown tool: discover_setup" });
    });
});
