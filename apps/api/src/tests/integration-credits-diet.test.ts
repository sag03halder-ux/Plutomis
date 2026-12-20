/**
 * Integration of PR #177 (Pluto token diet / Efficient mode) with PR #178 (AI credits), through the real chat route (a real Fastify server and a real stream;
 * the database, the model client and the credit reservation are faked, no provider is called):
 *  1. with the diet on, every step of a turn is charged at the rate of the model that was actually chosen (build step = build model, chat step = everyday model),
 *     including build routing, where a question about setup goes to the everyday model and so is charged the chat rate;
 *  2. a charge that does not fit (hard cap, no overdraft) stops the turn cleanly, with the diet on as well;
 *  3. with the diet off and the credits off, the request that reaches the model is byte-identical to master's: the same golden hashes as
 *     xupy-token-diet-identical.test.ts (read from that file, so there is one source of truth; the one hash that fix/xupy-focus-and-alert changed on purpose is in it).
 * Run with TZ=UTC.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const h = vi.hoisted(() => ({
  script: [] as any[][],
  scriptAfterFirst: null as any[] | null,
  requests: [] as any[],
  reserve: vi.fn(),
  history: [] as any[],
  userSeq: 0,
}));

vi.mock("@plutomis/db", () => ({
  query: vi.fn(async (sql: string) => (sql.includes("FROM agent_messages") ? h.history.map((m) => ({ openai_json: JSON.stringify(m) })).reverse() : [])),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("COUNT(*) AS c")) return { c: 0 };
    if (sql.includes("FROM agent_conversations")) return { id: "c" };
    if (sql.includes("FROM copilot_settings")) return null;
    if (sql.includes("FROM copilot_usage")) return null;
    throw new Error("unexpected queryOne: " + sql.slice(0, 70));
  }),
  execute: vi.fn(async () => ({ affectedRows: 1 })),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (req: any) => { req.workspace = { role: "owner" }; } }));
vi.mock("../services/ai-credits/meter.js", async (orig) => ({ ...(await orig<any>()), reserveCredits: h.reserve, recordUsage: async () => {} }));
vi.mock("../services/agent/openai-client.js", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    createAgentClient: () => ({
      chat: {
        completions: {
          create: async (params: any) => {
            h.requests.push(structuredClone(params));
            const chunks = h.requests.length === 1 || !h.scriptAfterFirst ? (h.script.shift() ?? []) : h.scriptAfterFirst;
            return (async function* () { for (const c of chunks) yield c; })();
          },
        },
      },
    }),
  };
});

import agentRoutes from "../routes/agent/index.js";
import { AGENT_BUILD_MAX_TOKENS, AGENT_BUILD_MODEL, AGENT_MODEL } from "../services/agent/openai-client.js";
import { EXHAUSTED_MESSAGE } from "../services/ai-credits/meter.js";

const text = (t: string) => ({ choices: [{ delta: { content: t } }] });
const toolCall = (id: string, name: string, args: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }] });
const WS = "workspace-1";
const CONVERSATION = "7b6f6a0e-4c1d-4c6e-9b0a-1d7a2f3b4c5d";
let app: ReturnType<typeof Fastify>;
let base = "";

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-05T10:00:00Z"));
  app = Fastify({ logger: false });
  app.decorateRequest("auth", null);
  app.decorateRequest("workspace", null);
  // a different person for every request, so the per-person rate limit of the route never interferes
  app.decorate("authenticate", async (req: any) => { req.auth = { userId: `u-${++h.userSeq}` }; });
  app.decorate("db", {});
  app.decorate("queues", {});
  await app.register(agentRoutes);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => { vi.useRealTimers(); await app.close(); });

const ok = (credits: number, over: any = {}) => ({ mode: "enforce", blocked: false, credits, wouldBlock: false, remaining: 100, idemKey: "k", scope: null, refund: async () => {}, ...over });
const skipped = () => ({ mode: "skipped", blocked: false, credits: 0, wouldBlock: false, remaining: null, idemKey: "k", scope: null, refund: async () => {} });
// the rate card of migration 106: what a step costs at each rate
const RATE: Record<string, number> = { "xupy.chat_step": 7, "xupy.build_step": 36 };

const savedEnv = { diet: process.env.AGENT_TOKEN_DIET, effort: process.env.AGENT_REASONING_EFFORT };
beforeEach(() => {
  Object.assign(h, { script: [], scriptAfterFirst: null, requests: [], history: [] });
  h.reserve.mockReset();
  delete process.env.AGENT_TOKEN_DIET;
  delete process.env.AGENT_REASONING_EFFORT;
});
afterEach(() => {
  if (savedEnv.diet === undefined) delete process.env.AGENT_TOKEN_DIET; else process.env.AGENT_TOKEN_DIET = savedEnv.diet;
  if (savedEnv.effort === undefined) delete process.env.AGENT_REASONING_EFFORT; else process.env.AGENT_REASONING_EFFORT = savedEnv.effort;
});

const post = (body: any) => fetch(base + "/api/v1/agent/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace_id: WS, ...body }) });
const events = (body: string) => body.split("\n\n").filter((b) => b.includes("event:")).map((b) => [/event: (.*)/.exec(b)![1], JSON.parse(/data: (.*)/.exec(b)![1])] as [string, any]);

describe("diet on + credits enforcing: the charge follows the model that was actually chosen", () => {
  // which model each message goes to with the diet on (build routing: a plain question about what exists goes to the everyday model) and with it off
  // (master: every build-focus turn goes to the build model). The charge must follow in both cases.
  const B = AGENT_BUILD_MODEL, E = AGENT_MODEL;
  const MESSAGES: { message: string; all: string; unset: string }[] = [
    { message: "Create a campaign for CTOs at fintechs", all: B, unset: B },
    { message: "Set up a follow-up sequence for my outreach", all: B, unset: B },
    { message: "How do I set up a campaign?", all: B, unset: B },
    { message: "What is the status of my campaign?", all: E, unset: B },
    { message: "Why is my campaign not getting replies?", all: E, unset: B },
    { message: "show my tasks", all: E, unset: E },
    { message: "hello", all: E, unset: E },
  ];

  for (const diet of ["all", undefined] as const) {
    for (const m of MESSAGES) {
      const model = diet ? m.all : m.unset;
      const action = model === B ? "xupy.build_step" : "xupy.chat_step";
      it(`AGENT_TOKEN_DIET=${diet ?? "unset"}: "${m.message}" is sent to ${model === B ? "the build model" : "the everyday model"} and charged as ${action}`, async () => {
        if (diet) process.env.AGENT_TOKEN_DIET = diet;
        h.reserve.mockImplementation(async (spec: any) => ok(RATE[spec.action] ?? 0));
        h.script = [[toolCall("t1", "no_such_tool", "{}")], [text("done")]];
        h.scriptAfterFirst = [text("done")];
        const ev = events(await (await post({ message: m.message })).text());
        expect(ev.at(-1)![0]).toBe("done");
        expect(h.requests.length).toBeGreaterThanOrEqual(2);
        // every step of the turn went to the same model and was charged at that model's rate
        for (const r of h.requests) expect(r.model).toBe(model);
        expect(h.reserve).toHaveBeenCalledTimes(h.requests.length);
        for (const [i, c] of h.reserve.mock.calls.entries()) {
          expect(c[0].action).toBe(action);
          expect(c[0].continuing).toBe(i > 0);
        }
        expect(new Set(h.reserve.mock.calls.map((c) => c[0].group)).size).toBe(1);
        expect(new Set(h.reserve.mock.calls.map((c) => c[0].idempotencyKey)).size).toBe(h.requests.length);
        if (model === B) expect(h.requests[0].max_completion_tokens).toBe(AGENT_BUILD_MAX_TOKENS);
      });
    }
  }

  it("the sum of the charges of a two-step build turn is two build steps, and a two-step question is two chat steps", async () => {
    process.env.AGENT_TOKEN_DIET = "all";
    const total = async (message: string) => {
      h.reserve.mockReset();
      h.requests = [];
      h.reserve.mockImplementation(async (spec: any) => ok(RATE[spec.action] ?? 0));
      h.script = [[toolCall("t1", "no_such_tool", "{}")], [text("done")]];
      h.scriptAfterFirst = [text("done")];
      await (await post({ message })).text();
      return h.reserve.mock.calls.length === 0 ? 0 : (await Promise.all(h.reserve.mock.results.map((r) => r.value))).reduce((s: number, r: any) => s + r.credits, 0);
    };
    expect(await total("Create a campaign for CTOs at fintechs")).toBe(2 * RATE["xupy.build_step"]);
    expect(await total("What is the status of my campaign?")).toBe(2 * RATE["xupy.chat_step"]);
  });
});

describe("diet on + credits enforcing: a charge that does not fit stops the turn cleanly", () => {
  for (const diet of ["all", undefined] as const) {
    it(`AGENT_TOKEN_DIET=${diet ?? "unset"}: balance 4, a chat step costs 7: refused, the model is never called, the clear message is shown`, async () => {
      if (diet) process.env.AGENT_TOKEN_DIET = diet;
      h.reserve.mockImplementation(async (spec: any) => ok(RATE[spec.action] ?? 0, { blocked: true, remaining: 4 }));
      h.script = [[text("never")]];
      const ev = events(await (await post({ message: "show my tasks" })).text());
      expect(h.requests).toHaveLength(0);
      expect(ev.filter(([e]) => e === "text").map(([, d]) => d.delta).join("")).toBe(EXHAUSTED_MESSAGE);
      expect(ev.find(([e]) => e === "budget")![1]).toEqual({ exhausted: true, credits: true });
      expect(ev.map(([e]) => e)).not.toContain("error");
    });
    it(`AGENT_TOKEN_DIET=${diet ?? "unset"}: a build turn whose second step does not fit (no overdraft) keeps the first step and stops with the message, nothing refunded`, async () => {
      if (diet) process.env.AGENT_TOKEN_DIET = diet;
      const refunds: string[] = [];
      h.reserve
        .mockImplementationOnce(async () => ok(36, { refund: async (r?: string) => { refunds.push(String(r)); } }))
        .mockImplementationOnce(async () => ok(36, { blocked: true, remaining: 20 }));
      h.script = [[toolCall("t1", "no_such_tool", "{}")], [text("never")]];
      const ev = events(await (await post({ message: "Create a campaign for CTOs at fintechs" })).text());
      expect(h.reserve.mock.calls.map((c) => [c[0].action, c[0].continuing])).toEqual([["xupy.build_step", false], ["xupy.build_step", true]]);
      expect(h.requests).toHaveLength(1);
      expect(ev.find(([e]) => e === "budget")![1]).toEqual({ exhausted: true, credits: true });
      expect(ev.filter(([e]) => e === "text").map(([, d]) => d.delta).join("")).toBe(EXHAUSTED_MESSAGE);
      expect(refunds).toEqual([]);
    });
  }
});

// ---- both off: the request is master's --------------------------------------------------------------------------------------------------

const identicalSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "xupy-token-diet-identical.test.ts"), "utf8");
const GOLDEN: Record<string, string> = Object.fromEntries([...identicalSrc.slice(identicalSrc.indexOf("/*GOLDEN-START*/"), identicalSrc.indexOf("/*GOLDEN-END*/")).matchAll(/^\s*"([^"]+)": "([0-9a-f]{64,65})",?$/gm)].map((m) => [m[1], m[2]]));

const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `tsk_${String(i + 1).padStart(3, "0")}a9f`, title: `Task number ${i + 1} about the pilot`, status: "open", description: "A description that is long enough to make the list result big. ".repeat(3) }));
const bigTurn = (user: string, name: string, result: unknown, answer: string) => [
  { role: "user", content: user },
  { role: "assistant", content: null, tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: "{}" } }] },
  { role: "tool", tool_call_id: `call_${name}`, content: JSON.stringify(result) },
  { role: "assistant", content: answer },
];
const taskTurn = bigTurn("show my tasks", "list_tasks", { ok: true, tasks }, "Here are your 12 open tasks.");
const funnelTurn = bigTurn("how is the funnel doing", "get_funnel", { ok: true, stages: [{ name: "Invited", count: 420 }], note: "x".repeat(4000) }, "About 31% accept.");
const SCENARIOS: { name: string; message: string; history: any[] }[] = [
  { name: "hello", message: "hello", history: [] },
  { name: "build", message: "Create a campaign for CTOs at fintechs", history: [] },
  { name: "content", message: "write me a post about hiring", history: [] },
  { name: "tasks", message: "show my tasks", history: [] },
  { name: "tenth task after a funnel question", message: "mark the tenth task as done", history: [...taskTurn, ...funnelTurn] },
  { name: "yes do it after a build message", message: "yes, do it", history: [{ role: "user", content: "set up my workspace" }, { role: "assistant", content: "Which account?" }] },
  { name: "long old results", message: "and the third one?", history: [...taskTurn, ...funnelTurn, ...taskTurn] },
];

describe("diet off and credits off: the request that reaches the model is the one master sent (golden hashes of xupy-token-diet-identical.test.ts)", () => {
  it("reads the golden hashes", () => {
    expect(Object.keys(GOLDEN).length).toBeGreaterThanOrEqual(9);
    for (const s of SCENARIOS) expect(GOLDEN[s.name], s.name).toMatch(/^[0-9a-f]{64,65}$/);
  });
  for (const sc of SCENARIOS) {
    it(sc.name, async () => {
      // credits off: the meter answers "skipped" (what reserveCredits returns when AI_CREDITS_MODE is off)
      h.reserve.mockImplementation(async () => skipped());
      h.history = sc.history;
      h.script = [[toolCall("c1", "no_such_tool", "{}")], [text("done")]];
      h.scriptAfterFirst = [text("done")];
      const ev = events(await (await post({ message: sc.message, ...(sc.history.length ? { conversation_id: CONVERSATION } : {}) })).text());
      expect(ev.at(-1)![0]).toBe("done");
      expect(h.requests).toHaveLength(2);
      // The golden harness runs runAgentTurn directly with the everyday model for every scenario except "build". The real route picks the build model for
      // "yes, do it" after a setup message (as master's route does: focus = build), so for that scenario only the two model-choice fields are put back to the
      // harness's values (the everyday model and the loop's default of 2,500 output tokens) before hashing; everything else (system prompt, history, tools, tool_choice, stream) must still be byte-identical.
      const requests = sc.name === "yes do it after a build message"
        ? h.requests.map((r) => { expect(r.model).toBe(AGENT_BUILD_MODEL); expect(r.max_completion_tokens).toBe(AGENT_BUILD_MAX_TOKENS); return { ...r, model: AGENT_MODEL, max_completion_tokens: 2500 }; })
        : h.requests;
      expect(createHash("sha256").update(JSON.stringify(requests)).digest("hex")).toBe(GOLDEN[sc.name]);
      expect(h.reserve).toHaveBeenCalledTimes(2);
    });
  }
});
