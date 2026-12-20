import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

// Efficient mode over REAL HTTP: the Pluto settings routes (GET and PUT /api/v1/copilot/settings) and the chat route, which must send the model a smaller
// request only when the workspace (or the server) switched the diet on. Only the database, the model client and the auth guards are faked.

const h = vi.hoisted(() => ({
  row: null as any,           // the copilot_settings row of the workspace (null = no row: the defaults)
  role: "owner" as string,
  executed: [] as { sql: string; params: any[] }[],
  sent: [] as any[],          // the params of every model call
  dropColumn: false,          // a database without migration 107
}));

vi.mock("@plutomis/db", () => ({
  query: vi.fn(async (sql: string) => {
    if (sql.includes("FROM agent_messages") && sql.includes("openai_json")) return [];
    throw new Error("unexpected query: " + sql.slice(0, 70));
  }),
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("COUNT(*) AS c")) return { c: 0 };
    if (sql.includes("FROM copilot_settings")) return h.row ? (h.dropColumn ? (({ efficient_mode, ...rest }) => rest)(h.row) : h.row) : null;
    if (sql.includes("FROM copilot_usage")) return null;
    throw new Error("unexpected queryOne: " + sql.slice(0, 70));
  }),
  execute: vi.fn(async (sql: string, params: any[]) => {
    h.executed.push({ sql, params });
    if (sql.includes("INSERT INTO copilot_settings")) {
      if (h.dropColumn && sql.includes("efficient_mode")) throw Object.assign(new Error("Unknown column 'efficient_mode' in 'field list'"), { code: "ER_BAD_FIELD_ERROR", errno: 1054 });
      const withEff = sql.includes("efficient_mode, ");
      const [workspace_id, name, enabled, daily_call_budget, modes_json, ai_marking, ...rest] = params;
      const efficient_mode = withEff ? rest[0] : (h.row?.efficient_mode ?? 0);
      h.row = { workspace_id, name, enabled, daily_call_budget, modes_json, ai_marking, efficient_mode, revision: (h.row?.revision ?? 0) + 1 };
    }
    return { affectedRows: 1 };
  }),
}));
vi.mock("../middleware/workspace-guard.js", () => ({
  verifyWorkspaceAccess: async (req: any) => { req.workspace = { id: "workspace-1", role: h.role }; },
}));
vi.mock("../services/agent/openai-client.js", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    createAgentClient: () => ({ chat: { completions: { create: async (params: any) => { h.sent.push(structuredClone(params)); return (async function* () { yield { choices: [{ delta: { content: "ok" } }] }; })(); } } } }),
  };
});

import agentRoutes from "../routes/agent/index.js";
import copilotRoutes from "../routes/copilot/index.js";

const WS = "workspace-1";
let app: ReturnType<typeof Fastify>;
let base = "";
const prevDiet = process.env.AGENT_TOKEN_DIET;
const prevEffort = process.env.AGENT_REASONING_EFFORT;

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.decorateRequest("auth", null);
  app.decorateRequest("workspace", null);
  app.decorate("authenticate", async (req: any) => { req.auth = { userId: "u1" }; });
  app.decorate("db", {});
  app.decorate("queues", {});
  await app.register(agentRoutes);
  await app.register(copilotRoutes);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as any).port}`;
});
afterAll(async () => { await app.close(); });
beforeEach(() => {
  h.row = null; h.role = "owner"; h.executed = []; h.sent = []; h.dropColumn = false;
  delete process.env.AGENT_TOKEN_DIET; delete process.env.AGENT_REASONING_EFFORT;
});
afterEach(() => {
  if (prevDiet === undefined) delete process.env.AGENT_TOKEN_DIET; else process.env.AGENT_TOKEN_DIET = prevDiet;
  if (prevEffort === undefined) delete process.env.AGENT_REASONING_EFFORT; else process.env.AGENT_REASONING_EFFORT = prevEffort;
});

const json = (path: string, method: string, body?: any) => fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const chat = async (message: string) => { const res = await json("/api/v1/agent/chat", "POST", { workspace_id: WS, message }); await res.text(); return res; };
const row = (over: any = {}) => ({ workspace_id: WS, name: "Pluto", enabled: 1, daily_call_budget: 300, modes_json: null, ai_marking: 1, efficient_mode: 0, revision: 1, ...over });

describe("GET and PUT /api/v1/copilot/settings: Efficient mode", () => {
  it("is off by default, with no row and with a row that has the column at 0", async () => {
    let body: any = await (await json("/api/v1/copilot/settings", "GET")).json();
    expect(body.data.settings.efficient_mode).toBe(false);
    h.row = row();
    body = await (await json("/api/v1/copilot/settings", "GET")).json();
    expect(body.data.settings.efficient_mode).toBe(false);
  });
  it("a database without migration 107 reads as off and the page still loads", async () => {
    h.row = row(); h.dropColumn = true;
    const res = await json("/api/v1/copilot/settings", "GET");
    expect(res.status).toBe(200);
    expect((await res.json() as any).data.settings.efficient_mode).toBe(false);
  });
  it("an owner turns it on and off; the value comes back from the saved row", async () => {
    h.row = row();
    let res = await json("/api/v1/copilot/settings", "PUT", { efficient_mode: true, revision: 1 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.settings.efficient_mode).toBe(true);
    expect(h.row.efficient_mode).toBe(1);
    expect(h.executed.at(-1)!.sql).toContain("efficient_mode");
    res = await json("/api/v1/copilot/settings", "PUT", { efficient_mode: false, revision: 2 });
    expect(((await res.json()) as any).data.settings.efficient_mode).toBe(false);
    expect(h.row.efficient_mode).toBe(0);
  });
  it("an admin can; a member and a viewer get 403 and nothing is written", async () => {
    h.row = row();
    h.role = "admin";
    expect((await json("/api/v1/copilot/settings", "PUT", { efficient_mode: true })).status).toBe(200);
    for (const role of ["member", "viewer"]) {
      h.role = role; h.executed = [];
      const res = await json("/api/v1/copilot/settings", "PUT", { efficient_mode: false });
      expect(res.status, role).toBe(403);
      expect(((await res.json()) as any).error.code).toBe("forbidden");
      expect(h.executed, role).toHaveLength(0);
    }
    h.role = "viewer";
    const view: any = await (await json("/api/v1/copilot/settings", "GET")).json();
    expect(view.data.can_edit).toBe(false);
    expect(view.data.settings.efficient_mode).toBe(true);
  });
  it("only a true or false is accepted", async () => {
    h.row = row();
    for (const bad of ["yes", 1, null, "true", {}]) {
      const res = await json("/api/v1/copilot/settings", "PUT", { efficient_mode: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(h.executed).toHaveLength(0);
  });
  it("saving the other settings does not write the new column, so it keeps working before migration 107 is applied", async () => {
    h.row = row({ efficient_mode: 1 });
    const res = await json("/api/v1/copilot/settings", "PUT", { name: "Jarvis", revision: 1 });
    expect(res.status).toBe(200);
    expect(h.executed.at(-1)!.sql).not.toContain("efficient_mode");
    expect(h.row.efficient_mode).toBe(1); // untouched
    h.dropColumn = true;
    expect((await json("/api/v1/copilot/settings", "PUT", { name: "Jarvis 2" })).status).toBe(200);
  });
  it("turning it on before migration 107 is a clear 503, not a crash", async () => {
    h.row = row(); h.dropColumn = true;
    const res = await json("/api/v1/copilot/settings", "PUT", { efficient_mode: true });
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toMatchObject({ code: "migration_missing", message: expect.stringContaining("107") });
  });
  it("a stale revision is a 409", async () => {
    h.row = row({ revision: 5 });
    const res = await json("/api/v1/copilot/settings", "PUT", { efficient_mode: true, revision: 4 });
    expect(res.status).toBe(409);
  });
});

describe("POST /api/v1/agent/chat: the diet follows the workspace switch and the server's kill switch", () => {
  const TASKS = "show my tasks";
  it("off (the default, with or without a settings row): the full tool list, as before", async () => {
    await chat(TASKS);
    h.row = row();
    await chat(TASKS);
    expect(h.sent).toHaveLength(2);
    for (const p of h.sent) {
      expect(p.tools.length).toBe(h.sent[0].tools.length);
      expect(p.tools.length).toBeGreaterThan(90);
      expect(p.messages[0].content).toContain("load_skill");
      expect(p).not.toHaveProperty("reasoning_effort");
    }
  });
  it("on: a smaller request for a task question, and the same answer events", async () => {
    await chat(TASKS);
    const full = h.sent[0];
    h.sent = [];
    h.row = row({ efficient_mode: 1 });
    const res = await chat(TASKS);
    expect(res.status).toBe(200);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].tools.length).toBeLessThan(full.tools.length * 0.55);
    expect(h.sent[0].tools.map((t: any) => t.function.name)).toContain("list_tasks");
    expect(h.sent[0].messages[0].content).not.toContain("load_skill");
    expect(JSON.stringify(h.sent[0]).length).toBeLessThan(JSON.stringify(full).length * 0.5);
    expect(h.sent[0].model).toBe(full.model);
  });
  it("on: a build request still gets the larger model and the same tools as before", async () => {
    await chat("Create a campaign for CTOs");
    const before = h.sent[0];
    h.sent = [];
    h.row = row({ efficient_mode: 1 });
    await chat("Create a campaign for CTOs");
    expect(h.sent[0].tools.map((t: any) => t.function.name)).toEqual(before.tools.map((t: any) => t.function.name));
    expect(h.sent[0].model).toBe(before.model);
    expect(h.sent[0].max_completion_tokens).toBe(before.max_completion_tokens);
    expect(h.sent[0]).not.toHaveProperty("reasoning_effort");
  });
  it("on: the funnel question still goes to the larger model (build-routing and reasoning are env-only)", async () => {
    await chat("how is the funnel doing");
    const before = h.sent[0];
    h.sent = [];
    h.row = row({ efficient_mode: 1 });
    await chat("how is the funnel doing");
    expect(h.sent[0].model).toBe(before.model);
    expect(h.sent[0].max_completion_tokens).toBe(before.max_completion_tokens);
  });
  it("AGENT_TOKEN_DIET=off beats the workspace switch: the request is the full one", async () => {
    await chat(TASKS);
    const full = h.sent[0];
    h.sent = [];
    h.row = row({ efficient_mode: 1 });
    process.env.AGENT_TOKEN_DIET = "off";
    await chat(TASKS);
    expect(JSON.stringify(h.sent[0])).toBe(JSON.stringify(full));
  });
  it("AGENT_TOKEN_DIET=all switches it on for a workspace that did not ask, and reasoning none only on the everyday model", async () => {
    process.env.AGENT_TOKEN_DIET = "all";
    process.env.AGENT_REASONING_EFFORT = "none";
    await chat(TASKS);
    expect(h.sent[0].tools.length).toBeLessThan(60);
    expect(h.sent[0].reasoning_effort).toBe("none");
    h.sent = [];
    await chat("Create a campaign for CTOs");
    expect(h.sent[0]).not.toHaveProperty("reasoning_effort");
  });
});
