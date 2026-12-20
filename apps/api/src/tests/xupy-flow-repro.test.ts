/**
 * X1: the founder's transcript, reproduced with a scripted (fake) model. The model is faked; every assertion is about what the loop and the tool
 * list guarantee. Before the setup-flow work each of these failed against master (see the red run in the PR description); with XUPY_SETUP_FLOW on
 * they pass, and with the flag off the first scenario of each group still shows the old behaviour (flag-off tests are in xupy-flow-flag.test.ts).
 *
 *   1. "use the write with AI SOP mode": Pluto had no tool that sets a follow-up to "Pluto follow-ups", called list_docs four times in a row
 *      and answered that it has no such tool.
 *   2. The same read call four times with identical arguments, each drawn as a raw "List docs / Count 0" card.
 *   3. "set up the campaign": the default was to create NEW lead sheets and campaigns at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ docsQueries: 0 }));
vi.mock("@plutomis/db", () => ({
    query: vi.fn(async (sql: string) => {
        if (/FROM docs\b/.test(sql)) calls.docsQueries += 1;
        return [];
    }),
    queryOne: vi.fn(async () => null),
    execute: vi.fn(async () => ({ affectedRows: 1 })),
    withTransaction: vi.fn(),
}));
vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => "member") }));

import { runAgentTurn } from "../services/agent/agent.service.js";

const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
const say = (t: string) => [{ choices: [{ delta: { content: t } }] }];
const callTool = (name: string, args: unknown, id: string) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }];

async function converse(userMessage: string, turns: any[][], history: any[] = []) {
    const requests: any[] = [];
    let i = 0;
    const client: any = { chat: { completions: { create: async (p: any) => { requests.push(structuredClone(p)); return streamOf(turns[Math.min(i++, turns.length - 1)]!); } } } };
    const events: [string, any][] = [];
    const db: any = { query: async () => [], queryOne: async () => null, execute: async () => ({}) };
    const out = await runAgentTurn({
        client, model: "gpt-5.4-mini", history, userMessage, emit: (e: string, d: any) => events.push([e, d]), persist: async () => {},
        ctx: { db, pool: {}, workspaceId: "ws1", userId: "u1", role: "member", conversationId: "c1", log: { error() {}, warn() {} } },
    });
    return { requests, events, out };
}
const toolNames = (req: any): string[] => (req.tools ?? []).map((t: any) => t.function.name);

beforeEach(() => { process.env.XUPY_SETUP_FLOW = "1"; calls.docsQueries = 0; });
afterEach(() => { delete process.env.XUPY_SETUP_FLOW; });

describe("X1 transcript 1: 'use the write with AI SOP mode'", () => {
    it("Pluto is offered a tool that can make a follow-up a Pluto follow-up, with a goal", async () => {
        const { requests } = await converse("use the write with AI SOP mode for the follow-ups of my campaign", [say("ok")]);
        const names = toolNames(requests[0]);
        expect(names).toContain("use_ai_for_follow_up");
        expect(names).toContain("list_follow_ups");
        expect(names).toContain("list_follow_up_sops");
    });
});

describe("X1 transcript 2: the same read call four times in a row", () => {
    const four = [callTool("list_docs", {}, "a"), callTool("list_docs", {}, "b"), callTool("list_docs", {}, "c"), callTool("list_docs", {}, "d"), say("There are no docs.")];
    it("runs an identical call once in a turn, and a repeat returns the earlier result with a note", async () => {
        const { requests } = await converse("what is in my docs?", four);
        expect(calls.docsQueries).toBe(1);
        const lastTool = requests.at(-1).messages.filter((m: any) => m.role === "tool").at(-1);
        expect(JSON.parse(lastTool.content).repeated_call).toBe(true);
    });
    it("after two repeats the model is told to answer and is not offered tools on the next call", async () => {
        const { requests } = await converse("what is in my docs?", four);
        const fourth = requests[3]; // the request that follows the third identical call
        expect(fourth.tool_choice).toBe("none");
        const content = fourth.messages.filter((m: any) => m.role === "tool").at(-1).content;
        expect(content).toMatch(/Answer the person now/);
    });
    it("an empty result reads as information, and draws one quiet line instead of a raw Count 0 card", async () => {
        const { events, requests } = await converse("what is in my docs?", [callTool("list_docs", {}, "a"), say("none")]);
        const result = events.find(([e]) => e === "tool_result")![1];
        expect(result.ui.data.kind).toBe("quiet");
        expect(result.ui.data.text).toBe("Checked your docs: none found");
        const toolMsg = JSON.parse(requests[1].messages.filter((m: any) => m.role === "tool")[0].content);
        expect(toolMsg.note).toMatch(/complete answer/);
    });
});

describe("X1 transcript 3: 'set up the campaign'", () => {
    it("does not offer the tools that create a lead sheet or a campaign before the person has answered, and does offer the question tool", async () => {
        const { requests } = await converse("set up the campaign", [say("ok")]);
        const names = toolNames(requests[0]);
        expect(names).not.toContain("create_lead_sheet");
        expect(names).not.toContain("create_campaign_draft");
        expect(names).not.toContain("propose_plan");
        expect(names).toContain("ask_choice");
        expect(names).toContain("discover_setup");
    });
    it("a model that tries to create a lead sheet anyway is refused and told to ask", async () => {
        const { requests } = await converse("set up the campaign", [callTool("create_lead_sheet", { name: "New sheet", source_type: "custom_list", linkedin_account_id: "x" }, "x1"), say("ok")]);
        const tool = JSON.parse(requests[1].messages.filter((m: any) => m.role === "tool")[0].content);
        expect(tool.code).toBe("ask_first");
    });
});
