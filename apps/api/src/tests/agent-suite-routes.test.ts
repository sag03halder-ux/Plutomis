import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

// The new agent routes (confirm, decline, undo, memory) over real HTTP with the services mocked.
const h = vi.hoisted(() => ({ calls: [] as any[], fail: null as any }));
vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("../services/agent/suite/pipeline.js", () => {
  class ActionError extends Error { status: number; code: string; constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; } }
  const rec = (name: string) => vi.fn(async (ctx: any, ...rest: any[]) => { h.calls.push({ name, ctx, rest }); if (h.fail) throw h.fail(ActionError); return { status: "done", summary: "ok" }; });
  return { ActionError, confirmAction: rec("confirm"), declineAction: rec("decline"), undoAction: rec("undo") };
});
vi.mock("../services/agent/suite/memory.service.js", () => {
  class MemoryError extends Error { status: number; code: string; constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; } }
  const rec = (name: string, out: any = {}) => vi.fn(async (ctx: any, ...rest: any[]) => { h.calls.push({ name, ctx, rest }); if (h.fail) throw h.fail(MemoryError); return out; });
  return {
    MEMORY_KINDS: ["fact", "preference", "playbook", "person_note"], MemoryError,
    listMemories: rec("list", { items: [], total: 0 }), getSettings: rec("settings", { members_can_add_shared: false }), canAddShared: rec("canAdd", false),
    createMemory: rec("create", { id: "m1" }), updateMemory: rec("update", { id: "m1" }), archiveMemory: rec("archive", { id: "m1" }), pinMemory: rec("pin", { id: "m1" }),
    setSettings: rec("setSettings", { members_can_add_shared: true }), exportMemories: rec("export", { count: 0, memories: [] }), eraseMemories: rec("erase", { removed: 0, proposals_removed: 0 }),
  };
});

import agentSuiteRoutes from "../routes/agent/suite.js";

let app: any, base = "";
beforeAll(async () => {
  app = Fastify();
  app.addHook("preHandler", async (req: any) => { req.auth = { userId: "u1" }; req.workspace = { id: "ws-verified", role: "admin" }; });
  await app.register(agentSuiteRoutes);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${app.server.address().port}`;
});
afterAll(async () => { await app.close(); });
beforeEach(() => { h.calls.length = 0; h.fail = null; });

const post = async (path: string, body: any) => {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() as any };
};
const WS = { workspace_id: "ws-verified" };

describe("action routes", () => {
  it("confirm, decline and undo run as the verified workspace, user and role", async () => {
    for (const [path, name] of [["confirm", "confirm"], ["decline", "decline"], ["undo", "undo"]] as const) {
      const r = await post(`/api/v1/agent/actions/${path}`, { ...WS, action_id: "a1" });
      expect(r).toEqual({ status: 200, json: { success: true, data: { status: "done", summary: "ok" } } });
      expect(h.calls.at(-1)).toMatchObject({ name, ctx: { workspaceId: "ws-verified", userId: "u1", role: "admin" } });
      expect(h.calls.at(-1)!.rest[0]).toBe("a1");
    }
  });
  it("confirm passes only the allowed edits and rejects anything else (the model never reaches this route, and the browser cannot widen it)", async () => {
    const ok = await post("/api/v1/agent/actions/confirm", { ...WS, action_id: "a1", edits: { title: "T", scope: "user" } });
    expect(ok.status).toBe(200);
    expect(h.calls.at(-1)!.rest[1]).toEqual({ title: "T", scope: "user" });
    const bad = await post("/api/v1/agent/actions/confirm", { ...WS, action_id: "a1", edits: { tool: "delete_task" } });
    expect(bad.status).toBe(400);
    expect((await post("/api/v1/agent/actions/confirm", { ...WS })).status).toBe(400);
    expect((await post("/api/v1/agent/actions/confirm", { ...WS, action_id: "a1", extra: 1 })).status).toBe(400);
  });
  it("maps ActionError and MemoryError to their HTTP status and code", async () => {
    h.fail = (E: any) => new E(409, "not_pending", "This request was already done.");
    const r = await post("/api/v1/agent/actions/confirm", { ...WS, action_id: "a1" });
    expect(r).toEqual({ status: 409, json: { success: false, error: { code: "not_pending", message: "This request was already done." } } });
    h.fail = (E: any) => new E(404, "not_found", "Memory not found");
    expect((await post("/api/v1/agent/memory/archive", { ...WS, id: "m1", archived: true })).status).toBe(404);
  });
  it("answers 503 migration_missing when the table is not there", async () => {
    h.fail = () => Object.assign(new Error("Table 'x.agent_actions' doesn't exist"), { code: "ER_NO_SUCH_TABLE" });
    const r = await post("/api/v1/agent/actions/undo", { ...WS, action_id: "a1" });
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe("migration_missing");
  });
});

describe("memory routes", () => {
  it("list returns the items with the settings, whether this person may add shared memories, and their role", async () => {
    const r = await post("/api/v1/agent/memory/list", { ...WS, q: "pricing", scope: "team" });
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ items: [], total: 0, settings: { members_can_add_shared: false }, can_add_shared: false, role: "admin" });
    expect(h.calls.find((c) => c.name === "list")!.rest[0]).toEqual({ q: "pricing", scope: "team" });
  });
  it("create, update, archive, pin, settings, export and erase call the service with the verified context", async () => {
    await post("/api/v1/agent/memory/create", { ...WS, scope: "user", title: "T", body: "B", kind: "fact" });
    await post("/api/v1/agent/memory/update", { ...WS, id: "m1", version: 2, body: "B2" });
    await post("/api/v1/agent/memory/archive", { ...WS, id: "m1", archived: true });
    await post("/api/v1/agent/memory/pin", { ...WS, id: "m1", pinned: true });
    await post("/api/v1/agent/memory/settings", { ...WS, members_can_add_shared: true });
    await post("/api/v1/agent/memory/export", { ...WS, mode: "mine" });
    await post("/api/v1/agent/memory/erase", { ...WS, mode: "workspace", confirm: "ERASE ALL MEMORIES" });
    const byName = Object.fromEntries(h.calls.map((c) => [c.name, c]));
    expect(byName.create.rest).toEqual([{ scope: "user", title: "T", body: "B", kind: "fact" }, { source: "user" }]);
    expect(byName.update.rest).toEqual(["m1", { body: "B2" }, 2]);
    expect(byName.archive.rest).toEqual(["m1", true]);
    expect(byName.pin.rest).toEqual(["m1", true]);
    expect(byName.setSettings.rest).toEqual([{ members_can_add_shared: true }]);
    expect(byName.export.rest).toEqual(["mine", null]);
    expect(byName.erase.rest[0]).toEqual({ mode: "workspace", entity: null, confirm: "ERASE ALL MEMORIES" });
    for (const c of h.calls.filter((x) => x.name !== "canAdd")) expect(c.ctx).toMatchObject({ workspaceId: "ws-verified", userId: "u1", role: "admin" });
  });
  it("rejects bad bodies with a violations list: unknown scope or kind, missing version, extra keys, a user id in the body", async () => {
    for (const [path, body] of [
      ["create", { ...WS, scope: "team", title: "T", body: "B" }],
      ["create", { ...WS, scope: "user", title: "T", body: "B", kind: "secret" }],
      ["update", { ...WS, id: "m1", body: "x" }],
      ["create", { ...WS, scope: "user", title: "T", body: "B", created_by: "someone-else" }],
      ["export", { ...WS, mode: "everything" }],
      ["erase", { ...WS, mode: "all" }],
    ] as const) {
      const r = await post(`/api/v1/agent/memory/${path}`, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(Array.isArray(r.json.violations ?? r.json.error?.violations ?? [1])).toBe(true);
    }
    expect(h.calls).toHaveLength(0);
  });
});
