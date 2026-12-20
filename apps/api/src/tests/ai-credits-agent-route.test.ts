import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify from "fastify";

// Pluto's chat route with AI credits: each step of a turn is one charge (chat rate for a question, build rate for a setup, continuing after the first),
// a step with no credits left stops the turn with the clear message and the `credits` flag, and a failed model call gives the last charge back.
// Same harness as agent-route.test.ts (a real Fastify server and a real stream); the database, the model and the credits meter are faked.

const h = vi.hoisted(() => ({
  script: [] as any[][],
  modelError: null as any,
  reserve: vi.fn(),
  refunds: [] as string[],
  executed: [] as { sql: string; params: any[] }[],
  chunksConsumed: 0,
}));

vi.mock("@plutomis/db", () => ({
  query: vi.fn(async () => []),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("COUNT(*) AS c")) return { c: 0 };
    if (sql.includes("FROM copilot_settings")) return null;
    if (sql.includes("FROM copilot_usage")) return null;
    throw new Error("unexpected queryOne: " + sql.slice(0, 70));
  }),
  execute: vi.fn(async (sql: string, params: any[]) => { h.executed.push({ sql, params }); return { affectedRows: 1 }; }),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {} }));
vi.mock("../services/ai-credits/meter.js", async (orig) => ({ ...(await orig<any>()), reserveCredits: h.reserve, recordUsage: async () => {} }));
vi.mock("../services/agent/openai-client.js", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    createAgentClient: () => ({
      chat: {
        completions: {
          create: async () => {
            if (h.modelError) throw h.modelError;
            const chunks = h.script.shift() ?? [];
            return (async function* () { for (const c of chunks) { h.chunksConsumed++; yield c; } })();
          },
        },
      },
    }),
  };
});

import agentRoutes from "../routes/agent/index.js";
import { EXHAUSTED_MESSAGE } from "../services/ai-credits/meter.js";

const text = (t: string) => ({ choices: [{ delta: { content: t } }] });
const toolCall = (id: string, name: string, args: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }] });
const WS = "workspace-1";
let app: ReturnType<typeof Fastify>;
let base = "";

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.decorateRequest("auth", null);
  app.decorate("authenticate", async (req: any) => { req.auth = { userId: "u1" }; });
  app.decorate("db", {});
  app.decorate("queues", {});
  await app.register(agentRoutes);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => { await app.close(); });

const ok = (over: any = {}) => ({ mode: "enforce", blocked: false, credits: 7, wouldBlock: false, remaining: 100, idemKey: "k", scope: null, refund: async (r?: string) => { h.refunds.push(String(r)); }, ...over });
beforeEach(() => {
  Object.assign(h, { script: [], modelError: null, refunds: [], executed: [], chunksConsumed: 0 });
  h.reserve.mockReset();
  h.reserve.mockImplementation(async () => ok());
});
const post = (body: any) => fetch(base + "/api/v1/agent/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const events = (body: string) => body.split("\n\n").filter((b) => b.includes("event:")).map((b) => [/event: (.*)/.exec(b)![1], JSON.parse(/data: (.*)/.exec(b)![1])] as [string, any]);

describe("Pluto chat with AI credits", () => {
  it("a question is charged at the chat rate, once per model step, and the steps share one group", async () => {
    h.script = [[toolCall("t1", "get_workspace_overview", "{}")], [text("All good.")]];
    const ev = events(await (await post({ workspace_id: WS, message: "How is my day going?" })).text());
    expect(ev.at(-1)![0]).toBe("done");
    expect(h.reserve).toHaveBeenCalledTimes(2);
    const [a, b] = h.reserve.mock.calls.map((c) => c[0]);
    expect(a.action).toBe("xupy.chat_step");
    expect(b.action).toBe("xupy.chat_step");
    expect(a.continuing).toBe(false);
    expect(b.continuing).toBe(true);
    expect(a.group).toBe(b.group);
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
    expect(a.workspaceId).toBe(WS);
    expect(a.userId).toBe("u1");
    expect(a.entity.type).toBe("conversation");
  });

  it("a setup request is charged at the build rate", async () => {
    h.script = [[text("Let me set that up.")]];
    await (await post({ workspace_id: WS, message: "Set up a campaign for my outreach" })).text();
    expect(h.reserve.mock.calls[0][0].action).toBe("xupy.build_step");
  });

  it("no credits left: the turn stops with the clear message, no model call is made, and the stream says it was the credits", async () => {
    h.reserve.mockImplementation(async () => ok({ blocked: true }));
    h.script = [[text("never")]];
    const ev = events(await (await post({ workspace_id: WS, message: "hello" })).text());
    expect(h.chunksConsumed).toBe(0);
    const said = ev.filter(([e]) => e === "text").map(([, d]) => d.delta).join("");
    expect(said).toBe(EXHAUSTED_MESSAGE);
    expect(said).toMatch(/Settings > Usage and credits/);
    expect(ev.find(([e]) => e === "budget")![1]).toEqual({ exhausted: true, credits: true });
    expect(JSON.stringify(ev)).not.toMatch(/model call budget/);
    // the message is stored like any answer, so the conversation reads the same after a reload
    expect(h.executed.filter((x) => x.sql.includes("INSERT INTO agent_messages") && x.params.some((p) => typeof p === "string" && p.includes("used all of its AI credits"))).length).toBe(1);
  });

  it("credits run out in the middle of a turn: the steps before it stay, the turn stops with the message", async () => {
    h.reserve.mockImplementationOnce(async () => ok()).mockImplementationOnce(async () => ok({ blocked: true }));
    h.script = [[toolCall("t1", "get_workspace_overview", "{}")], [text("second step")]];
    const ev = events(await (await post({ workspace_id: WS, message: "How is my day going?" })).text());
    expect(ev.some(([e]) => e === "tool_result")).toBe(true);
    expect(ev.find(([e]) => e === "budget")![1].credits).toBe(true);
    expect(ev.filter(([e]) => e === "text").map(([, d]) => d.delta).join("")).not.toContain("second step");
  });

  it("a later step that cannot be charged (no overdraft: 36 credits with 20 left) stops the turn cleanly: the card already shown stays, the clear message and its link flag are sent, nothing is refunded or half-written", async () => {
    h.reserve.mockImplementationOnce(async () => ok()).mockImplementationOnce(async () => ok({ blocked: true, credits: 36, remaining: 20 }));
    h.script = [[toolCall("t1", "get_workspace_overview", "{}")], [text("never")]];
    const ev = events(await (await post({ workspace_id: WS, message: "Set up a campaign for my outreach" })).text());
    expect(h.reserve.mock.calls.map((c) => [c[0].action, c[0].continuing])).toEqual([["xupy.build_step", false], ["xupy.build_step", true]]);
    const names = ev.map(([e]) => e);
    expect(names.indexOf("tool_result")).toBeGreaterThan(-1);
    expect(names.indexOf("tool_result")).toBeLessThan(names.indexOf("budget"));
    expect(ev.find(([e]) => e === "budget")![1]).toEqual({ exhausted: true, credits: true });
    expect(ev.filter(([e]) => e === "text").map(([, d]) => d.delta).join("")).toBe(EXHAUSTED_MESSAGE);
    expect(names).not.toContain("error");
    expect(h.refunds).toEqual([]);
    expect(h.chunksConsumed).toBe(1); // only the first step's model call was made
    // the first step's tool message and the out-of-credits note are stored, so the conversation reads the same after a reload
    expect(h.executed.filter((x) => x.sql.includes("INSERT INTO agent_messages")).length).toBeGreaterThanOrEqual(3);
  });

  it("a model failure gives the last charge back", async () => {
    h.modelError = Object.assign(new Error("boom"), { status: 500 });
    const ev = events(await (await post({ workspace_id: WS, message: "hi" })).text());
    expect(ev.at(-1)![0]).toBe("error");
    expect(h.refunds).toEqual(["The answer was not produced"]);
  });

  it("with credits off (the meter skips) the chat is exactly as before", async () => {
    h.reserve.mockImplementation(async () => ({ mode: "skipped", blocked: false, credits: 0, wouldBlock: false, remaining: null, idemKey: "k", scope: null, refund: async () => {} }));
    h.script = [[text("Hel"), text("lo!")]];
    const ev = events(await (await post({ workspace_id: WS, message: "hi there" })).text());
    expect(ev.map(([e]) => e)).toEqual(["conversation", "text", "text", "done"]);
  });
});
