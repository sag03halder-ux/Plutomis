/**
 * The setup flow (XUPY_SETUP_FLOW) together with the AI credits hook (`beforeModelCall`) and the token diet, which arrived in master after the flow was written.
 * The risks this guards: the credits hook and the flow's ask-before-create gate each needed a variable called `gate` (one shadowing the other would silently
 * switch the gate off), and the diet's tool narrowing must not remove the flow's tools from a campaign request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({
    query: vi.fn(async () => []), queryOne: vi.fn(async () => null), execute: vi.fn(async () => ({ affectedRows: 1 })), withTransaction: vi.fn(),
}));
vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => "member") }));

import { runAgentTurn } from "../services/agent/agent.service.js";
import { GATED_CREATE_TOOLS, GATE_REFUSAL } from "../services/agent/setup-flow.js";
import { DIET_OFF } from "../services/agent/token-diet.js";

const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
const toolCall = (name: string, args: unknown) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${name}`, function: { name, arguments: JSON.stringify(args) } }] } }] }];
const say = (t: string) => [{ choices: [{ delta: { content: t } }] }];

const SAFE_DIET = { ...DIET_OFF, workFocus: true, history: true, leanPrompt: true, toolDefs: true };
const names = (tools: any[]) => tools.map((t) => t.function.name as string);

async function run(opts: { message: string; scripts: any[][]; beforeModelCall?: () => Promise<boolean | string>; diet?: typeof DIET_OFF }) {
    const requests: any[] = [];
    const ran: string[] = [];
    let i = 0;
    const client: any = { chat: { completions: { create: async (p: any) => { requests.push(structuredClone(p)); return streamOf(opts.scripts[Math.min(i++, opts.scripts.length - 1)]!); } } } };
    const emitted: [string, any][] = [];
    const out = await runAgentTurn({
        client, model: "gpt-5.4-mini", history: [], userMessage: opts.message, diet: opts.diet ?? DIET_OFF, beforeModelCall: opts.beforeModelCall,
        ctx: { db: { query: async () => [], queryOne: async () => null, execute: async () => ({}) }, pool: {}, workspaceId: "ws1", userId: "u1", role: "owner", log: { error() {} } },
        emit: (e: string, d: any) => emitted.push([e, d]), persist: async () => {},
        executor: async (name: string) => { ran.push(name); return { result: { ok: true }, ui: null }; },
    } as any);
    return { out, requests, ran, emitted };
}

beforeEach(() => { process.env.XUPY_SETUP_FLOW = "1"; });
afterEach(() => { delete process.env.XUPY_SETUP_FLOW; });

describe("setup flow on, with the credits hook and the diet", () => {
    it("a vague setup request still hides the creation tools when a credits hook is installed", async () => {
        const hook = vi.fn(async () => true);
        const { requests } = await run({ message: "set up the campaign", scripts: [say("Which campaign?")], beforeModelCall: hook });
        expect(hook).toHaveBeenCalledTimes(1);
        const offered = names(requests[0].tools);
        for (const t of GATED_CREATE_TOOLS) expect(offered).not.toContain(t);
        expect(offered).toContain("discover_setup");
        expect(offered).toContain("ask_choice");
    });

    it("a creation call the model makes anyway is refused (not run) while the credits hook says go on", async () => {
        const { ran, requests } = await run({
            message: "set up the campaign", beforeModelCall: async () => true,
            scripts: [toolCall("create_lead_sheet", { name: "New sheet" }), say("ok")],
        });
        expect(ran).not.toContain("create_lead_sheet");
        const toolMessage = requests[1].messages.find((m: any) => m.role === "tool");
        expect(JSON.parse(toolMessage.content)).toEqual(JSON.parse(JSON.stringify(GATE_REFUSAL)));
    });

    it("credits used up: the turn stops with the message, no model call, no tool run", async () => {
        const { out, requests, ran, emitted } = await run({ message: "set up the campaign", beforeModelCall: async () => "Your workspace has used all of its AI credits.", scripts: [say("never sent")] });
        expect(requests).toHaveLength(0);
        expect(ran).toHaveLength(0);
        expect(out).toMatchObject({ budgetExhausted: true });
        expect(emitted.find(([e]) => e === "budget")?.[1]).toMatchObject({ exhausted: true, credits: true });
    });

    it("with the whole diet on, a campaign request still offers the setup flow tools and the credits hook runs once per model call", async () => {
        const hook = vi.fn(async () => true);
        const { requests } = await run({ message: "set up the campaign", diet: SAFE_DIET, beforeModelCall: hook, scripts: [toolCall("discover_setup", {}), say("Which campaign?")] });
        expect(hook).toHaveBeenCalledTimes(2);
        expect(names(requests[0].tools)).toEqual(expect.arrayContaining(["discover_setup", "ask_choice", "list_follow_up_sops"]));
        expect(requests[0].messages[0].content.length).toBeGreaterThan(100);
    });

    it("flag off: none of the flow tools is offered, with or without the diet", async () => {
        delete process.env.XUPY_SETUP_FLOW;
        for (const diet of [DIET_OFF, SAFE_DIET]) {
            const { requests } = await run({ message: "set up the campaign", diet, scripts: [say("hi")] });
            expect(names(requests[0].tools)).not.toContain("discover_setup");
            expect(names(requests[0].tools)).not.toContain("ask_choice");
        }
    });
});
