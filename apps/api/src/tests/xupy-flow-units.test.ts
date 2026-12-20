/**
 * Unit tests for the Pluto campaign setup flow (feature flag XUPY_SETUP_FLOW): the flag, the tool list with the flag off and on, the setup gate, the loop
 * guard, the pure follow-up functions (AI mode, mandatory goal), the typed UI blocks, the validated answers and the shape of every new tool.
 * No database, no model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => null) }));

import { TOOL_DEFS } from "../services/agent/tools.js";
import { SUITE_TOOLS, SUITE_TOOL_DEFS, filterToolDefsForRole } from "../services/agent/suite/index.js";
import { COPILOT_FLOW_TOOLS } from "../services/agent/suite/tools-copilot-flow.js";
import { schemaKeys } from "../services/agent/suite/kit.js";
import { findForbiddenTools } from "../services/copilot/guard.js";
import { PLAN_STEP_TOOLS } from "../services/copilot/plans.service.js";
import {
    FLOW_TOOL_NAMES, FLOW_TOOL_SET, FOLLOW_UP_AI_KEYS, GATED_CREATE_TOOLS, RepeatGuard, applyFlowFlag, callKey, isChoiceAnswer, isSetupRequest, repeatedResult, setupFlowEnabled, setupGate,
} from "../services/agent/setup-flow.js";
import { focusTools } from "../services/agent/tool-focus.js";
import {
    GOAL_DUPLICATE, GOAL_EMPTY, GOAL_TOO_LONG, GOAL_TOO_VAGUE, StepProblem, aiStepLines, distinctGoalsProblem, goalProblem, indexOfPosition, viewStep, withAiMode, withFixedText, withGoal,
} from "../services/agent/suite/follow-up-ai.js";
import { deriveUiBlock, questionBlock, quietBlock, uiBlockSchema } from "../services/agent/ui-blocks.js";
import { ChoiceError, icpChoiceLine, resolveAnswers } from "../services/agent/answers.js";
import { buildSystemPrompt } from "../services/agent/prompt.js";
import { AI_GOAL_MAX } from "../lib/sop-follow-up.js";

const nameOf = (d: any) => d.function.name as string;

beforeEach(() => { delete process.env.XUPY_SETUP_FLOW; });
afterEach(() => { delete process.env.XUPY_SETUP_FLOW; });

describe("the feature flag", () => {
    it("is off unless XUPY_SETUP_FLOW is 1, true, on or yes", () => {
        expect(setupFlowEnabled({})).toBe(false);
        for (const v of ["", "0", "false", "off", "no", "2", "enabled"]) expect(setupFlowEnabled({ XUPY_SETUP_FLOW: v }), v).toBe(false);
        for (const v of ["1", "true", "TRUE", "on", "Yes", " 1 "]) expect(setupFlowEnabled({ XUPY_SETUP_FLOW: v }), v).toBe(true);
        process.env.XUPY_SETUP_FLOW = "1";
        expect(setupFlowEnabled()).toBe(true);
    });
    it("with the flag OFF the model is offered exactly the tools of before: none of the new ones, and no AI keys in the follow-up schema", () => {
        const off = applyFlowFlag(TOOL_DEFS as any[], false);
        const names = off.map(nameOf);
        for (const n of FLOW_TOOL_NAMES) expect(names, n).not.toContain(n);
        expect(names.length).toBe((TOOL_DEFS as any[]).length - FLOW_TOOL_NAMES.length);
        for (const toolName of ["create_campaign_draft", "update_campaign"]) {
            const item = off.find((d) => nameOf(d) === toolName).function.parameters.properties.follow_ups.items;
            expect(Object.keys(item.properties).sort(), toolName).toEqual(["delay_days", "delay_hours", "message"]);
            expect(item.additionalProperties).toBe(false);
        }
    });
    it("with the flag OFF the system prompt has no setup flow section; with it ON it does", () => {
        expect(buildSystemPrompt(new Date("2026-01-01"))).not.toContain("CAMPAIGN SETUP FLOW");
        const on = buildSystemPrompt(new Date("2026-01-01"), undefined, { setupFlow: true });
        expect(on).toContain("CAMPAIGN SETUP FLOW");
        expect(on).toContain("PLUTO FOLLOW-UPS");
        expect(on).not.toMatch(/\u2014/); // no em dash in anything the model is told to imitate
    });
    it("with the flag ON the whole list is offered and the follow-up schema has the AI keys with goal described as mandatory", () => {
        const on = applyFlowFlag(TOOL_DEFS as any[], true);
        expect(on.length).toBe((TOOL_DEFS as any[]).length);
        const item = on.find((d) => nameOf(d) === "create_campaign_draft").function.parameters.properties.follow_ups.items;
        expect(Object.keys(item.properties)).toEqual(expect.arrayContaining([...FOLLOW_UP_AI_KEYS]));
        expect(item.properties.ai_goal.description).toMatch(/REQUIRED when mode is ai_sop/);
    });
    it("every new tool is in the build focus set, so a campaign request is offered all of them", () => {
        const offered = focusTools(applyFlowFlag(TOOL_DEFS as any[], true), "set up the campaign for my follow-ups", []).map(nameOf);
        for (const n of FLOW_TOOL_NAMES) expect(offered, n).toContain(n);
    });
});

describe("the new tools", () => {
    it("FLOW_TOOL_NAMES lists exactly the tools of the flow file, each once, each registered", () => {
        expect([...FLOW_TOOL_NAMES].sort()).toEqual(COPILOT_FLOW_TOOLS.map((t) => t.name).sort());
        expect(new Set(FLOW_TOOL_NAMES).size).toBe(FLOW_TOOL_NAMES.length);
        for (const t of COPILOT_FLOW_TOOLS) expect(SUITE_TOOLS).toContain(t);
    });
    it("none is a forbidden capability (send, start, pause, delete, limit ...) and none can be a plan step", () => {
        expect(findForbiddenTools(COPILOT_FLOW_TOOLS.map((t) => t.name))).toEqual([]);
        for (const t of COPILOT_FLOW_TOOLS) {
            expect(t.plan, t.name).toBeUndefined();
            expect(PLAN_STEP_TOOLS as readonly string[]).not.toContain(t.name);
        }
    });
    it("reads are T0 and open to viewers; every write is member or higher and waits for a Confirm card under its rules", () => {
        const reads = ["discover_setup", "ask_choice", "list_lead_sheets", "list_templates", "list_follow_up_sops", "get_campaign_definition", "list_follow_ups"];
        for (const n of reads) {
            const t = COPILOT_FLOW_TOOLS.find((x) => x.name === n)!;
            expect([t.tier, t.effect, t.minRole], n).toEqual(["T0", "read", "viewer"]);
            expect(t.confirm, n).toBeUndefined();
        }
        for (const t of COPILOT_FLOW_TOOLS.filter((x) => !reads.includes(x.name))) {
            expect(t.minRole, t.name).toBe("member");
            expect(t.confirm, `${t.name} has a confirm rule`).toBeTypeOf("function");
            expect(t.preflight, `${t.name} describes itself before it runs`).toBeTypeOf("function");
            expect(["internal_write", "draft"]).toContain(t.effect);
        }
        // changing how a follow-up is WRITTEN always shows the card, whatever the autonomy setting
        for (const n of ["use_ai_for_follow_up", "edit_follow_up_goal", "use_fixed_follow_up"]) {
            expect(COPILOT_FLOW_TOOLS.find((x) => x.name === n)!.confirm!({} as any, {} as any), n).toMatch(/needs your confirmation/);
        }
    });
    it("a viewer is offered the reads and none of the writes", () => {
        const offered = filterToolDefsForRole(SUITE_TOOL_DEFS as any[], "viewer").map(nameOf);
        for (const t of COPILOT_FLOW_TOOLS) expect(offered.includes(t.name), t.name).toBe(t.minRole === "viewer");
    });
    it("no schema has a workspace, user, org or status key, and the AI tools require a goal", () => {
        const forbidden = /^(workspace_?id|org_?id|tenant_?id|user_?id|caller.*|status|enabled|started|autopilot)$/i;
        for (const d of SUITE_TOOL_DEFS.filter((x) => FLOW_TOOL_SET.has(nameOf(x)))) {
            for (const k of schemaKeys(d.function.parameters)) expect(forbidden.test(k), `${nameOf(d)}.${k}`).toBe(false);
        }
        for (const n of ["use_ai_for_follow_up", "edit_follow_up_goal"]) {
            const params: any = SUITE_TOOL_DEFS.find((d) => nameOf(d) === n)!.function.parameters;
            expect(params.required, n).toContain("goal");
            expect(params.properties.goal.minLength, n).toBe(1);
            expect(params.properties.goal.maxLength, n).toBe(AI_GOAL_MAX);
        }
    });
    it("the gated creation tools exist and are exactly the ones that create a sheet, a campaign or a plan", () => {
        const names = SUITE_TOOLS.map((t) => t.name);
        for (const n of GATED_CREATE_TOOLS) expect(names, n).toContain(n);
        expect([...GATED_CREATE_TOOLS].sort()).toEqual(["create_campaign_draft", "create_campaign_funnel", "create_lead_sheet", "plan_outreach_in_a_box", "propose_plan"]);
    });
});

describe("'set up the campaign' must ask before it creates", () => {
    const vague = ["set up the campaign", "Set up a campaign for CFOs in Berlin", "setup campaign", "set me up with outreach", "make me a campaign", "create a campaign", "Can you build a campaign for recruiters?", "launch outreach for founders", "set up the campaign please", "set-up the campaign"];
    const notSetup = ["how is my campaign doing?", "pause the campaign", "list my campaigns", "what is a campaign?", "write a post about campaigns that failed", "show me my lead sheets", "start the campaign", "use the write with AI SOP mode"];
    it("recognises vague setup requests", () => {
        for (const m of vague) expect(isSetupRequest(m), m).toBe(true);
    });
    it("does not trigger on questions, reads or requests to start", () => {
        for (const m of notSetup) expect(isSetupRequest(m), m).toBe(false);
    });
    it("gates a vague request, with a reason that tells the model what to do", () => {
        const g = setupGate("set up the campaign", [], ["Heads of Recruiting DE"]);
        expect(g.gated).toBe(true);
        expect(g.reason).toMatch(/discover_setup/);
        expect(g.reason).toMatch(/ask_choice/);
    });
    it("does not gate when the message names an existing campaign or lead sheet (any case)", () => {
        expect(setupGate("set up the campaign Recruiters DE with AI follow-ups", [], ["Recruiters DE"]).gated).toBe(false);
        expect(setupGate("set up a campaign using the lead sheet heads of recruiting de", [], ["Heads of Recruiting DE"]).gated).toBe(false);
        expect(setupGate("set up a campaign for Q4", [], ["Q4"]).gated, "a name shorter than 3 characters is not a name").toBe(true);
    });
    it("does not gate when the person says plainly that both are new", () => {
        expect(setupGate("create a new campaign called Founders EU with a new lead sheet for founders", [], []).gated).toBe(false);
        expect(setupGate("create a new campaign for founders", [], []).gated, "only the campaign is new").toBe(true);
    });
    it("opens once the person has answered a question card, and never gates the answer itself", () => {
        const answer = "My answers:\n- Campaign: create a new campaign\n- Lead sheet: build a new one from my ICP";
        expect(isChoiceAnswer(answer)).toBe(true);
        expect(setupGate("set up the campaign", [{ role: "user", content: answer }], []).gated).toBe(false);
        expect(setupGate(answer, [], []).gated).toBe(false);
        expect(isChoiceAnswer("my answers: x")).toBe(false);
        expect(isChoiceAnswer(undefined)).toBe(false);
    });
});

describe("the loop guard", () => {
    it("treats the same arguments in another key order, with spaces, or as an object as one call", () => {
        expect(callKey("list_docs", '{"a":1,"b":{"y":2,"x":1}}')).toBe(callKey("list_docs", ' { "b": {"x":1, "y":2}, "a": 1 } '));
        expect(callKey("list_docs", "")).toBe(callKey("list_docs", "{}"));
        expect(callKey("list_docs", { limit: 5 })).toBe(callKey("list_docs", '{"limit":5}'));
        expect(callKey("list_docs", '{"limit":5}')).not.toBe(callKey("list_docs", '{"limit":6}'));
        expect(callKey("list_docs", "{}")).not.toBe(callKey("list_posts", "{}"));
        expect(callKey("x", "not json")).toBe("x:\"not json\"");
    });
    it("a first call is new, a repeat is counted, and from the second repeat the note says to answer", () => {
        const g = new RepeatGuard();
        expect(g.repeat("t", "{}")).toBeNull();
        g.remember("t", "{}", { result: { ok: true, count: 0 } });
        const one = g.repeat("t", "{}")!;
        expect(one.repeats).toBe(1);
        expect(repeatedResult(one.out.result, one.repeats)).toMatchObject({ ok: true, count: 0, repeated_call: true });
        expect(repeatedResult(one.out.result, 1).note).not.toMatch(/Answer the person now/);
        const two = g.repeat("t", "{}")!;
        expect(two.repeats).toBe(2);
        expect(repeatedResult(two.out.result, 2).note).toMatch(/Answer the person now/);
        expect(g.repeat("t", '{"x":1}')).toBeNull();
    });
    it("a result that is not an object is wrapped, not lost", () => {
        expect(repeatedResult("text", 1)).toMatchObject({ value: "text", repeated_call: true });
    });
});

describe("follow-up goals (mandatory for an AI step)", () => {
    it("refuses empty, blank, vague, too long and repeated goals with a message the model can act on", () => {
        expect(goalProblem("")).toBe(GOAL_EMPTY);
        expect(goalProblem("   ")).toBe(GOAL_EMPTY);
        expect(goalProblem(undefined)).toBe(GOAL_EMPTY);
        expect(goalProblem(null)).toBe(GOAL_EMPTY);
        expect(goalProblem(42 as any)).toBe(GOAL_EMPTY);
        expect(goalProblem("Follow up")).toBe(GOAL_TOO_VAGUE);
        expect(goalProblem("x ".repeat(200))).toBe(GOAL_TOO_LONG);
        expect(goalProblem("Ask whether they saw my last note", ["ask  whether they SAW my last note"])).toBe(GOAL_DUPLICATE);
    });
    it("accepts a real goal, exactly at the limit, and the same goal once another step differs", () => {
        expect(goalProblem("Ask whether they saw my last note")).toBeNull();
        const edge = `${"word ".repeat(59)}word`; // 299 chars
        expect(edge.length).toBeLessThanOrEqual(AI_GOAL_MAX);
        expect(goalProblem(edge)).toBeNull();
        expect(goalProblem(`${edge}!`.padEnd(AI_GOAL_MAX, "x"))).toBeNull();
        expect(goalProblem(`${edge}!`.padEnd(AI_GOAL_MAX + 1, "x"))).toBe(GOAL_TOO_LONG);
        expect(goalProblem("Ask whether they saw my last note", ["Offer a short call"])).toBeNull();
    });
    it("the English of every refusal has no em dash and speaks plainly", () => {
        for (const m of [GOAL_EMPTY, GOAL_TOO_VAGUE, GOAL_TOO_LONG, GOAL_DUPLICATE]) expect(m).not.toMatch(/[\u2013\u2014]/);
        expect(GOAL_EMPTY).toBe("Add a goal so the AI knows what this follow-up should do.");
    });
    it("distinctGoalsProblem finds two AI steps with one goal and ignores fixed steps", () => {
        expect(distinctGoalsProblem([{ mode: "ai_sop", ai_goal: "Ask a question" }, { mode: "ai_sop", ai_goal: "ask a  question" }])).toBe(GOAL_DUPLICATE);
        expect(distinctGoalsProblem([{ mode: "ai_sop", ai_goal: "Ask a question" }, { ai_goal: "Ask a question" }, { mode: "ai_sop", ai_goal: "Offer a call" }])).toBeNull();
        expect(distinctGoalsProblem([])).toBeNull();
    });
});

describe("withAiMode, withGoal, withFixedText (pure)", () => {
    const fixed = () => [{ message: "one {{first_name}}", delay: 1, delay_hours: 0, attachments: [{ id: "a" }] }, { message: "two {{first_name}}", delay: 3 }];
    it("switches one step, keeps its text as the fallback, its delay and its other fields, and does not touch the other step or the input", () => {
        const before = fixed();
        const after = withAiMode(before, 1, { goal: "Thank them and ask what they do" }, "linkedin");
        expect(after[0]).toMatchObject({ mode: "ai_sop", ai_goal: "Thank them and ask what they do", message: "one {{first_name}}", delay: 1, attachments: [{ id: "a" }] });
        expect(after[1]).toEqual(before[1]);
        expect(before).toEqual(fixed());
        expect(after[0]).not.toHaveProperty("sop_doc_ids");
        expect(after[0]).not.toHaveProperty("review_before_send");
    });
    it("takes the chosen SOP documents once each, and review_before_send only when true", () => {
        const a = withAiMode(fixed(), 2, { goal: "Offer a short call", sop_doc_ids: ["d1", "d1", "d2"], review_before_send: true }, "linkedin")[1]!;
        expect(a.sop_doc_ids).toEqual(["d1", "d2"]);
        expect(a.review_before_send).toBe(true);
        const b = withAiMode([a], 1, { goal: "Offer a short call", review_before_send: false }, "linkedin")[0]!;
        expect(b).not.toHaveProperty("review_before_send");
        expect(b).not.toHaveProperty("sop_doc_ids");
    });
    it("needs a goal, a fallback text and, for a new step, a delay", () => {
        expect(() => withAiMode(fixed(), 1, { goal: "" }, "linkedin")).toThrow(GOAL_EMPTY);
        expect(() => withAiMode([{ message: "", delay: 1 }], 1, { goal: "Ask what they work on" }, "linkedin")).toThrow(/fallback/);
        expect(() => withAiMode(fixed(), 3, { goal: "Ask what they work on", fallback_message: "three" }, "linkedin")).toThrow(/delay_days/);
        const added = withAiMode(fixed(), 3, { goal: "Close the loop politely", fallback_message: "three {{first_name}}", delay_days: 7 }, "linkedin");
        expect(added).toHaveLength(3);
        expect(added[2]).toMatchObject({ mode: "ai_sop", delay: 7, message: "three {{first_name}}" });
    });
    it("refuses a goal another AI step already has, but lets a step keep its own goal when it is saved again", () => {
        const once = withAiMode(fixed(), 1, { goal: "Thank them and ask what they do" }, "linkedin");
        expect(() => withAiMode(once, 2, { goal: "thank them and ask what they do" }, "linkedin")).toThrow(GOAL_DUPLICATE);
        expect(() => withAiMode(once, 1, { goal: "Thank them and ask what they do", review_before_send: true }, "linkedin")).not.toThrow();
    });
    it("email: the subject is kept as the fallback subject", () => {
        const out = withAiMode([{ subject: "Quick question", message: "mail", delay: 2 }], 1, { goal: "Ask whether the note arrived" }, "email");
        expect(out[0]).toMatchObject({ subject: "Quick question", mode: "ai_sop" });
        expect(withAiMode([{ message: "mail", delay: 2 }], 1, { goal: "Ask whether the note arrived", fallback_subject: "Hello" }, "email")[0]!.subject).toBe("Hello");
        expect(withAiMode([{ message: "mail", delay: 2 }], 1, { goal: "Ask whether the note arrived", fallback_subject: "Hello" }, "linkedin")[0]).not.toHaveProperty("subject");
    });
    it("positions: 1-based, one past the end appends only when allowed, at most ten follow-ups", () => {
        expect(indexOfPosition(fixed(), 2, false)).toBe(1);
        expect(() => indexOfPosition(fixed(), 3, false)).toThrow(StepProblem);
        expect(indexOfPosition(fixed(), 3, true)).toBe(2);
        expect(() => indexOfPosition(fixed(), 4, true)).toThrow(/from 1 to 2/);
        expect(() => indexOfPosition(fixed(), 0, true)).toThrow(/starting at 1/);
        expect(() => indexOfPosition([], 2, true)).toThrow(/no follow-ups yet/);
        const ten = Array.from({ length: 10 }, () => ({ message: "x", delay: 1 }));
        expect(() => indexOfPosition(ten, 11, true)).toThrow(/at most 10/);
    });
    it("withGoal changes only an AI step; a fixed step is pointed to use_ai_for_follow_up", () => {
        const ai = withAiMode(fixed(), 1, { goal: "Thank them and ask what they do" }, "linkedin");
        const out = withGoal(ai, 1, "Ask what they are working on this quarter");
        expect(out[0]!.ai_goal).toBe("Ask what they are working on this quarter");
        expect(out[0]!.message).toBe("one {{first_name}}");
        expect(() => withGoal(ai, 2, "Ask what they are working on this quarter")).toThrow(/use_ai_for_follow_up/);
        expect(() => withGoal(ai, 1, " ")).toThrow(GOAL_EMPTY);
    });
    it("withFixedText drops the AI keys and keeps (or replaces) the text; an already fixed step is refused", () => {
        const ai = withAiMode(fixed(), 1, { goal: "Thank them and ask what they do", sop_doc_ids: ["d1"], review_before_send: true }, "linkedin");
        const back = withFixedText(ai, 1);
        for (const k of FOLLOW_UP_AI_KEYS) expect(back[0], k).not.toHaveProperty(k);
        expect(back[0]).toMatchObject({ message: "one {{first_name}}", delay: 1 });
        expect(withFixedText(ai, 1, "New text for everyone")[0]!.message).toBe("New text for everyone");
        expect(() => withFixedText(fixed(), 1)).toThrow(/already a fixed text/);
        expect(() => withFixedText(ai, 1, "   ")).toThrow(/needs its text/);
    });
    it("viewStep and aiStepLines describe a step for the model and the card", () => {
        const ai = withAiMode(fixed(), 2, { goal: "Offer a short call", review_before_send: true }, "linkedin");
        expect(viewStep(ai[1]!, 1)).toMatchObject({ position: 2, mode: "ai_sop", goal: "Offer a short call", delay_days: 3, review_before_send: true, needs_goal: false });
        expect(viewStep(ai[0]!, 0)).toMatchObject({ mode: "template", goal: null, needs_goal: false });
        expect(viewStep({ mode: "ai_sop", message: "x" }, 0).needs_goal).toBe(true);
        expect(aiStepLines(ai)).toEqual([{ label: "Follow-up 2", value: "Pluto follow-ups. Goal: Offer a short call. Waits for your review before it is sent." }]);
    });
});

describe("typed UI blocks of the flow", () => {
    const opt = (id: string, label: string, extra: any = {}) => ({ id, label, ...extra });
    const q = (n = 2) => ({ topic: "campaign", prompt: "Which campaign?", options: Array.from({ length: n }, (_, i) => opt(`c${i}`, `Campaign ${i}`)) });
    it("a question block passes the schema with 1 to 4 questions of 1 to 6 options, and a bad one is dropped", () => {
        expect(questionBlock({ id: "q1", title: "Before I set this up", questions: [q()] })).not.toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [q(6)] })).not.toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [q(7)] })).toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [] })).toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [q(), q(), q(), q(), q()] })).toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [{ ...q(), topic: "billing" }] })).toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [{ ...q(), html: "<b>x</b>" }] })).toBeNull();
        expect(questionBlock({ id: "q1", title: "T", questions: [{ ...q(0) }] })).toBeNull();
    });
    it("an option carries only an id, text and flags: unknown keys, an over-long id and an over-long label are refused", () => {
        const bad = (o: any) => questionBlock({ id: "q", title: "T", questions: [{ topic: "campaign", prompt: "P", options: [o] }] });
        expect(bad(opt("a", "A", { href: "/x" }))).toBeNull();
        expect(bad(opt("x".repeat(65), "A"))).toBeNull();
        expect(bad(opt("a", "y".repeat(121)))).toBeNull();
        expect(bad(opt("a", "A", { recommended: true, kind: "new", meta: ["one", "two", "three"] }))).not.toBeNull();
        expect(bad(opt("a", "A", { meta: ["1", "2", "3", "4"] }))).toBeNull();
    });
    it("text stays text: markup in a label is kept as plain characters in the data (the browser renders text only)", () => {
        const b = questionBlock({ id: "q", title: "T", questions: [{ topic: "campaign", prompt: "P", options: [opt("a", "<img src=x onerror=alert(1)>")] }] });
        expect(b!.data.kind === "question" && b!.data.questions[0]!.options[0]!.label).toBe("<img src=x onerror=alert(1)>");
    });
    it("a quiet line says what was checked and how much was found", () => {
        expect(quietBlock("list_docs", { count: 0 })).toEqual({ kind: "quiet", text: "Checked your docs: none found" });
        expect(quietBlock("list_docs", { count: 3 })).toEqual({ kind: "quiet", text: "Checked your docs: 3" });
        expect(quietBlock("list_lead_sheets", { total: 4 })).toEqual({ kind: "quiet", text: "Checked your lead sheets: 4" });
        expect(quietBlock("list_follow_up_sops", {})).toEqual({ kind: "quiet", text: "Checked your SOP documents: done" });
        expect(quietBlock("get_something_odd", {})).toEqual({ kind: "quiet", text: "Checked something odd: done" });
        expect(quietBlock("discover_setup", { summary_line: "Looked at your workspace: 1 campaign" })).toEqual({ kind: "quiet", text: "Looked at your workspace: 1 campaign" });
        expect(uiBlockSchema.safeParse(quietBlock("list_docs", { count: 0 })).success).toBe(true);
    });
    it("a read tool with no card is quiet only with the flag on and only for a read; a write or a flag-off turn keeps the old card", () => {
        const off = deriveUiBlock("list_docs", { count: 0, docs: [] }, { title: "List docs" });
        expect(off!.data.kind).toBe("generic");
        const on = deriveUiBlock("list_docs", { count: 0, docs: [] }, { title: "List docs", quiet: true, effect: undefined });
        expect(on!.data.kind).toBe("quiet");
        const write = deriveUiBlock("some_write", { count: 1, name: "x" }, { title: "Some write", quiet: true, effect: "internal_write" });
        expect(write!.data.kind).toBe("generic");
        const read = deriveUiBlock("some_read", { count: 1, name: "x" }, { title: "Some read", quiet: true, effect: "read" });
        expect(read!.data.kind).toBe("quiet");
        // a tool with a real card keeps it
        expect(deriveUiBlock("list_campaigns", { count: 0, campaigns: [] }, { quiet: true, effect: "read" })!.data.kind).toBe("list");
    });
    it("get_campaign_definition and list_follow_ups draw a record and a list with the goal on the row", () => {
        const def = deriveUiBlock("get_campaign_definition", { campaign: { id: "c", name: "Recruiters", status: "draft", href: "/campaigndetails?id=c" }, audience: { name: "Sheet", leads: 5 }, senders: [{ name: "Maya" }], schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC" }, daily_limit: null, linkedin_follow_ups: [{}, {}], email_follow_ups: [], ai_follow_ups: 1 }, {});
        expect(def!.data.kind).toBe("record");
        const list = deriveUiBlock("list_follow_ups", { campaign: { name: "Recruiters", href: "/campaigndetails?id=c" }, count: 2, follow_ups: [{ position: 1, mode: "ai_sop", goal: "Ask what they do", delay_days: 1, text: "x" }, { position: 2, mode: "template", goal: null, delay_days: 3, text: "Hello there" }] }, {});
        expect(list!.data.kind).toBe("list");
        const rows = (list!.data as any).items;
        expect(rows[0].subtitle).toBe("Goal: Ask what they do");
        expect(rows[0].badge.label).toBe("AI");
        expect(rows[1].subtitle).toBe("Hello there");
    });
});

describe("answers to a question card are checked on the server", () => {
    const rows: Record<string, any> = { "camp:c1": { id: "c1", name: "  Recruiters\nDE  " }, "sheet:s1": { id: "s1", name: "Founders" }, "acc:a1": { id: "a1", account_name: "Maya", status: "active" }, "acc:a2": { id: "a2", account_name: "Old", status: "disconnected" } };
    const db: any = {
        query: async () => [],
        queryOne: async (sql: string, p: any[]) => (/FROM campaigns/.test(sql) ? rows[`camp:${p[0]}`] : /FROM lead_sheets/.test(sql) ? rows[`sheet:${p[0]}`] : /FROM linkedin_accounts/.test(sql) && p[2] === "u1" ? rows[`acc:${p[0]}`] : null),
    };
    const who = { workspaceId: "w1", userId: "u1" };
    it("writes the message from the records: names come from the database, one line each", async () => {
        const out = await resolveAnswers(db, who, [{ topic: "campaign", id: "c1" }, { topic: "lead_sheet", id: "s1" }, { topic: "sender", id: "a1" }, { topic: "follow_up_mode", id: "template" }]);
        expect(out.text).toBe('My answers:\n- Campaign: "Recruiters DE" (id c1)\n- Lead sheet: "Founders" (id s1)\n- Sender account: "Maya" (id a1)\n- Follow-ups: Write it myself (fixed text, no mode on any step)');
        expect(out.answers.map((a) => a.label)).toEqual(["Recruiters DE", "Founders", "Maya", "Write it myself (fixed text, no mode on any step)"]);
        expect(isChoiceAnswer(out.text)).toBe(true);
    });
    it("reserved options need no record; 'Something else' needs the person's own words and strips control characters", async () => {
        expect((await resolveAnswers(db, who, [{ topic: "campaign", id: "__new__" }, { topic: "lead_sheet", id: "__icp__" }])).text).toBe(`My answers:\n- Campaign: create a new campaign\n${icpChoiceLine().line}`);
        expect((await resolveAnswers(db, who, [{ topic: "campaign", id: "__other__", other: "the one for\nPortugal\u0000" }])).text).toContain("something else: the one for Portugal");
        await expect(resolveAnswers(db, who, [{ topic: "campaign", id: "__other__", other: "  " }])).rejects.toBeInstanceOf(ChoiceError);
        await expect(resolveAnswers(db, who, [{ topic: "sender", id: "__other__", other: "x" }])).rejects.toBeInstanceOf(ChoiceError);
        const long = await resolveAnswers(db, who, [{ topic: "campaign", id: "__other__", other: "y".repeat(300) }]);
        expect(long.answers[0]!.label.length).toBe(200);
    });
    it("refuses an unknown or foreign record, an inactive account, a repeated topic and a made-up mode", async () => {
        for (const bad of [{ topic: "campaign", id: "nope" }, { topic: "lead_sheet", id: "nope" }, { topic: "sender", id: "nope" }, { topic: "sender", id: "a2" }, { topic: "follow_up_mode", id: "both" }]) {
            await expect(resolveAnswers(db, who, [bad as any]), JSON.stringify(bad)).rejects.toMatchObject({ code: "bad_choice", status: 400 });
        }
        await expect(resolveAnswers(db, who, [{ topic: "campaign", id: "c1" }, { topic: "campaign", id: "__new__" }])).rejects.toBeInstanceOf(ChoiceError);
        await expect(resolveAnswers(db, { workspaceId: "w1", userId: "someone-else" }, [{ topic: "sender", id: "a1" }])).rejects.toBeInstanceOf(ChoiceError);
    });
});
