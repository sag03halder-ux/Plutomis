import { describe, expect, it } from "vitest";
import type { FunnelDefinition, Rule } from "@/lib/api/saved-funnels-api";
import {
  DEFAULT_SAVED_CONTROLS, PRESETS, RULE_SPECS, blankDefinition, describeRule, draftIssues, emptyLookups, emptyStep, newRule, ruleComplete, savedDrillUrl, savedPeriod, stepName, toSavedRequest,
} from "../saved-funnel";

const RULE_TYPES = [
  "lead_status", "connection_state", "replied", "email_present", "company_size", "industry", "campaign", "lead_sheet", "tag", "deal_stage", "deal_status",
  "booking_status", "booking_outcome", "bot_state", "within_days_of_previous",
] as const;
const def = (steps: FunnelDefinition["steps"], extra: Partial<FunnelDefinition> = {}): FunnelDefinition => ({ ...blankDefinition(), steps, ...extra });

describe("rule catalogue", () => {
  it("has a spec and a default rule for every rule type the server knows", () => {
    expect(RULE_SPECS.map((s) => s.type).sort()).toEqual([...RULE_TYPES].sort());
    for (const t of RULE_TYPES) expect(newRule(t).type).toBe(t);
  });
  it("a new rule is complete only when it has a value the server accepts", () => {
    expect(ruleComplete(newRule("replied"))).toBe(true);
    expect(ruleComplete(newRule("lead_status"))).toBe(true);
    expect(ruleComplete(newRule("industry"))).toBe(false);
    expect(ruleComplete(newRule("tag"))).toBe(false);
    expect(ruleComplete({ type: "within_days_of_previous", op: "within", days: 0 })).toBe(false);
    expect(ruleComplete({ type: "within_days_of_previous", op: "within", days: 366 })).toBe(false);
  });
  it("describes rules in plain language", () => {
    const l = emptyLookups();
    l.tags.set("t1", "Warm");
    expect(describeRule({ type: "lead_status", values: ["replied", "messaged"] }, l)).toBe("Lead status is Replied or Messaged");
    expect(describeRule({ type: "company_size", values: ["1-10"], negate: true }, l)).toBe("Company size is not 1-10 employees");
    expect(describeRule({ type: "tag", ids: ["t1", "gone"] }, l)).toBe("Tag on the person is Warm or (removed)");
    expect(describeRule({ type: "industry", op: "contains", values: ["soft"] })).toBe("Industry contains soft");
    expect(describeRule({ type: "within_days_of_previous", op: "within", days: 7 })).toBe("within 7 days of the step before");
    expect(describeRule({ type: "replied", value: false })).toBe("No: has replied");
  });
});

describe("draft checks mirror the server limits", () => {
  const rules = (r: Rule[]) => ({ match: "all" as const, rules: r });
  it("accepts the blank funnel once it has a name", () => {
    expect(draftIssues("", blankDefinition())).toEqual(["Give the funnel a name of at least 2 characters"]);
    expect(draftIssues("Reply rate", blankDefinition())).toEqual([]);
  });
  it("2 to 10 steps, a stage or a rule per step, a name for a stage-less step, the timing rule only between stages", () => {
    expect(draftIssues("ok name", def([emptyStep("replied")]))).toContain("A funnel needs at least 2 steps");
    expect(draftIssues("ok name", def(Array.from({ length: 11 }, () => emptyStep("replied"))))).toContain("A funnel has at most 10 steps");
    expect(draftIssues("ok name", def([emptyStep("added"), emptyStep()]))).toContain("Step 2 needs a stage or at least one rule");
    expect(draftIssues("ok name", def([emptyStep("added"), rules([newRule("replied")])]))).toContain("Name step 2, it has no stage");
    expect(draftIssues("ok name", def([emptyStep("added"), { ...rules([newRule("replied")]), label: "Interested" }]))).toEqual([]);
    const timing = newRule("within_days_of_previous");
    expect(draftIssues("ok name", def([{ stage: "added", ...rules([timing]) }, emptyStep("replied")]))).toContain("Step 1: the timing rule needs a stage here and on the step before");
    expect(draftIssues("ok name", def([emptyStep("added"), { stage: "replied", ...rules([timing]) }]))).toEqual([]);
    expect(draftIssues("ok name", def([emptyStep("added"), { stage: "replied", ...rules([timing, timing]) }]))).toContain("Step 2: use the timing rule once");
    expect(draftIssues("ok name", def([emptyStep("added"), { stage: "replied", ...rules([newRule("tag")]) }]))).toContain('Step 2: finish the rule "Tag on the person"');
    expect(draftIssues("ok name", def([emptyStep("added"), emptyStep("replied")], { scope: { campaign_id: "a", lead_sheet_id: "b" } }))).toContain("Pick a campaign or a lead sheet, not both");
  });
  it("every preset is a valid funnel", () => {
    for (const p of PRESETS) expect(draftIssues(p.name, p.definition()), p.id).toEqual([]);
  });
  it("names a step by its label, its stage or its position", () => {
    expect(stepName({ ...emptyStep("replied"), label: "Answered" }, 0)).toBe("Answered");
    expect(stepName(emptyStep("meeting_booked"), 3)).toBe("Meeting booked");
    expect(stepName(emptyStep(), 4)).toBe("Step 5");
  });
});

describe("running and drilling", () => {
  const d = def([emptyStep("request_sent"), emptyStep("replied")], { period: { kind: "last_days", days: 90 }, anchor: "added_in_period", scope: { campaign_id: "c1" } });
  const now = new Date("2026-11-01T12:00:00Z");
  it("the saved period and scope apply by default, and are written out explicitly", () => {
    const r = toSavedRequest(DEFAULT_SAVED_CONTROLS, d, "Europe/Berlin", now);
    expect(r).toMatchObject({ scope: { campaign_id: "c1" }, tz: "Europe/Berlin", from: "2026-08-04", to: "2026-11-01", anchor: "added_in_period" });
  });
  it("all time really is all time, and a choice of scope replaces the saved one", () => {
    const r = toSavedRequest({ ...DEFAULT_SAVED_CONTROLS, range: "all", sheet: "s9" }, d, "UTC", now);
    expect(r.scope).toEqual({ lead_sheet_id: "s9" });
    expect("from" in r).toBe(false);
    expect(savedPeriod({ range: "7d" }, d, "UTC", now)).toEqual({ from: "2026-10-26", to: "2026-11-01" });
    expect(toSavedRequest({ ...DEFAULT_SAVED_CONTROLS, compare: true, range: "all" }, d, "UTC", now).compare).toBeUndefined();
  });
  it("the drill-down link carries the funnel, the step, the state, the scope and the period", () => {
    const url = new URL(savedDrillUrl({ funnelId: "f1", step: 2, version: 3, state: "waiting", label: "Mine: Replied", campaign: "c1", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin" }), "http://x");
    expect(url.pathname).toBe("/crm/people");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      view: "outreach", campaign: "c1", funnel_id: "f1", step: "2", fv: "3", state: "waiting", fl: "Mine: Replied", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin",
    });
  });
});
