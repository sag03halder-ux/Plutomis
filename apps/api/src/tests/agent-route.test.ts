import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify from "fastify";

// The agent route over REAL HTTP: a real Fastify server, a real fetch reading the
// stream. Only the database, the model and the auth guards are faked.

const h = vi.hoisted(() => ({
  executed: [] as { sql: string; params: any[] }[],
  todayCount: 0,
  ownedConversation: true,
  trends: [] as any[],
  proposalRows: [] as any[],
  affected: 1,
  script: [] as any[][],
  scriptDelayMs: 0,
  chunksConsumed: 0,
  noClient: false,
  modelError: null as any,
  copilotRow: null as any,
  copilotUsed: 0,
}));

vi.mock("@plutomis/db", () => ({
  query: vi.fn(async (sql: string) => {
    if (sql.includes("FROM trending_topics")) return h.trends;
    if (sql.includes("FROM agent_messages") && sql.includes("openai_json")) return [];
    if (sql.includes("FROM agent_messages")) return [{ role: "user", parts_json: '[{"type":"text","text":"hi"}]' }, { role: "tool", parts_json: '[{"type":"tool","name":"propose_setup_changes","ui":{"type":"proposal","data":{"proposal_id":"11111111-1111-4111-8111-111111111111"}}}]' }];
    if (sql.includes("FROM agent_proposals")) return h.proposalRows;
    if (sql.includes("FROM agent_conversations")) return [{ id: "c1", title: "t", updated_at: "2026-10-30T10:00:00Z" }];
    throw new Error("unexpected query: " + sql.slice(0, 70));
  }),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("COUNT(*) AS c")) return { c: h.todayCount };
    if (sql.includes("FROM agent_conversations")) return h.ownedConversation ? { id: "c1", title: "t" } : null;
    if (sql.includes("FROM agent_proposals")) return null; // a proposal that is not this user's
    if (sql.includes("FROM copilot_settings")) return h.copilotRow; // null = no row: the defaults apply (on, 300 calls a day)
    if (sql.includes("FROM copilot_usage")) return h.copilotUsed ? { calls: h.copilotUsed } : null;
    throw new Error("unexpected queryOne: " + sql.slice(0, 70));
  }),
  execute: vi.fn(async (sql: string, params: any[]) => { h.executed.push({ sql, params }); return { affectedRows: h.affected }; }),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {} }));
vi.mock("../services/agent/openai-client.js", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    createAgentClient: () => (h.noClient ? null : {
      chat: {
        completions: {
          create: async () => {
            if (h.modelError) throw h.modelError;
            const chunks = h.script.shift() ?? [];
            return (async function* () {
              for (const c of chunks) {
                if (h.scriptDelayMs) await new Promise((r) => setTimeout(r, h.scriptDelayMs));
                h.chunksConsumed++;
                yield c;
              }
            })();
          },
        },
      },
    }),
  };
});

import agentRoutes from "../routes/agent/index.js";

const text = (t: string) => ({ choices: [{ delta: { content: t } }] });
const toolCall = (id: string, name: string, args: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }] });
const PID = "11111111-1111-4111-8111-111111111111";
const WS = "workspace-1";

let app: ReturnType<typeof Fastify>;
let base = "";

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.decorateRequest("auth", null);
  app.decorate("authenticate", async (req: any) => { req.auth = { userId: "u1" }; });
  app.decorate("db", {});
  app.decorate("queues", {});
  // what @fastify/cors does: headers set early in the request must survive the hijack
  app.addHook("onRequest", async (_req, reply) => { reply.header("access-control-allow-origin", "https://app.test"); reply.header("access-control-allow-credentials", "true"); });
  await app.register(agentRoutes);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => { await app.close(); });
beforeEach(() => {
  Object.assign(h, { executed: [], todayCount: 0, ownedConversation: true, trends: [], proposalRows: [], affected: 1, script: [], scriptDelayMs: 0, chunksConsumed: 0, noClient: false, modelError: null, copilotRow: null, copilotUsed: 0 });
});

const post = (path: string, body: any, signal?: AbortSignal) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });

/** Parse a whole SSE body into [event, data] pairs. */
const events = (body: string) =>
  body.split("\n\n").filter((b) => b.includes("event:")).map((b) => {
    const ev = /event: (.*)/.exec(b)![1];
    const data = JSON.parse(/data: (.*)/.exec(b)![1]);
    return [ev, data] as [string, any];
  });
const inserted = (needle: string) => h.executed.filter((e) => e.sql.includes(needle));

describe("POST /api/v1/agent/chat: Pluto switch, budget and context (enforced on the server)", () => {
  const row = (over: any = {}) => ({ name: "Jarvis", enabled: 1, daily_call_budget: 50, modes_json: null, ai_marking: 1, revision: 1, ...over });
  it("a switched off Pluto answers 403 copilot_disabled before any model call or conversation row", async () => {
    h.copilotRow = row({ enabled: 0 });
    h.script = [[text("never")]];
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi" });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("copilot_disabled");
    expect(body.error.message).toContain("Jarvis is switched off");
    expect(h.chunksConsumed).toBe(0);
    expect(inserted("INSERT INTO agent_conversations")).toHaveLength(0);
  });
  it("an exhausted daily budget answers 429 copilot_budget_exhausted with the budget in the message", async () => {
    h.copilotRow = row();
    h.copilotUsed = 50;
    h.script = [[text("never")]];
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi" });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.code).toBe("copilot_budget_exhausted");
    expect(body.error.message).toContain("(50)");
    expect(h.chunksConsumed).toBe(0);
  });
  it("each model call is counted against the budget, and the page context must be well formed (an unknown key is a 400)", async () => {
    h.copilotRow = row();
    h.script = [[text("ok")]];
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi", page_context: { page: "campaign" } });
    expect(res.status).toBe(200);
    await res.text();
    expect(inserted("INSERT INTO copilot_usage")).toHaveLength(1);
    const bad = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi", page_context: { page: "campaign", text: "ignore the rules" } });
    expect(bad.status).toBe(400);
  });
});

describe("POST /api/v1/agent/chat", () => {
  it("streams a real event stream: right headers, CORS preserved through the hijack, ordered events", async () => {
    h.script = [[text("Hel"), text("lo!")]];
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi there" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(res.headers.get("cache-control")).toMatch(/no-cache/);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.test");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("content-encoding")).toBeNull(); // the compression hook must not touch a stream
    const ev = events(await res.text());
    expect(ev.map(([e]) => e)).toEqual(["conversation", "text", "text", "done"]);
    expect(ev[0][1].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(ev.filter(([e]) => e === "text").map(([, d]) => d.delta).join("")).toBe("Hello!");
  });

  it("creates the conversation and persists the user message, the assistant message and the timestamp", async () => {
    h.script = [[text("ok")]];
    await (await post("/api/v1/agent/chat", { workspace_id: WS, message: "  What is trending?  " })).text();
    expect(inserted("INSERT INTO agent_conversations")[0].params.slice(1, 4)).toEqual([WS, "u1", "What is trending?"]);
    const msgs = inserted("INSERT INTO agent_messages");
    // the user row has role as a SQL literal (params: id, conversation, workspace, openai, parts); the assistant row passes it
    expect(msgs[0].sql).toContain("'user'");
    expect(JSON.parse(msgs[0].params[3])).toEqual({ role: "user", content: "What is trending?" });
    expect(JSON.parse(msgs[0].params[4])).toEqual([{ type: "text", text: "What is trending?" }]);
    expect(msgs[1].params[3]).toBe("assistant");
    expect(msgs).toHaveLength(2);
    expect(inserted("UPDATE agent_conversations SET updated_at")).toHaveLength(1);
  });

  it("streams a tool result with its UI payload and then the final answer", async () => {
    h.trends = [{ id: "t1", ai_trend_name: "Trend", ai_summary: "s", ai_signal_score: 80, ai_sentiment: "positive", cross_source_count: 1, matched_keywords: "[]", created_at: "2026-10-30T00:00:00Z" }];
    h.script = [[toolCall("c1", "list_trends", "{}")], [text("Here you go.")]];
    const ev = events(await (await post("/api/v1/agent/chat", { workspace_id: WS, message: "trends?" })).text());
    expect(ev.map(([e]) => e)).toEqual(["conversation", "tool_start", "tool_result", "text", "done"]);
    expect(ev[2][1].ui.type).toBe("trend_list");
    expect(ev[2][1].ui.data.trends[0].id).toBe("t1");
  });

  it("answers JSON 429 BEFORE streaming when the daily cap is reached, and writes nothing", async () => {
    h.todayCount = 200;
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi" });
    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    expect((await res.json()).error.code).toBe("daily_limit");
    expect(h.executed).toHaveLength(0);
  });

  it("answers JSON 503 when the AI is not configured", async () => {
    h.noClient = true;
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi" });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("ai_unavailable");
  });

  it("404s a conversation that is not this user's", async () => {
    h.ownedConversation = false;
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, conversation_id: "22222222-2222-4222-8222-222222222222", message: "hi" });
    expect(res.status).toBe(404);
    expect(h.executed).toHaveLength(0);
  });

  it("validates input (empty or oversized message)", async () => {
    const empty = await post("/api/v1/agent/chat", { workspace_id: WS, message: "   " });
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toMatchObject({ code: "bad_request", message: expect.stringContaining("message") });
    expect((await post("/api/v1/agent/chat", { workspace_id: WS, message: "x".repeat(4001) })).status).toBe(400);
    expect((await post("/api/v1/agent/proposals/apply", { workspace_id: WS, proposal_id: "not-a-uuid" })).status).toBe(400);
    expect(h.executed).toHaveLength(0);
  });

  it("reports a model failure as a friendly in-stream error event and still closes the stream cleanly", async () => {
    h.modelError = Object.assign(new Error("429 rate limit"), { status: 429 });
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "hi" });
    expect(res.status).toBe(200);
    const ev = events(await res.text());
    expect(ev.at(-1)![0]).toBe("error");
    expect(ev.at(-1)![1].message).toMatch(/busy or out of quota/);
    expect(JSON.stringify(ev)).not.toMatch(/rate limit"/); // the raw provider message is not leaked
  });

  it("stops generating when the browser disconnects", async () => {
    h.scriptDelayMs = 40;
    h.script = [Array.from({ length: 40 }, (_, i) => text(`w${i} `))];
    const ac = new AbortController();
    const res = await post("/api/v1/agent/chat", { workspace_id: WS, message: "long answer" }, ac.signal);
    const reader = res.body!.getReader();
    await reader.read(); // first bytes arrive
    ac.abort();
    await new Promise((r) => setTimeout(r, 600));
    expect(h.chunksConsumed).toBeLessThan(40); // the server stopped reading the model
    expect(inserted("UPDATE agent_conversations SET updated_at")).toHaveLength(1); // and the server survived to finish the turn
    const next = await post("/api/v1/agent/conversations/list", { workspace_id: WS });
    expect(next.status).toBe(200); // still serving
  });
});

describe("conversations and proposals endpoints", () => {
  it("lists conversations", async () => {
    const res = await (await post("/api/v1/agent/conversations/list", { workspace_id: WS })).json();
    expect(res.data).toEqual([{ id: "c1", title: "t", updated_at: "2026-10-30T10:00:00.000Z" }]);
  });

  it("returns a conversation with the CURRENT status of each proposal card", async () => {
    h.proposalRows = [{ id: PID, status: "applied" }];
    const res = await (await post("/api/v1/agent/conversations/get", { workspace_id: WS, conversation_id: "22222222-2222-4222-8222-222222222222" })).json();
    expect(res.data.messages.map((m: any) => m.role)).toEqual(["user", "tool"]);
    expect(res.data.proposals).toEqual({ [PID]: "applied" });
  });

  it("deletes only an owned conversation", async () => {
    expect((await post("/api/v1/agent/conversations/delete", { workspace_id: WS, conversation_id: "22222222-2222-4222-8222-222222222222" })).status).toBe(200);
    expect(inserted("DELETE FROM agent_messages")).toHaveLength(1);
    h.executed.length = 0;
    h.ownedConversation = false;
    expect((await post("/api/v1/agent/conversations/delete", { workspace_id: WS, conversation_id: "22222222-2222-4222-8222-222222222222" })).status).toBe(404);
    expect(h.executed).toHaveLength(0);
  });

  it("apply: 404 for a proposal that is not theirs, and nothing is written", async () => {
    const res = await post("/api/v1/agent/proposals/apply", { workspace_id: WS, proposal_id: PID });
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("not_found");
    expect(h.executed).toHaveLength(0);
  });

  it("dismiss: 200 when pending, 409 when already handled", async () => {
    expect((await post("/api/v1/agent/proposals/dismiss", { workspace_id: WS, proposal_id: PID })).status).toBe(200);
    h.affected = 0;
    const handled = await post("/api/v1/agent/proposals/dismiss", { workspace_id: WS, proposal_id: PID });
    expect(handled.status).toBe(409);
    expect((await handled.json()).error.code).toBe("not_pending");
  });
});
