import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";

vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => null) }));

import { TOOL_DEFS } from "../services/agent/tools.js";
import { SUITE_TOOLS, SUITE_TOOL_DEFS, executeSuiteTool, filterToolDefsForRole } from "../services/agent/suite/index.js";
import { schemaKeys, zodToJson } from "../services/agent/suite/kit.js";
import { z } from "zod";

const LEGACY = ["get_setup", "list_trends", "get_trend", "list_posts", "create_post_from_trend", "create_post", "list_post_options", "get_post", "revise_post", "run_trend_scan", "search_workspace", "load_skill", "propose_setup_changes", "list_docs", "read_doc", "suggest_doc_edit", "list_canvases", "read_canvas", "propose_canvas_changes"];
const names = (TOOL_DEFS as any[]).map((t) => t.function.name);

describe("the agent tool list (legacy + workspace suite)", () => {
  it("parses: every entry is a function tool with an object schema, and no name is used twice", () => {
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOL_DEFS as any[]) {
      expect(t.type).toBe("function");
      expect(typeof t.function.name).toBe("string");
      expect(typeof t.function.description).toBe("string");
      expect(t.function.parameters.type).toBe("object");
      expect(() => JSON.stringify(t)).not.toThrow();
    }
  });
  it("keeps the Content Automation tools first and unchanged in order, with the suite appended as one block after them", () => {
    expect(names.slice(0, LEGACY.length)).toEqual(LEGACY);
    expect(names.slice(LEGACY.length)).toEqual(SUITE_TOOLS.map((t) => t.name));
    expect(SUITE_TOOLS.length).toBeGreaterThanOrEqual(30);
  });
  it("suite tool names do not reuse a legacy name", () => {
    for (const t of SUITE_TOOLS) expect(LEGACY).not.toContain(t.name);
  });
  it("the meeting note tools are present once, read only (T0, viewer) and in the suite block after the legacy tools", () => {
    for (const n of ["search_meeting_notes", "get_meeting_note"]) {
      expect(names.filter((x) => x === n)).toHaveLength(1);
      expect(names.indexOf(n)).toBeGreaterThanOrEqual(LEGACY.length);
      const t = SUITE_TOOLS.find((x) => x.name === n)!;
      expect([t.tier, t.effect, t.minRole]).toEqual(["T0", "read", "viewer"]);
      expect(t.confirm).toBeUndefined();
    }
    // no tool can set an outcome, create a task from a note or otherwise act on a meeting note
    expect(names.filter((n) => /meeting_note|outcome/.test(n)).sort()).toEqual(["get_meeting_note", "search_meeting_notes"]);
  });
  it("the next-action tools only read or ask for proposals: nothing approves, runs or skips an action, and a viewer gets no proposing tool", () => {
    const list = SUITE_TOOLS.find((x) => x.name === "list_note_actions")!;
    const propose = SUITE_TOOLS.find((x) => x.name === "propose_followups")!;
    expect([list.tier, list.effect, list.minRole]).toEqual(["T0", "read", "viewer"]);
    expect([propose.tier, propose.effect, propose.minRole]).toEqual(["T0", "draft", "member"]);
    expect(propose.confirm).toBeUndefined();
    expect(names.filter((n) => /note_action|followup|(?<!improvement_)proposal|approve/.test(n)).sort()).toEqual(["list_note_actions", "propose_followups"]);
  });
  it("the Brain tools are present once, never apply a setting, and a viewer only gets the reading one", () => {
    const run = SUITE_TOOLS.find((x) => x.name === "run_brain_check")!;
    const list = SUITE_TOOLS.find((x) => x.name === "list_brain_findings")!;
    const propose = SUITE_TOOLS.find((x) => x.name === "propose_profile_from_sops")!;
    expect([run.tier, run.effect, run.minRole]).toEqual(["T0", "read", "member"]);
    expect([list.tier, list.effect, list.minRole]).toEqual(["T0", "read", "viewer"]);
    expect([propose.tier, propose.effect, propose.minRole]).toEqual(["T0", "draft", "member"]);
    for (const t of [run, list, propose]) {
      expect(names.filter((x) => x === t.name), t.name).toHaveLength(1);
      expect(names.indexOf(t.name)).toBeGreaterThanOrEqual(LEGACY.length);
      expect(t.confirm).toBeUndefined();
    }
    // nothing in the list applies a fix, accepts a proposal or edits the profile without a confirmation card
    expect(names.filter((n) => /brain|from_sops/.test(n)).sort()).toEqual(["list_brain_findings", "propose_profile_from_sops", "run_brain_check"]);
    expect(names.filter((n) => /apply|accept/.test(n))).toEqual([]);
  });
  it("the playbook tools are present once: three read, one drafts (admin only), none can switch a playbook on, approve a step or send anything", () => {
    const read = ["list_playbooks", "get_playbook", "list_playbook_actions"];
    for (const n of read) {
      const t = SUITE_TOOLS.find((x) => x.name === n)!;
      expect([t.tier, t.effect, t.minRole], n).toEqual(["T0", "read", "viewer"]);
      expect(names.filter((x) => x === n)).toHaveLength(1);
      expect(names.indexOf(n)).toBeGreaterThanOrEqual(LEGACY.length);
    }
    const propose = SUITE_TOOLS.find((x) => x.name === "propose_playbook")!;
    expect([propose.tier, propose.effect, propose.minRole]).toEqual(["T1", "internal_write", "admin"]);
    expect(names.filter((x) => x === "propose_playbook")).toHaveLength(1);
    // the model-facing schema has no status, autonomy, id, recipient or price key: a playbook it drafts is off, suggests only, and its rules wait for review
    const keys = schemaKeys(SUITE_TOOL_DEFS.find((d) => d.function.name === "propose_playbook")!.function.parameters);
    for (const k of keys) expect(/^(status|autonomy|enabled|id|doc_id|to|recipient|email|price|amount|item_titles|style|scope|workspace.*)$/i.test(k), k).toBe(false);
    expect(propose.schema.safeParse({ name: "x", status: "on" }).success).toBe(false);
    expect(names.filter((n) => /playbook/.test(n)).sort()).toEqual(["get_playbook", "list_playbook_actions", "list_playbooks", "propose_playbook"]);
  });
  it("the learning tools are present once: two read (viewer), one draft and one scan (member), none can accept a proposal, send, start or change a limit", () => {
    for (const n of ["list_improvement_proposals", "get_ai_quality_summary"]) {
      const t = SUITE_TOOLS.find((x) => x.name === n)!;
      expect([t.tier, t.effect, t.minRole], n).toEqual(["T0", "read", "viewer"]);
      expect(t.confirm).toBeUndefined();
    }
    const exp = SUITE_TOOLS.find((x) => x.name === "propose_experiment")!;
    expect([exp.tier, exp.effect, exp.minRole]).toEqual(["T0", "draft", "member"]);
    const scan = SUITE_TOOLS.find((x) => x.name === "run_learning_scan")!;
    expect([scan.tier, scan.effect, scan.minRole]).toEqual(["T0", "read", "member"]);
    for (const n of ["list_improvement_proposals", "get_ai_quality_summary", "propose_experiment", "run_learning_scan"]) {
      expect(names.filter((x) => x === n), n).toHaveLength(1);
      expect(names.indexOf(n)).toBeGreaterThanOrEqual(LEGACY.length);
    }
    // the model-facing schemas carry no status, autonomy, recipient, price, campaign or sample override: an experiment is a proposal, assigned to campaigns by a person
    const keys = schemaKeys(SUITE_TOOL_DEFS.find((d) => d.function.name === "propose_experiment")!.function.parameters);
    for (const k of keys) expect(/^(status|autonomy|enabled|campaign_id|campaign_ids|arms|split|to|recipient|email|price|amount|workspace.*)$/i.test(k), k).toBe(false);
    expect(exp.schema.safeParse({ name: "x", template_id: "t", variant_text: "y", metric: "reply_rate", campaign_id: "c" }).success).toBe(false);
    expect(names.filter((n) => /learning|improvement|experiment|ai_quality/.test(n)).sort()).toEqual(["get_ai_quality_summary", "list_improvement_proposals", "propose_experiment", "run_learning_scan"]);
  });
  it("every suite tool has a zod schema that is strict, a tier, a role, a title and a description", () => {
    for (const t of SUITE_TOOLS) {
      expect(t.schema.safeParse({ __unknown_key__: 1 }).success, t.name).toBe(false);
      expect(["T0", "T1", "T2"]).toContain(t.tier);
      expect(["viewer", "member", "admin"]).toContain(t.minRole);
      expect(t.title.length).toBeGreaterThan(2);
      expect(t.description.length).toBeGreaterThan(30);
      if (t.effect === "read") expect(t.tier, t.name).toBe("T0");
      if (t.effect !== "read") expect(t.minRole, `${t.name} writes, so a viewer must not get it`).not.toBe("viewer");
      if (t.confirm) expect(typeof t.preflight, `${t.name} waits for confirmation and needs a preflight`).toBe("function");
    }
  });
  it("no tool schema has a workspace, org, tenant or caller identity key (those come from the verified request)", () => {
    const forbidden = /^(workspace_?id|org_?id|organi[sz]ation_?id|tenant_?id|user_?id|account_?owner.*|caller.*)$/i;
    for (const d of SUITE_TOOL_DEFS) {
      for (const key of schemaKeys(d.function.parameters)) expect(forbidden.test(key), `${d.function.name}.${key}`).toBe(false);
    }
  });
  it("the model schema is generated from the zod schema (required, enums, bounds, defaults)", () => {
    const j: any = zodToJson(z.object({ a: z.string().min(2).max(5), b: z.number().int().min(1).max(9).default(3), c: z.enum(["x", "y"]).optional(), d: z.array(z.string()).max(4).optional(), e: z.string().nullable() }).strict());
    expect(j.required).toEqual(["a", "e"]);
    expect(j.properties.a).toMatchObject({ type: "string", minLength: 2, maxLength: 5 });
    expect(j.properties.b).toMatchObject({ type: "integer", minimum: 1, maximum: 9, default: 3 });
    expect(j.properties.c.enum).toEqual(["x", "y"]);
    expect(j.properties.d).toMatchObject({ type: "array", maxItems: 4 });
    expect(j.additionalProperties).toBe(false);
  });
  it("has no tool that approves, sends, rejects or edits a Bot draft, resolves a handoff, or sends or books outside a confirmation", () => {
    const bad = /(approve|reject|resolve|send_draft|edit_draft|send_bot|publish_bot|autopilot)/;
    for (const n of names) expect(bad.test(n), n).toBe(false);
    // bot tools only read, except Xupy's proposal, which always waits for a Confirm card and saves the DRAFT (publishing is not a tool)
    for (const t of SUITE_TOOLS.filter((x) => x.name.includes("bot") && x.name !== "propose_bot_config")) expect(t.effect).toBe("read");
    const proposeBot = SUITE_TOOLS.find((x) => x.name === "propose_bot_config")!;
    expect(proposeBot.tier).toBe("T2");
    expect(proposeBot.confirm).toBeTypeOf("function");
    expect(proposeBot.preflight).toBeTypeOf("function");
    // the two external effects can only run after a confirmation
    for (const n of ["draft_message", "propose_booking"]) {
      const t = SUITE_TOOLS.find((x) => x.name === n)!;
      expect(t.confirm).toBeTypeOf("function");
      expect(t.confirm!({} as any, {} as any)).toBeTruthy();
    }
  });
  it("destructive tools are flagged and require confirmation", () => {
    const delTask = SUITE_TOOLS.find((t) => t.name === "delete_task")!;
    expect(delTask.destructive).toBe(true);
    expect(delTask.confirm!({} as any, {} as any)).toBeTruthy();
  });
});

describe("the tool list per role", () => {
  const forRole = (role: string) => filterToolDefsForRole(TOOL_DEFS as any[], role).map((d: any) => d.function.name);
  it("a viewer gets every read tool and no suite write tool; legacy tools are untouched", () => {
    const v = forRole("viewer");
    for (const t of SUITE_TOOLS) expect(v.includes(t.name), t.name).toBe(t.minRole === "viewer");
    for (const n of LEGACY) expect(v).toContain(n);
  });
  it("members get the whole list except the admin-only tools (the Business Profile can only be changed by an admin or owner), admins and owners get all of it", () => {
    const adminOnly = new Set(SUITE_TOOLS.filter((t) => t.minRole === "admin").map((t) => t.name));
    expect(adminOnly).toEqual(new Set(["propose_profile_changes", "add_icp_segment", "propose_playbook"]));
    expect(forRole("member")).toEqual(names.filter((n) => !adminOnly.has(n)));
    for (const r of ["admin", "owner"]) expect(forRole(r)).toEqual(names);
  });
});

describe("permission matrix (role check happens before anything else)", () => {
  // the recruit tools exist only with the Recruit suite on for the workspace (tools-recruit.ts); the matrix checks them switched on
  const oldRecruit = process.env.RECRUITER_SUITE;
  beforeAll(() => { process.env.RECRUITER_SUITE = "all"; });
  afterAll(() => { if (oldRecruit === undefined) delete process.env.RECRUITER_SUITE; else process.env.RECRUITER_SUITE = oldRecruit; });
  const roles = ["viewer", "member", "admin", "owner"] as const;
  const rank: Record<string, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
  for (const tool of SUITE_TOOLS) {
    for (const role of roles) {
      it(`${tool.name} as ${role}`, async () => {
        // an argument no schema accepts: an allowed role reaches validation (400-style message), a denied role is stopped first
        const out = await executeSuiteTool(tool.name, { __invalid__: 1 }, { workspaceId: "ws1", userId: "u1", role, db: {} as any });
        const denied = rank[role] < rank[tool.minRole];
        if (denied) expect(out!.result).toMatchObject({ ok: false, code: "forbidden" });
        else {
          expect(out!.result.ok).toBe(false);
          expect(out!.result.code).not.toBe("forbidden");
        }
      });
    }
  }
  it("a person with no role in the workspace gets nothing", async () => {
    const out = await executeSuiteTool("list_tasks", {}, { workspaceId: "ws1", userId: "stranger", role: null as any, db: {} as any });
    expect(out!.result.ok).toBe(false);
  });
  it("answers null for a name that is not a suite tool", async () => {
    expect(await executeSuiteTool("get_setup", {}, { workspaceId: "w", userId: "u", role: "owner" })).toBeNull();
  });
});
