import { describe, expect, it } from "vitest";
import { ApiError } from "../api/http";
import type { BotSettings, Effective } from "../api/bot-api";
import {
  AUTONOMY_INFO, autonomyChoices, chipFor, countChanges, defaultWorkingHours, describeHours, diffPatch, isOverridden, matchLabel, summarizeEffective, violationsByField,
} from "../bot";

const settings = (over: Partial<BotSettings> = {}): BotSettings => ({
  mode: "inherit", autonomy_level: null, autonomy_ceiling: null, persona: null, instructions: null, goal: null, tone: null, languages: null, working_hours: null,
  reply_delay_min_minutes: null, reply_delay_max_minutes: null, max_turns: null, caps: null, qualification_questions: null, qualification_mode: null,
  banned_topics: null, handoff_rules: null, disclosure_text: null, disclosure_mode: null, persona_mode: null, meeting_type_ids: null, pricing_policy: null, knowledge_mode: null, scheduling: null, ...over,
});

describe("chipFor", () => {
  it("says where the value comes from, always with text", () => {
    expect(chipFor({ source: "inherited" })).toMatchObject({ kind: "inherited", label: "Inherited from workspace", limited: false });
    expect(chipFor({ source: "overridden" })).toMatchObject({ kind: "overridden", label: "Overridden" });
    expect(chipFor({ source: "locked" })).toMatchObject({ kind: "locked", label: "Locked" });
    expect(chipFor({ source: "overridden", origin: "legacy" })).toMatchObject({ kind: "legacy", label: "From legacy settings" });
  });
  it("flags a looser request that the workspace limit overrode", () => {
    const c = chipFor({ source: "inherited", limited: true });
    expect(c.kind).toBe("inherited");
    expect(c.limited).toBe(true);
    expect(c.hint).toContain("workspace limit applies");
  });
  it("falls back to inherited while the effective config is loading", () => {
    expect(chipFor(undefined).label).toBe("Inherited from workspace");
    expect(chipFor(null).kind).toBe("inherited");
  });
  it("never uses an em dash", () => {
    for (const r of [{ source: "inherited" }, { source: "overridden" }, { source: "locked" }, { source: "inherited", limited: true }] as const) {
      const c = chipFor(r);
      expect(c.label + c.hint).not.toContain("—");
    }
  });
  it("isOverridden treats null and undefined as inherited, but not empty values", () => {
    expect(isOverridden(null)).toBe(false);
    expect(isOverridden(undefined)).toBe(false);
    expect(isOverridden("")).toBe(true);
    expect(isOverridden([])).toBe(true);
    expect(isOverridden(0)).toBe(true);
  });
});

describe("autonomyChoices", () => {
  const note = "Coming soon.";
  const pick = (ceiling: "off" | "suggest" | "assist" | "autopilot", canEdit = true, canRaiseCeiling = false, selectable: ("off" | "suggest" | "assist" | "autopilot")[] = ["off", "suggest", "assist", "autopilot"]) =>
    Object.fromEntries(autonomyChoices({ ceiling, selectable, canEdit, autopilotNote: note, canRaiseCeiling }).map((c) => [c.value, c]));
  it("for someone who is not the owner, a level above the ceiling is disabled and says only the owner can turn it on", () => {
    const c = pick("suggest");
    expect(c.off!.disabled).toBe(false);
    expect(c.suggest!.disabled).toBe(false);
    expect(c.assist!.disabled).toBe(true);
    expect(c.assist!.reason).toBe("Only the workspace owner can turn this on.");
  });
  it("the owner can choose any level: choosing above the ceiling raises it, nothing is locked", () => {
    const c = pick("suggest", true, true);
    expect(Object.values(c).every((x) => !x.disabled && x.reason === null)).toBe(true);
  });
  it("Assist and Autopilot are never locked behind a test", () => {
    const c = pick("autopilot");
    expect(c.assist!.disabled).toBe(false);
    expect(c.autopilot!.disabled).toBe(false);
    for (const x of Object.values(c)) expect(`${x.summary} ${x.reason ?? ""}`).not.toMatch(/test|gate|publish/i);
  });
  it("Autopilot without its engine: one quiet line", () => {
    const c = pick("autopilot", true, true, ["off", "suggest", "assist"]);
    expect(c.autopilot!.disabled).toBe(true);
    expect(c.autopilot!.reason).toBe(note);
  });
  it("disables everything for a person who cannot edit", () => {
    expect(Object.values(pick("assist", false)).every((c) => c.disabled)).toBe(true);
  });
  it("lists the four levels in order with plain summaries", () => {
    expect(autonomyChoices({ ceiling: "assist", selectable: [], canEdit: true, autopilotNote: note }).map((c) => c.value)).toEqual(["off", "suggest", "assist", "autopilot"]);
    expect(AUTONOMY_INFO.suggest.summary).toContain("approves");
  });
});

describe("draft diffs", () => {
  it("returns only changed fields, and null resets a campaign field", () => {
    const saved = settings({ persona: "A", max_turns: 5, banned_topics: ["x"] });
    const draft = settings({ persona: "A", max_turns: null, banned_topics: ["x", "y"], goal: "qualify" });
    expect(diffPatch(saved, draft)).toEqual({ max_turns: null, banned_topics: ["x", "y"], goal: "qualify" });
    expect(countChanges(saved, draft)).toBe(3);
    expect(countChanges(saved, saved)).toBe(0);
  });
  it("compares nested values by content, not identity", () => {
    const a = settings({ caps: { max_messages_per_day: 10 } });
    const b = settings({ caps: { max_messages_per_day: 10 } });
    expect(diffPatch(a, b)).toEqual({});
    expect(diffPatch(a, settings({ caps: { max_messages_per_day: 11 } }))).toEqual({ caps: { max_messages_per_day: 11 } });
  });
  it("undefined and null are the same", () => {
    expect(countChanges(settings(), { ...settings(), persona: undefined as unknown as null })).toBe(0);
  });
});

describe("violationsByField", () => {
  it("maps server violations to fields, also marking the top level of a nested path", () => {
    const err = new ApiError("max_turns: must be from 1 to 20", 400, "invalid_request", {
      violations: [
        { field: "max_turns", message: "max_turns: must be from 1 to 20" },
        { field: "handoff_rules.0.trigger", message: "handoff_rules.0.trigger: describe when to hand off" },
      ],
    });
    const v = violationsByField(err);
    expect(v.fields.max_turns).toBe("must be from 1 to 20");
    expect(v.fields["handoff_rules.0.trigger"]).toBe("describe when to hand off");
    expect(v.fields.handoff_rules).toBe("describe when to hand off");
  });
  it("falls back to the message for other errors", () => {
    expect(violationsByField(new Error("boom")).message).toBe("boom");
    expect(violationsByField("x").message).toContain("Try again");
  });
});

describe("working hours", () => {
  it("describes a week and a custom range", () => {
    expect(describeHours(null)).toBe("Follows the campaign schedule");
    expect(describeHours(defaultWorkingHours("Europe/Berlin"))).toBe("Mon to Fri, 09:00 to 17:00 (Europe/Berlin)");
    const h = defaultWorkingHours("UTC");
    h.days.wednesday = { active: false, from: "09:00", to: "17:00" };
    expect(describeHours(h)).toBe("Mon, Tue, Thu, Fri, 09:00 to 17:00 (UTC)");
    h.days.friday = { active: true, from: "10:00", to: "14:00" };
    expect(describeHours(h)).toContain("hours differ by day");
  });
});

describe("summaries", () => {
  const effective = (level: string, pricing = "handoff"): Effective =>
    ({ fields: { autonomy_level: { value: level }, goal: { value: "book_meeting" }, pricing_policy: { value: pricing }, max_turns: { value: 6 } } }) as unknown as Effective;
  it("explains the effective behaviour in plain words", () => {
    expect(summarizeEffective(effective("suggest"))).toContain("Replies are drafted for you to approve.");
    expect(summarizeEffective(effective("suggest"))).toContain("Price questions go to a person.");
    expect(summarizeEffective(effective("suggest"))).toContain("stops after 6 replies");
    expect(summarizeEffective(effective("off"))).toBe("The bot is off. Nothing is drafted or sent.");
    expect(summarizeEffective(effective("assist", "quote_allowed"))).toContain("quote prices you marked as quotable");
  });
  it("labels matches in words", () => {
    expect(matchLabel(0.9)).toBe("Strong match");
    expect(matchLabel(0.7)).toBe("Good match");
    expect(matchLabel(0.56)).toBe("Weak match");
  });
});
