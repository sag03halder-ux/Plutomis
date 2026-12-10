import { describe, expect, it } from "vitest";
import { changedFields, snapshot } from "@/lib/campaign-dirty";

const base = { name: "Q1", accountIds: ["b", "a"], leadSheetId: "s1", scheduleTimezone: "UTC+01:00", workingHours: { monday: { active: true, from: "09:00", to: "17:00" } } };

describe("unsaved changes", () => {
  it("sees no change for the same values in another order, shape or JSON encoding", () => {
    const b = snapshot(base);
    expect(changedFields(b, snapshot({ ...base, accountIds: ["a", "b"], name: " Q1 ", workingHours: JSON.stringify({ monday: { to: "17:00", from: "09:00", active: true } }) }))).toEqual([]);
    expect(changedFields(b, snapshot({ ...base, workingHours: JSON.stringify(JSON.stringify(base.workingHours)) }))).toEqual([]);
  });
  it("names every field that differs", () => {
    const b = snapshot(base);
    const now = snapshot({ name: "Q2", accountIds: ["a"], leadSheetId: null, scheduleTimezone: "UTC", workingHours: { monday: { active: false, from: "09:00", to: "17:00" } } });
    expect(changedFields(b, now)).toEqual(["name", "sender accounts", "lead sheet", "time zone", "working hours"]);
  });
  it("has nothing to compare before the first snapshot, and treats missing hours as empty", () => {
    expect(changedFields(null, snapshot(base))).toEqual([]);
    expect(changedFields(snapshot({ ...base, workingHours: null }), snapshot({ ...base, workingHours: undefined }))).toEqual([]);
  });
});
