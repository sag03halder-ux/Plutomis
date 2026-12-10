import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normaliseVariables } from "../normalise-variables";
import { parseMessageParts, pillLabel, renderPreviewText, unknownVariables } from "../message-tokens";
import { AI_GOAL_MAX, AI_GOAL_REQUIRED_MESSAGE, goalProblem, stepsNeedingGoal } from "../follow-up-goal";

const server = (f: string) => new URL(`../../../../appwrite-functions/api-server/src/${f}`, import.meta.url);
const cases: { label: string; input: string; expected: string }[] = JSON.parse(readFileSync(server("tests/fixtures/normalise-variables-cases.json"), "utf8"));

describe("normaliseVariables (web copy)", () => {
  it.each(cases.map((c) => [c.label, c.input, c.expected]))("%s", (_l, input, expected) => {
    expect(normaliseVariables(input as string)).toBe(expected);
  });
  it("is the same code as the server's copy (apart from the header comment)", () => {
    const body = (s: string) => s.slice(s.indexOf("/** The spellings"));
    expect(body(readFileSync(new URL("../normalise-variables.ts", import.meta.url), "utf8"))).toBe(body(readFileSync(server("lib/normalise-variables.ts"), "utf8")));
  });
});

describe("parseMessageParts: what the editor draws", () => {
  it("makes a pill of every spelling AI writes, after normalising", () => {
    const parts = parseMessageParts("Hi {{ first_name }}, {company} and {{your_name}}");
    expect(parts.filter((p) => p.type === "var").map((p: any) => p.tag)).toEqual(["first_name", "company", "Sender Full Name"]);
  });
  it("keeps the text between pills and puts AI tags in their own part", () => {
    const parts = parseMessageParts("A {{first_name}} B {{AI:x:say hi}} C");
    expect(parts.map((p) => p.type)).toEqual(["text", "var", "text", "ai", "text"]);
    expect((parts[3] as any)).toMatchObject({ id: "x", prompt: "say hi" });
    expect(parts.map((p: any) => p.text ?? "").join("")).toBe("A  B  C");
  });
  it("shows an unknown variable as an invalid pill instead of dropping or sending it", () => {
    const parts = parseMessageParts("Hi {{nickname}}");
    expect(parts[1]).toMatchObject({ type: "var", tag: "nickname", valid: false });
  });
  it("a known variable is valid", () => {
    expect(parseMessageParts("{{first_name}}")[0]).toMatchObject({ type: "var", valid: true });
    expect(parseMessageParts("{{Lead First Name}}")[0]).toMatchObject({ type: "var", valid: true });
  });
  it("plain text and empty text", () => {
    expect(parseMessageParts("hello")).toEqual([{ type: "text", text: "hello" }]);
    expect(parseMessageParts("")).toEqual([]);
  });
  it("round trips: joining the pieces gives back the normalised text", () => {
    const t = "Hi { firstName }, {{AI:a:b}} at {{Company}} {{nickname}}";
    const joined = parseMessageParts(t).map((p: any) => (p.type === "text" ? p.text : p.type === "var" ? `{{${p.tag}}}` : `{{AI:${p.id}:${p.prompt}}}`)).join("");
    expect(joined).toBe(normaliseVariables(t));
  });
});

describe("pillLabel", () => {
  it("uses the picker's names for the short variables and the tag itself for the rest", () => {
    expect(pillLabel("first_name")).toBe("First name");
    expect(pillLabel("Lead First Name")).toBe("Lead First Name");
    expect(pillLabel("Sender Full Name")).toBe("Your full name");
    expect(pillLabel("nickname")).toBe("nickname");
  });
});

describe("unknownVariables", () => {
  it("lists variables nobody knows, once each, and ignores AI tags and known ones", () => {
    expect(unknownVariables("{{first_name}} {{nickname}} {{nickname}} {{ foo }} {{AI:a:b}} {{Lead First Name}}")).toEqual(["{{nickname}}", "{{foo}}"]);
  });
  it("sees through spelling variants", () => expect(unknownVariables("{ firstName } {{ your_name }}")).toEqual([]));
});

describe("preview and send fill in the same variables", () => {
  const lead = { firstName: "Esha", lastName: "Shah", fullName: "Esha Shah", company: "Acme", headline: "Founder at Acme", occupation: "Founder", location: "Pune" };
  const sender = { firstName: "Sam", fullName: "Sam Lee", company: "Growco" };
  it.each([
    ["Hi {{ first_name }}!", "Hi Esha!"],
    ["{firstName}/{{First Name}}/{{FIRST_NAME}}", "Esha/Esha/Esha"],
    ["from {{Lead Location}}", "from Pune"],
    ["{{your_name}} of {{your_company}}", "Sam Lee of Growco"],
    ["{{job_title}}", "Founder"],
    ["Hi {{nickname}}", "Hi {{nickname}}"],
    ["{{AI:x:one line}} {{ company }}", "{{AI:x:one line}} Acme"],
  ])("%s", (text, out) => {
    expect(renderPreviewText(text, lead, sender)).toBe(out);
  });
});

describe("follow-up goal rule (web copy of the server rule)", () => {
  it("uses the server's wording", () => expect(AI_GOAL_REQUIRED_MESSAGE).toBe("Add a goal so the AI knows what this follow-up should do."));
  it("the server file carries the same sentence and limit", () => {
    const f = readFileSync(server("lib/sop-follow-up.ts"), "utf8");
    expect(f).toContain(`"${AI_GOAL_REQUIRED_MESSAGE}"`);
    expect(f).toContain(`AI_GOAL_MAX = ${AI_GOAL_MAX}`);
  });
  it("only an AI step needs a goal, trimmed and non-empty", () => {
    expect(goalProblem({ message: "x" })).toBeNull();
    expect(goalProblem({ mode: "ai_sop", ai_goal: " ask " })).toBeNull();
    expect(goalProblem({ mode: "ai_sop", ai_goal: "   " })).toBe(AI_GOAL_REQUIRED_MESSAGE);
    expect(goalProblem({ mode: "ai_sop" })).toBe(AI_GOAL_REQUIRED_MESSAGE);
    expect(goalProblem({ mode: "ai_sop", ai_goal: "x".repeat(AI_GOAL_MAX + 1) })).toMatch(/at most 300/);
  });
  it("stepsNeedingGoal lists 0-based indexes", () => {
    expect(stepsNeedingGoal([{ mode: "ai_sop" }, { message: "a" }, { mode: "ai_sop", ai_goal: "g" }, { mode: "ai_sop", ai_goal: "" }])).toEqual([0, 3]);
    expect(stepsNeedingGoal(undefined)).toEqual([]);
  });
});
