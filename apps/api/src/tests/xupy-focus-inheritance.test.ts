import { describe, expect, it } from "vitest";
import { TOOL_DEFS } from "../services/agent/tools.js";
import { filterToolDefsForRole } from "../services/agent/suite/index.js";
import { focusOf, focusTools, needsBuildModel } from "../services/agent/tool-focus.js";
import { DIET_OFF, type DietFlags } from "../services/agent/token-diet.js";

const all = filterToolDefsForRole(TOOL_DEFS as any[], "owner");
const names = (tools: any[]) => tools.map((t) => t.function.name as string);
const flags = (over: Partial<DietFlags> = {}): DietFlags => ({ ...DIET_OFF, ...over });
const W = flags({ workFocus: true });

// one stored turn: the person's message, the assistant's tool calls, the tool results and the final answer (the shape the chat route stores)
const turn = (user: string, ...tools: string[]) => [
  { role: "user", content: user },
  ...(tools.length ? [{ role: "assistant", content: null, tool_calls: tools.map((name, i) => ({ id: `c${i}`, type: "function", function: { name, arguments: "{}" } })) }, ...tools.map((_, i) => ({ role: "tool", tool_call_id: `c${i}`, content: "{}" }))] : []),
  { role: "assistant", content: "Done." },
];

describe("an inherited focus must offer the tools the conversation just used", () => {
  it("diet off: 'mark the tenth task as done' right after a funnel question is offered the task tools", () => {
    const history = turn("how is the funnel doing", "get_funnel");
    expect(focusOf("mark the tenth task as done", history)).toBe("all");
    expect(names(focusTools(all, "mark the tenth task as done", history))).toContain("update_task");
  });
  it("diet on: the same message still has its own work focus", () => {
    expect(focusOf("mark the tenth task as done", turn("how is the funnel doing", "get_funnel"), W)).toBe("work");
  });
  it("diet on: 'mark the tenth one as done' (no word 'task') after tasks and then a funnel question is not stuck on the funnel's focus", () => {
    const history = [...turn("show my tasks", "list_tasks"), ...turn("how is the funnel doing", "get_funnel")];
    expect(focusOf("mark the tenth one as done", history, W)).toBe("all");
    expect(names(focusTools(all, "mark the tenth one as done", history, W))).toContain("update_task");
  });
  it("diet off: the same, a funnel question that came after the task list", () => {
    const history = [...turn("show my tasks", "list_tasks"), ...turn("how is the funnel doing", "get_funnel")];
    expect(focusOf("mark the tenth one as done", history)).toBe("all");
  });
  it("a build conversation whose last turn used a tool outside the build set does not inherit build", () => {
    const history = turn("set up my workspace", "get_setup", "list_tasks");
    expect(focusOf("yes, do it", history)).toBe("all");
    expect(focusOf("yes, do it", history, W)).toBe("all");
  });
  it("a message that names tasks, deals or the inbox does not inherit a build or content focus (diet off and on)", () => {
    for (const m of ["close the Acme deal", "reply to the inbox message from Anna", "create a task to call Dana"]) {
      expect(focusOf(m, turn("write me a post about hiring", "create_post")), m).not.toBe("content");
      expect(focusOf(m, turn("how is the funnel doing", "get_funnel")), m).not.toBe("build");
      expect(focusOf(m, turn("how is the funnel doing", "get_funnel"), W), m).not.toBe("build");
    }
  });
  it("content: a bare follow-up whose last turn used a work tool does not inherit content", () => {
    expect(focusOf("yes", turn("write me a post about hiring", "search_crm"))).toBe("all");
  });
  it("the build routing does not send such a turn to the larger model", () => {
    const history = turn("how is the funnel doing", "get_funnel");
    expect(needsBuildModel("mark the tenth task as done", history)).toBe(false);
    expect(needsBuildModel("mark the tenth task as done", history, flags({ buildRouting: true, workFocus: true }))).toBe(false);
  });
});

describe("documented behaviour that must stay", () => {
  it("'yes, do it' after a build proposal still inherits build, in both modes", () => {
    const history = turn("set up my workspace", "get_setup", "propose_plan");
    expect(focusOf("yes, do it", history)).toBe("build");
    expect(focusOf("yes, do it", history, W)).toBe("build");
    expect(names(focusTools(all, "yes, do it", history))).toContain("propose_plan");
  });
  it("a short answer after a build question with no tool calls still inherits build", () => {
    const history = [{ role: "user", content: "Create a campaign for CTOs" }, { role: "assistant", content: "Which account?" }];
    expect(focusOf("the first one, yes do it", history)).toBe("build");
  });
  it("a bare follow-up after a task list still inherits work when work focus is on", () => {
    expect(focusOf("mark the tenth one as done", turn("show my tasks", "list_tasks"), W)).toBe("work");
    expect(focusOf("yes, do it", turn("show my tasks", "list_tasks", "search_crm"), W)).toBe("work");
  });
  it("a content follow-up that used content tools still inherits content", () => {
    expect(focusOf("yes", turn("write me a post about hiring", "list_post_options", "create_post"))).toBe("content");
  });
  it("tools every focus offers (get_setup, search_workspace, ...) never break an inheritance", () => {
    expect(focusOf("yes", turn("set up my workspace", "get_setup", "search_workspace", "list_alerts"))).toBe("build");
  });
  it("this message's own focus still wins", () => {
    expect(focusOf("now write me a post", turn("Create a campaign", "list_tasks"))).toBe("content");
  });
  it("no history, empty history and a history with no user message give all", () => {
    expect(focusOf("yes", [])).toBe("all");
    expect(focusOf("yes", [{ role: "assistant", content: "hi" }])).toBe("all");
  });
});
