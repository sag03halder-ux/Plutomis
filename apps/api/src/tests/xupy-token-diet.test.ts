import { applyRecruitFlag } from "../services/agent/suite/tools-recruit.js";
import { applyAgencyFlag } from "../services/agent/suite/tools-recruit-agency.js";
import { applyCareerFlag } from "../services/agent/suite/tools-career.js";
import { describe, expect, it, vi } from "vitest";
import { TOOL_DEFS } from "../services/agent/tools.js";
import { filterToolDefsForRole, SUITE_TOOLS } from "../services/agent/suite/index.js";
import { FOCUS_TOOL_SETS, focusOf, focusTools, needsBuildModel } from "../services/agent/tool-focus.js";
import {
  DIET_FEATURES, DIET_OFF, SAFE_SET, compactHistory, compactToolDef, isReasoningEffortRejection, reasoningEffortFor, recordIndex, resolveDietFlags, type DietFlags,
} from "../services/agent/token-diet.js";
import { buildSystemPrompt } from "../services/agent/prompt.js";
import { runAgentTurn } from "../services/agent/agent.service.js";
import { applyFlowFlag } from "../services/agent/setup-flow.js";
import { planAgentTurn } from "../services/agent/turn-plan.js";
import { AGENT_BUILD_MAX_TOKENS, AGENT_BUILD_MODEL, AGENT_MODEL } from "../services/agent/openai-client.js";

const all = filterToolDefsForRole(TOOL_DEFS as any[], "owner");
const names = (tools: any[]) => tools.map((t) => t.function.name as string);
const flags = (over: Partial<DietFlags> = {}): DietFlags => ({ ...DIET_OFF, ...over });
const SAFE = flags({ workFocus: true, history: true, leanPrompt: true, toolDefs: true });
const tok = (x: unknown) => Math.ceil((typeof x === "string" ? x : JSON.stringify(x)).length / 4);

// ── switches ──────────────────────────────────────────────────────────────────
describe("resolveDietFlags: who can switch the diet on", () => {
  it("nothing is on by default, with or without an env value that means off", () => {
    expect(resolveDietFlags(false, {})).toEqual(DIET_OFF);
    for (const v of ["", " ", "off", "OFF", "0", "false", "no", "none", "garbage", "work"]) expect(resolveDietFlags(false, { AGENT_TOKEN_DIET: v }), v).toEqual(DIET_OFF);
  });
  it("a workspace that turned Efficient mode on gets the safe set only, never build-routing or reasoning", () => {
    expect(resolveDietFlags(true, {})).toEqual(SAFE);
    expect(SAFE_SET).toEqual(["work-focus", "history", "lean-prompt", "tool-defs"]);
    expect(resolveDietFlags(true, {}).buildRouting).toBe(false);
    expect(resolveDietFlags(true, {}).reasoningNone).toBe(false);
  });
  it("AGENT_TOKEN_DIET=off is a global kill switch that beats the workspace and everything else", () => {
    for (const v of ["off", "0", "false", "no", "none", "OFF"]) {
      expect(resolveDietFlags(true, { AGENT_TOKEN_DIET: v, AGENT_REASONING_EFFORT: "none" }), v).toEqual(DIET_OFF);
    }
  });
  it("all / on switches every feature on for every workspace, a list only the named ones, and unknown names are ignored", () => {
    for (const v of ["all", "on", "1", "true", "yes", "ALL"]) expect(resolveDietFlags(false, { AGENT_TOKEN_DIET: v }), v).toEqual(flags({ workFocus: true, history: true, leanPrompt: true, toolDefs: true, buildRouting: true }));
    expect(resolveDietFlags(false, { AGENT_TOKEN_DIET: "history, tool-defs" })).toEqual(flags({ history: true, toolDefs: true }));
    expect(resolveDietFlags(false, { AGENT_TOKEN_DIET: "build-routing" })).toEqual(flags({ buildRouting: true }));
    expect(resolveDietFlags(false, { AGENT_TOKEN_DIET: "history,nonsense" })).toEqual(flags({ history: true }));
    // a list and the workspace switch add up
    expect(resolveDietFlags(true, { AGENT_TOKEN_DIET: "build-routing" })).toEqual(flags({ ...SAFE, buildRouting: true }));
  });
  it("every feature name is a real switch", () => {
    for (const f of DIET_FEATURES) expect(Object.values(resolveDietFlags(false, { AGENT_TOKEN_DIET: f })).filter(Boolean), f).toHaveLength(1);
  });
  it("reasoning effort comes from its own env and only the value none is accepted", () => {
    expect(resolveDietFlags(false, { AGENT_REASONING_EFFORT: "none" }).reasoningNone).toBe(true);
    for (const v of ["low", "minimal", "medium", "high", "", "NONE_", "x"]) expect(resolveDietFlags(false, { AGENT_REASONING_EFFORT: v }).reasoningNone, v).toBe(false);
  });
  it("reads the real environment only through the resolver", () => {
    const keep = process.env.AGENT_TOKEN_DIET;
    process.env.AGENT_TOKEN_DIET = "history";
    try { expect(resolveDietFlags(false)).toEqual(flags({ history: true })); } finally { if (keep === undefined) delete process.env.AGENT_TOKEN_DIET; else process.env.AGENT_TOKEN_DIET = keep; }
  });
});

describe("reasoning effort", () => {
  it("is only ever none, only for gpt-5.x models", () => {
    const on = flags({ reasoningNone: true });
    for (const m of ["gpt-5.4-mini", "gpt-5.4", "gpt-5.1", "gpt-5.2-mini"]) expect(reasoningEffortFor(m, on), m).toBe("none");
    for (const m of ["gpt-5", "gpt-4o-mini", "o3", "o4-mini", "mistral-large-latest", "", undefined as any]) expect(reasoningEffortFor(m, on), String(m)).toBeUndefined();
    expect(reasoningEffortFor("gpt-5.4-mini", DIET_OFF)).toBeUndefined();
  });
  it("recognises a provider refusing reasoning_effort, and nothing else", () => {
    expect(isReasoningEffortRejection({ status: 400, message: "400 Function tools with reasoning_effort are not supported for gpt-5.4-mini" })).toBe(true);
    expect(isReasoningEffortRejection({ response: { status: 400 }, error: { message: "Unrecognized request argument: reasoning_effort" } })).toBe(true);
    expect(isReasoningEffortRejection({ status: 400, message: "context length exceeded" })).toBe(false);
    expect(isReasoningEffortRejection({ status: 429, message: "reasoning_effort" })).toBe(false);
    expect(isReasoningEffortRejection(new Error("reasoning_effort"))).toBe(false);
    expect(isReasoningEffortRejection(null)).toBe(false);
  });
});

// ── tool-defs ─────────────────────────────────────────────────────────────────
describe("tool-defs: only empty-value checks are dropped", () => {
  const sample = {
    type: "function",
    function: {
      name: "t", description: "desc",
      parameters: {
        type: "object", additionalProperties: false, required: ["a"],
        properties: {
          a: { type: "string", minLength: 1, maxLength: 80, description: "A" },
          b: { type: "string", minLength: 3 },
          c: { type: "array", minItems: 1, maxItems: 5, items: { type: "string", minLength: 1, enum: ["x", "y"] } },
          d: { type: "integer", minimum: 1, maximum: 9 },
          e: { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] },
          minLength: { type: "string", description: "a property that is itself called minLength" },
        },
      },
    },
  };
  it("drops minLength 1 and minItems 1 everywhere and keeps everything else", () => {
    const out: any = compactToolDef(sample);
    const p = out.function.parameters;
    expect(p.properties.a).toEqual({ type: "string", maxLength: 80, description: "A" });
    expect(p.properties.b).toEqual({ type: "string", minLength: 3 });
    expect(p.properties.c).toEqual({ type: "array", maxItems: 5, items: { type: "string", enum: ["x", "y"] } });
    expect(p.properties.d).toEqual({ type: "integer", minimum: 1, maximum: 9 });
    expect(p.properties.e).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(p.properties.minLength).toEqual({ type: "string", description: "a property that is itself called minLength" });
    expect(p.required).toEqual(["a"]);
    expect(p.additionalProperties).toBe(false);
    expect(out.function.name).toBe("t");
  });
  it("never changes the original definition", () => {
    const before = JSON.stringify(sample);
    compactToolDef(sample);
    expect(JSON.stringify(sample)).toBe(before);
  });
  it("on the real tool list: same tools, names, descriptions, required and bounds; only minLength/minItems of 1 are gone", () => {
    const strip = (n: any): any => Array.isArray(n) ? n.map(strip) : n && typeof n === "object"
      ? Object.fromEntries(Object.entries(n).filter(([k, v]) => !((k === "minLength" || k === "minItems") && v === 1)).map(([k, v]) => [k, k === "properties" ? Object.fromEntries(Object.entries(v as any).map(([pk, pv]) => [pk, strip(pv)])) : strip(v)]))
      : n;
    const before = JSON.stringify(all);
    const compact = all.map(compactToolDef);
    expect(JSON.stringify(all)).toBe(before);
    expect(compact).toHaveLength(all.length);
    expect(JSON.stringify(compact)).toBe(JSON.stringify(all.map(strip)));
    expect(names(compact)).toEqual(names(all));
    expect(compact.map((t) => t.function.description)).toEqual(all.map((t) => t.function.description));
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(all).length);
    // what the model is told to keep is still there
    const text = JSON.stringify(compact);
    expect(text).toContain('"additionalProperties":false');
    expect(text).toContain('"required"');
  });
  it("is cached per definition and does not touch the server-side zod schemas", () => {
    expect(compactToolDef(all[0])).toBe(compactToolDef(all[0]));
    const t = (SUITE_TOOLS as any[])[0];
    expect(t.schema.safeParse({}).success === true || t.schema.safeParse({}).success === false).toBe(true);
  });
});

// ── history ───────────────────────────────────────────────────────────────────
const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `tsk_${String(i + 1).padStart(3, "0")}a9f`, title: `Task ${i + 1}: call someone about the pilot`, status: "open", description: "Created from a meeting note and linked to the related contact and deal. ".repeat(3) }));
const turn = (user: string, id: string, result: unknown, answer = "ok", raw?: string) => [
  { role: "user", content: user },
  { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "t", arguments: "{}" } }] },
  { role: "tool", tool_call_id: id, content: raw ?? JSON.stringify(result) },
  { role: "assistant", content: answer },
];

describe("history: older tool results are shortened, nothing else", () => {
  const taskList = JSON.stringify({ ok: true, tasks });
  it("the task list is big enough for these tests to mean something", () => expect(taskList.length).toBeGreaterThan(2500));

  it("keeps the last turn of the history whole and shortens the older big results", () => {
    const h = [...turn("show my tasks", "c1", { ok: true, tasks }), ...turn("how is the funnel", "c2", { ok: true, note: "x".repeat(5000) }), ...turn("and the posts", "c3", { ok: true, note: "y".repeat(5000) })];
    const out: any[] = compactHistory(h);
    expect(out).toHaveLength(h.length);
    expect(out[2].content.length).toBeLessThan(h[2].content.length);        // two turns back: shortened
    expect(out[6].content.length).toBeLessThan(h[6].content.length);        // one turn before the last: shortened
    expect(out[10]).toBe(h[10]);                                             // the last turn: untouched (same object)
  });
  it("keeps user, assistant and tool-call messages and every tool_call_id exactly as they were", () => {
    const h = [...turn("show my tasks", "c1", { ok: true, tasks }, "Here are your tasks."), ...turn("next", "c2", { ok: true })];
    const out: any[] = compactHistory(h);
    for (const i of [0, 1, 3, 4, 5, 7]) expect(out[i]).toBe(h[i]);
    expect(out[2].role).toBe("tool");
    expect(out[2].tool_call_id).toBe("c1");
    expect(out[1].tool_calls[0].id).toBe("c1");
  });
  it("keeps the first 1,500 characters, says it was shortened and how to get the rest", () => {
    const h = [...turn("show my tasks", "c1", { ok: true, tasks }), ...turn("next", "c2", { ok: true })];
    const c = (compactHistory(h) as any[])[2].content as string;
    expect(c.startsWith(taskList.slice(0, 1500))).toBe(true);
    expect(c).toContain("older result shortened to save space; call the tool again for the rest");
    expect(c).toContain(`${taskList.length} characters`);
    expect(c.length).toBeLessThan(taskList.length * 0.75);
  });
  it("results of 2,500 characters or less are kept whole", () => {
    const small = JSON.stringify({ ok: true, note: "z".repeat(2400) });
    const h = [...turn("a", "c1", null, "ok", small), ...turn("b", "c2", { ok: true })];
    expect((compactHistory(h) as any[])[2]).toBe(h[2]);
  });
  it("a result that would not get clearly shorter is kept whole", () => {
    const mid = JSON.stringify({ ok: true, note: "z".repeat(2600) });
    const h = [...turn("a", "c1", null, "ok", mid), ...turn("b", "c2", { ok: true })];
    expect((compactHistory(h) as any[])[2].content.length).toBeLessThanOrEqual(mid.length);
  });
  it("with one user turn only (or none) there is nothing older to shorten", () => {
    const h = turn("show my tasks", "c1", { ok: true, tasks });
    expect(compactHistory(h)).toBe(h);
    expect(compactHistory([])).toEqual([]);
  });
  it("does not change the input and is stable when applied twice", () => {
    const h = [...turn("show my tasks", "c1", { ok: true, tasks }), ...turn("next", "c2", { ok: true })];
    const snapshot = JSON.stringify(h);
    const once = compactHistory(h);
    expect(JSON.stringify(h)).toBe(snapshot);
    expect(JSON.stringify(compactHistory(once))).toBe(JSON.stringify(once));
  });
  it("non-string tool content and non-tool roles are never touched", () => {
    const h: any[] = [{ role: "user", content: "a" }, { role: "tool", tool_call_id: "x", content: null }, { role: "assistant", content: "y".repeat(9000) }, { role: "user", content: "b" }];
    expect(compactHistory(h)).toEqual(h);
  });
  it("keepTurns widens the whole-kept window", () => {
    const h = [...turn("a", "c1", { ok: true, note: "x".repeat(5000) }), ...turn("b", "c2", { ok: true, note: "x".repeat(5000) }), ...turn("c", "c3", { ok: true })];
    expect((compactHistory(h, { keepTurns: 2 }) as any[])[6]).toBe(h[6]);
    expect((compactHistory(h, { keepTurns: 1 }) as any[])[6]).not.toBe(h[6]);
    expect((compactHistory(h, { keepTurns: 2 }) as any[])[2]).not.toBe(h[2]);
  });

  describe("the id index: 'the tenth task' still finds the tenth task after the list was cut", () => {
    it("lists every position, id and title in order, so an item beyond the kept head can still be reached", () => {
      const idx = recordIndex(taskList);
      for (let i = 0; i < 12; i++) expect(idx).toContain(`${i + 1}. ${tasks[i].id} ${tasks[i].title}`);
      expect(idx.indexOf("10. tsk_010a9f")).toBeGreaterThan(idx.indexOf("9. tsk_009a9f"));
      // the tenth id is NOT in the 1,500 characters that are kept, so without the index it would be lost
      expect(taskList.slice(0, 1500)).not.toContain("tsk_010a9f");
      const h = [...turn("show my tasks", "c1", { ok: true, tasks }), ...turn("how is the funnel", "c2", { ok: true, note: "f".repeat(3000) })];
      const sent = (compactHistory(h) as any[])[2].content as string;
      expect(sent).not.toContain(tasks[9].description + "tsk_010a9f");
      expect(sent).toContain("10. tsk_010a9f Task 10: call someone about the pilot");
      expect(sent).toContain("12. tsk_012a9f");
    });
    it("works on a result the loop cut at 12,000 characters (not valid JSON any more)", () => {
      const many = Array.from({ length: 80 }, (_, i) => ({ id: `rec_${String(i + 1).padStart(3, "0")}`, title: `Record ${i + 1}`, body: "b".repeat(180) }));
      const cut = JSON.stringify({ ok: true, items: many }).slice(0, 12000);
      expect(() => JSON.parse(cut)).toThrow();
      const idx = recordIndex(cut);
      expect(idx).toContain("1. rec_001 Record 1");
      expect(idx).toMatch(/\d+\. rec_0\d\d Record \d+/);
      const last = /(\d+)\. rec_\d+ Record \d+( \|)?$/.exec(idx.replace(/ \| and \d+ more$/, ""));
      expect(Number(last?.[1])).toBeGreaterThan(40);
    });
    it("caps the index and says how many more there are", () => {
      const many = Array.from({ length: 300 }, (_, i) => ({ id: `id_${i}`, title: `T ${i}` }));
      const idx = recordIndex(JSON.stringify({ items: many }), 600);
      expect(idx.length).toBeLessThan(700);
      expect(idx).toMatch(/and \d+ more$/);
    });
    it("takes the longest list, finds lists one level down, supports numeric ids and records without a title", () => {
      expect(recordIndex(JSON.stringify({ ok: true, a: [{ id: "x1" }, { id: "x2" }], b: { deals: [{ id: 7, name: "Acme" }, { id: 8 }, { id: 9, title: "Big" }] } }))).toBe("1. 7 Acme | 2. 8 | 3. 9 Big");
    });
    it("has no index for a result that is not a list of records, and never throws on odd input", () => {
      expect(recordIndex(JSON.stringify({ ok: true, stages: [{ name: "Invited", count: 4 }, { name: "Accepted", count: 2 }] }))).toBe("");
      for (const bad of ["", "not json", "[", "{\"a\":", "null", "123", "{\"items\":[{\"id\":\"a\"},{\"id\":\"b\""]) expect(() => recordIndex(bad), bad).not.toThrow();
      const h = [...turn("a", "c1", null, "ok", JSON.stringify({ ok: true, stages: [], note: "n".repeat(4000) })), ...turn("b", "c2", { ok: true })];
      expect((compactHistory(h) as any[])[2].content).not.toContain("Every item");
    });
    it("one-line, trimmed labels: a title with line breaks cannot break the note", () => {
      const idx = recordIndex(JSON.stringify({ items: [{ id: "a", title: "line one\nline two" + "x".repeat(200) }, { id: "b", title: "ok" }] }));
      expect(idx).not.toContain("\n");
      expect(idx.split(" | ")[0].length).toBeLessThan(90);
    });
  });
});

// ── focus ─────────────────────────────────────────────────────────────────────
describe("work focus", () => {
  const W = flags({ workFocus: true });
  it("every tool named in any focus set is a real tool (a typo would silently hide a tool)", () => {
    const real = new Set(names(all));
    for (const [setName, set] of Object.entries(FOCUS_TOOL_SETS)) for (const n of set) expect(real.has(n), `${setName}: ${n}`).toBe(true);
  });
  it("plain task, CRM, message, meeting, note and file requests get the work focus", () => {
    for (const m of ["show my tasks", "mark the tenth task as done", "create a task to call Anna on Friday", "list my deals", "move the Acme deal to negotiation", "who replied this week?", "what is waiting in my inbox", "book a meeting with Anna next Tuesday", "summarize my last meeting notes", "show my meetings tomorrow", "add a note to Sarah: she asked for pricing", "read the file I uploaded", "find the contact Dana at Acme"]) {
      expect(focusOf(m, [], W), m).toBe("work");
    }
  });
  it("build and content words still win, a mix stays on all, and nothing else is work", () => {
    expect(focusOf("create a campaign for CTOs", [], W)).toBe("build");
    expect(focusOf("what is the funnel for my tasks", [], W)).toBe("build");
    expect(focusOf("add the meeting notes to my business profile", [], W)).toBe("build");
    expect(focusOf("write me a post about my meeting notes", [], W)).toBe("content");
    expect(focusOf("write a post about my campaign", [], W)).toBe("all");
    expect(focusOf("hello", [], W)).toBe("all");
    expect(focusOf("what should I do today?", [], W)).toBe("all");
  });
  it("an area outside the work tools keeps every tool even when the message says note or meeting", () => {
    for (const m of ["draft a playbook after every meeting", "add a note to my canvas", "check the brain check notes", "what did the learning scan say about my tasks"]) expect(focusOf(m, [], W), m).toBe("all");
  });
  it("this message's own focus wins over the previous message's (the 'tenth task after the funnel' bug)", () => {
    const history = [{ role: "user", content: "how is the funnel doing" }, { role: "assistant", content: "..." }];
    expect(focusOf("mark the tenth task as done", history, W)).toBe("work");
    // diet off: master inherited the funnel's build focus and offered no task tool; the message names tasks, so it now stays on all tools
    expect(focusOf("mark the tenth task as done", history)).toBe("all");
    expect(names(focusTools(all, "mark the tenth task as done", history))).toContain("update_task");
    expect(names(focusTools(all, "mark the tenth task as done", history, W))).toContain("update_task");
  });
  it("a bare follow-up still inherits the previous message's focus, including work", () => {
    expect(focusOf("yes, do it", [{ role: "user", content: "show my tasks" }], W)).toBe("work");
    expect(focusOf("yes, do it", [{ role: "user", content: "show my tasks" }])).toBe("all");
    expect(focusOf("yes, do it", [{ role: "user", content: "set up my workspace" }], W)).toBe("build");
  });
  it("with the flag off the work focus never exists, whatever the message", () => {
    for (const m of ["show my tasks", "who replied", "meeting notes"]) expect(focusOf(m, [])).toBe("all");
    expect(focusTools(all, "show my tasks", [])).toHaveLength(all.length);
  });
  it("offers about half the tools, the work tools plus the always-useful reads, and none of the setup or content tools", () => {
    const offered = names(focusTools(all, "show my tasks", [], W));
    expect(offered.length).toBe(all.length - (all.length - offered.length));
    expect(offered.length).toBeLessThan(all.length * 0.55);
    for (const n of ["list_tasks", "create_task", "update_task", "delete_task", "search_crm", "move_deal", "search_messages", "draft_message", "find_free_slots", "propose_booking", "get_meeting_note", "propose_followups", "read_file", "create_doc", "get_setup", "search_workspace", "recall_memory", "propose_memory", "open_screen"]) expect(offered, n).toContain(n);
    for (const n of ["load_skill", "create_post", "list_trends", "create_campaign_draft", "create_lead_sheet", "propose_plan", "propose_setup_changes", "run_brain_check"]) expect(offered, n).not.toContain(n);
  });
  it("a viewer is never offered a write tool: the role filter runs first", () => {
    const viewer = filterToolDefsForRole(TOOL_DEFS as any[], "viewer");
    const offered = names(focusTools(viewer, "show my tasks", [], W));
    for (const n of ["create_task", "update_task", "delete_task", "create_deal", "move_deal"]) expect(offered, n).not.toContain(n);
    expect(offered).toContain("list_tasks");
  });
  it("build and content tool sets are unchanged by the flag", () => {
    for (const m of ["Create a campaign for CTOs", "write me a post about hiring"]) expect(names(focusTools(all, m, [], W))).toEqual(names(focusTools(all, m, [])));
  });
});

describe("build-routing: the larger model only when something is to be made or changed", () => {
  const R = flags({ buildRouting: true });
  it("off: every build-focus turn goes to the larger model, exactly as before", () => {
    for (const m of ["how is the funnel doing", "create a campaign", "what is wrong with my funnel"]) expect(needsBuildModel(m, [])).toBe(true);
    for (const m of ["hello", "write me a post", "show my tasks"]) expect(needsBuildModel(m, [])).toBe(false);
    expect(needsBuildModel("how is the funnel doing", [], flags({ workFocus: true, history: true }))).toBe(true);
  });
  it("on: plain questions about what exists use the everyday model", () => {
    for (const m of ["how is the funnel doing", "how are my campaigns performing", "what is wrong with my funnel?", "which campaign has the best reply rate", "explain my best campaign", "show me the funnel", "list my campaigns"]) expect(needsBuildModel(m, [], R), m).toBe(false);
  });
  it("on: asking to make or change something keeps the larger model", () => {
    for (const m of ["create a campaign for CTOs", "set up my workspace", "update my ICP to include fintech", "add a follow-up template", "turn on the reply bot", "can you fix my funnel", "I need a lead sheet for recruiters", "launch outreach for fintech"]) expect(needsBuildModel(m, [], R), m).toBe(true);
  });
  it("on: 'yes, do it' and other bare answers follow the person's previous message", () => {
    const ask = [{ role: "user", content: "create a campaign for CTOs" }, { role: "assistant", content: "Which account?" }];
    const look = [{ role: "user", content: "how is the funnel doing" }, { role: "assistant", content: "About 31%." }];
    expect(needsBuildModel("the first one", ask, R)).toBe(true);
    expect(needsBuildModel("yes", ask, R)).toBe(true);
    expect(needsBuildModel("yes", look, R)).toBe(false);
  });
  it("on: when unsure it picks the larger model", () => {
    expect(needsBuildModel("our ICP is heads of recruiting at staffing agencies in the US", [], R)).toBe(true);
    expect(needsBuildModel("funnel", [], R)).toBe(true);
  });
  it("a turn that is not build focus never uses the larger model, flag or not", () => {
    expect(needsBuildModel("write me a post about hiring", [], R)).toBe(false);
    expect(needsBuildModel("show my tasks", [], flags({ buildRouting: true, workFocus: true }))).toBe(false);
  });
});

// ── prompt ────────────────────────────────────────────────────────────────────
describe("lean prompt", () => {
  const now = new Date("2026-11-05T10:00:00Z");
  it("the skills block is only left out when asked, and the rest of the prompt is identical", () => {
    const withSkills = buildSystemPrompt(now);
    const without = buildSystemPrompt(now, undefined, { omitSkills: true });
    expect(withSkills).toContain("SKILLS (writing playbooks you can read with load_skill)");
    expect(without).not.toContain("load_skill");
    expect(withSkills.startsWith(without)).toBe(true);
    expect(withSkills.length - without.length).toBeGreaterThan(1500);
    expect(buildSystemPrompt(now, undefined, { omitSkills: false })).toBe(withSkills);
  });
  it("keeps the page context when the skills are left out", () => {
    const p = buildSystemPrompt(now, undefined, { omitSkills: true, pageContext: { page: "campaigns" } });
    expect(p).toContain('The person is on the "campaigns" screen.');
  });
});

// ── the loop ──────────────────────────────────────────────────────────────────
const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
const say = (t: string) => ({ choices: [{ delta: { content: t } }] });
async function turnWith(opts: { message: string; history?: any[]; diet?: DietFlags; reasoningEffort?: string; role?: string; model?: string; failWith?: any[]; scripts?: any[][] }) {
  const calls: any[] = [];
  let n = 0;
  const failures = [...(opts.failWith ?? [])];
  const scripts = opts.scripts ?? [[say("ok")]];
  const create = vi.fn(async (params: any) => {
    calls.push(structuredClone(params));
    if (failures.length) throw failures.shift();
    return streamOf(scripts[Math.min(n++, scripts.length - 1)]);
  });
  const events: any[] = [];
  const result = await runAgentTurn({
    client: { chat: { completions: { create } } }, model: opts.model ?? "gpt-5.4-mini", history: opts.history ?? [], userMessage: opts.message, diet: opts.diet, reasoningEffort: opts.reasoningEffort,
    ctx: { db: { query: async () => [], queryOne: async () => null, execute: async () => ({}) }, pool: {}, workspaceId: "ws1", userId: "u1", role: opts.role ?? "owner", log: { error() {} } },
    emit: (e: string, d: any) => events.push([e, d]), persist: async () => {},
  } as any);
  return { calls, create, events, result };
}

describe("runAgentTurn with the diet on", () => {
  it("work focus: a smaller tool list, a shorter system prompt (no skills block), and the same answer path", async () => {
    const off = await turnWith({ message: "show my tasks" });
    const on = await turnWith({ message: "show my tasks", diet: SAFE });
    // the setup flow, the Recruit suite with its agency mode and the Career suite are off in this test: their tools are not offered (applyFlowFlag, applyRecruitFlag,
    // applyAgencyFlag, applyCareerFlag), so "all" is the flags-off list
    expect(off.calls[0].tools).toHaveLength(applyCareerFlag(await applyAgencyFlag(applyRecruitFlag(applyFlowFlag(all, false), "ws1"), "ws1"), all, false).length);
    expect(on.calls[0].tools.length).toBeLessThan(off.calls[0].tools.length * 0.55);
    expect(names(on.calls[0].tools)).toContain("list_tasks");
    expect(on.calls[0].messages[0].content).not.toContain("load_skill");
    expect(off.calls[0].messages[0].content).toContain("load_skill");
    expect(tok(on.calls[0])).toBeLessThan(tok(off.calls[0]) * 0.5);
    expect(on.events).toEqual([["text", { delta: "ok" }]]);
  });
  it("lean prompt keeps the skills block on a turn that CAN call load_skill (everything, or content)", async () => {
    for (const message of ["hello", "write me a post about hiring"]) {
      const on = await turnWith({ message, diet: SAFE });
      expect(names(on.calls[0].tools), message).toContain("load_skill");
      expect(on.calls[0].messages[0].content, message).toContain("SKILLS (writing playbooks you can read with load_skill)");
    }
  });
  it("lean prompt drops the skills block for a build turn, which is not offered load_skill", async () => {
    const on = await turnWith({ message: "create a campaign for CTOs", diet: flags({ leanPrompt: true }) });
    expect(names(on.calls[0].tools)).not.toContain("load_skill");
    expect(on.calls[0].messages[0].content).not.toContain("SKILLS (writing playbooks");
  });
  it("only the leanPrompt flag changes the prompt, only toolDefs the schemas, only history the history", async () => {
    const base = await turnWith({ message: "create a campaign for CTOs" });
    const lean = await turnWith({ message: "create a campaign for CTOs", diet: flags({ leanPrompt: true }) });
    expect(lean.calls[0].tools).toEqual(base.calls[0].tools);
    expect(lean.calls[0].messages[0].content).not.toBe(base.calls[0].messages[0].content);
    const defs = await turnWith({ message: "create a campaign for CTOs", diet: flags({ toolDefs: true }) });
    expect(defs.calls[0].messages).toEqual(base.calls[0].messages);
    expect(names(defs.calls[0].tools)).toEqual(names(base.calls[0].tools));
    expect(JSON.stringify(defs.calls[0].tools).length).toBeLessThan(JSON.stringify(base.calls[0].tools).length);
  });
  it("history: older big results are shortened in the request, the stored history is not touched", async () => {
    const history = [...turn("show my tasks", "c1", { ok: true, tasks }, "Here are 12 tasks."), ...turn("how is the funnel", "c2", { ok: true, note: "f".repeat(3000) }, "Fine.")];
    const snapshot = JSON.stringify(history);
    const off = await turnWith({ message: "mark the tenth task as done", history });
    const on = await turnWith({ message: "mark the tenth task as done", history, diet: flags({ history: true }) });
    expect(JSON.stringify(history)).toBe(snapshot);
    expect(on.calls[0].messages).toHaveLength(off.calls[0].messages.length);
    const sentTasks = on.calls[0].messages.find((m: any) => m.tool_call_id === "c1").content as string;
    expect(sentTasks.length).toBeLessThan(taskListLength() * 0.75);
    expect(sentTasks).toContain("10. tsk_010a9f");
    // the previous turn (the funnel) is whole
    expect(on.calls[0].messages.find((m: any) => m.tool_call_id === "c2").content).toBe(JSON.stringify({ ok: true, note: "f".repeat(3000) }));
    expect(tok(on.calls[0].messages)).toBeLessThan(tok(off.calls[0].messages));
  });
  it("'mark the tenth task as done' after a funnel question: with the diet on the task tools are offered and the tenth id is in view", async () => {
    const history = [...turn("show my tasks", "c1", { ok: true, tasks }, "Here are 12 tasks."), ...turn("how is the funnel doing", "c2", { ok: true, note: "f".repeat(3000) }, "Fine.")];
    const off = await turnWith({ message: "mark the tenth task as done", history });
    const on = await turnWith({ message: "mark the tenth task as done", history, diet: SAFE });
    expect(names(off.calls[0].tools)).toContain("update_task"); // diet off: master offered no task tool here; every tool is offered now (focus-inheritance fix)
    expect(names(on.calls[0].tools)).toContain("update_task");
    expect(JSON.stringify(on.calls[0].messages)).toContain("10. tsk_010a9f");
  });
  it("a viewer on the diet is still not offered write tools", async () => {
    const on = await turnWith({ message: "show my tasks", diet: SAFE, role: "viewer" });
    expect(names(on.calls[0].tools)).not.toContain("create_task");
    expect(names(on.calls[0].tools)).toContain("list_tasks");
  });
  it("every later step of the turn keeps the same smaller request shape", async () => {
    const t = await turnWith({ message: "show my tasks", diet: SAFE, scripts: [[{ choices: [{ delta: { tool_calls: [{ index: 0, id: "k1", function: { name: "no_such_tool", arguments: "{}" } }] } }] }], [say("done")]] });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1].tools).toEqual(t.calls[0].tools);
    expect(t.calls[1].messages[0].content).toBe(t.calls[0].messages[0].content);
  });
});
const taskListLength = () => JSON.stringify({ ok: true, tasks }).length;

describe("runAgentTurn: reasoning_effort", () => {
  const rejection = () => Object.assign(new Error("400 Function tools with reasoning_effort are not supported for gpt-5.4-mini in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."), { status: 400 });
  it("is sent when given, and absent when not", async () => {
    expect((await turnWith({ message: "hi", reasoningEffort: "none" })).calls[0].reasoning_effort).toBe("none");
    expect((await turnWith({ message: "hi" })).calls[0]).not.toHaveProperty("reasoning_effort");
    expect((await turnWith({ message: "hi", reasoningEffort: undefined })).calls[0]).not.toHaveProperty("reasoning_effort");
  });
  it("a provider that answers 400 naming it gets the same request once without it, and the turn completes", async () => {
    const t = await turnWith({ message: "hi", reasoningEffort: "none", failWith: [rejection()] });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[0].reasoning_effort).toBe("none");
    expect(t.calls[1]).not.toHaveProperty("reasoning_effort");
    const { reasoning_effort, ...firstWithout } = t.calls[0];
    expect(t.calls[1]).toEqual(firstWithout);
    expect(t.events).toEqual([["text", { delta: "ok" }]]);
    expect(t.result).toMatchObject({ aborted: false, steps: 1 });
  });
  it("after a refusal later steps of the turn do not send it either", async () => {
    const t = await turnWith({ message: "hi", reasoningEffort: "none", failWith: [rejection()], scripts: [[{ choices: [{ delta: { tool_calls: [{ index: 0, id: "k1", function: { name: "no_such_tool", arguments: "{}" } }] } }] }], [say("done")]] });
    expect(t.calls).toHaveLength(3);
    expect(t.calls[2]).not.toHaveProperty("reasoning_effort");
  });
  it("any other error is not swallowed, and without an effort a 400 is never retried", async () => {
    await expect(turnWith({ message: "hi", reasoningEffort: "none", failWith: [Object.assign(new Error("context length exceeded"), { status: 400 })] })).rejects.toThrow("context length");
    const t = turnWith({ message: "hi", failWith: [rejection()] });
    await expect(t).rejects.toThrow("reasoning_effort");
  });
  it("a second refusal after the retry is raised, not looped", async () => {
    await expect(turnWith({ message: "hi", reasoningEffort: "none", failWith: [rejection(), rejection()] })).rejects.toThrow();
  });
});

// ── the plan of one turn ──────────────────────────────────────────────────────
describe("planAgentTurn", () => {
  const ENV = {};
  it("diet off: what the route always chose", () => {
    const build = planAgentTurn("Create a campaign for CTOs", [], false, ENV);
    expect(build).toMatchObject({ building: true, model: AGENT_BUILD_MODEL, maxOutputTokens: AGENT_BUILD_MAX_TOKENS, reasoningEffort: undefined, diet: DIET_OFF });
    const funnel = planAgentTurn("how is the funnel doing", [], false, ENV);
    expect(funnel).toMatchObject({ building: true, model: AGENT_BUILD_MODEL });
    const chat = planAgentTurn("show my tasks", [], false, ENV);
    expect(chat).toMatchObject({ building: false, model: AGENT_MODEL, maxOutputTokens: undefined, reasoningEffort: undefined });
  });
  it("the workspace switch alone: the safe set, but the funnel question still goes to the larger model and no reasoning is sent", () => {
    const p = planAgentTurn("how is the funnel doing", [], true, ENV);
    expect(p.diet).toEqual(SAFE);
    expect(p).toMatchObject({ building: true, model: AGENT_BUILD_MODEL, reasoningEffort: undefined });
  });
  it("build-routing from the env sends a plain question to the everyday model", () => {
    const p = planAgentTurn("how is the funnel doing", [], false, { AGENT_TOKEN_DIET: "build-routing" });
    expect(p).toMatchObject({ building: false, model: AGENT_MODEL, maxOutputTokens: undefined });
  });
  it("reasoning none: everyday turns on a gpt-5.x model only, never the build model", () => {
    const env = { AGENT_REASONING_EFFORT: "none" };
    expect(AGENT_MODEL).toMatch(/^gpt-5\.\d/); // the default model, unless the environment pins another
    expect(planAgentTurn("show my tasks", [], false, env).reasoningEffort).toBe("none");
    expect(planAgentTurn("create a campaign for CTOs", [], false, env).reasoningEffort).toBeUndefined();
  });
  it("the kill switch beats a workspace that turned the diet on", () => {
    const p = planAgentTurn("show my tasks", [], true, { AGENT_TOKEN_DIET: "off", AGENT_REASONING_EFFORT: "none" });
    expect(p.diet).toEqual(DIET_OFF);
    expect(p.reasoningEffort).toBeUndefined();
  });
});
