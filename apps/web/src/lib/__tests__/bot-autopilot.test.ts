import { describe, expect, it } from "vitest";
import { autonomyChoices } from "@/lib/bot";
import { AUTOPILOT_REASON_LABEL, criterionValue, describeEvent, MARK_REASON_LABEL, SAMPLE_REASON_LABEL } from "@/lib/bot-autonomy";
import { autopilotLine } from "@/components/bot/AutopilotPanel";

const base = { ceiling: "autopilot" as const, canEdit: true, autopilotNote: "Autopilot is not part of this release." };

describe("Autopilot in the level choices", () => {
  it("not offered by the server (engine off): disabled with the quiet note", () => {
    const ap = autonomyChoices({ ...base, selectable: ["off", "suggest", "assist"] }).find((c) => c.value === "autopilot")!;
    expect(ap.disabled).toBe(true);
    expect(ap.reason).toBe("Autopilot is not part of this release.");
  });
  it("offered: selectable at once, whatever the platform's own checks say (they run in the background)", () => {
    expect(autonomyChoices({ ...base, selectable: ["off", "suggest", "assist", "autopilot"] }).find((c) => c.value === "autopilot")!.disabled).toBe(false);
    expect(autonomyChoices({ ...base, selectable: ["off", "suggest", "assist", "autopilot"], current: "autopilot" }).find((c) => c.value === "autopilot")!.disabled).toBe(false);
  });
  it("above the ceiling: disabled for someone who is not the owner, open for the owner", () => {
    const ap = autonomyChoices({ ...base, ceiling: "assist", selectable: ["off", "suggest", "assist", "autopilot"] }).find((c) => c.value === "autopilot")!;
    expect(ap.disabled).toBe(true);
    expect(ap.reason).toBe("Only the workspace owner can turn this on.");
    expect(autonomyChoices({ ...base, ceiling: "assist", selectable: ["off", "suggest", "assist", "autopilot"], canRaiseCeiling: true }).find((c) => c.value === "autopilot")!.disabled).toBe(false);
  });
});

describe("Autopilot wording", () => {
  it("events and reasons read as plain sentences with no dashes", () => {
    expect(describeEvent({ kind: "autopilot_held", detail: { reason: "cap_bookings", action: undefined } })).toBe("Autopilot did not send a message by itself: the daily booking limit");
    expect(describeEvent({ kind: "autopilot_decision", detail: { action: "handoff", reason: "autopilot_low_confidence" } })).toBe("Autopilot handed a conversation to a person: not confident enough");
    expect(describeEvent({ kind: "autopilot_decision", detail: { action: "none", reason: "x" } })).toBe("Autopilot had nothing to send");
    expect(describeEvent({ kind: "nudge_sent", detail: null })).toBe("Autopilot sent its one nudge after silence");
    for (const text of [...Object.values(AUTOPILOT_REASON_LABEL), ...Object.values(MARK_REASON_LABEL), ...Object.values(SAMPLE_REASON_LABEL)]) expect(text).not.toMatch(/[—–]/);
  });
  it("graduation values: shares in percent, counts, no data", () => {
    expect(criterionValue({ value: 0.015, unit: "share" })).toBe("1.5 percent");
    expect(criterionValue({ value: 0.85, unit: "share" })).toBe("85 percent");
    expect(criterionValue({ value: 1200, unit: "count" })).toBe("1,200");
    expect(criterionValue({ value: null, unit: "share" })).toBe("No data yet");
  });
  it("the status line says it runs, or the first thing missing", () => {
    const a: any = { running: true, first_missing: null };
    expect(autopilotLine(a)).toMatchObject({ running: true });
    expect(autopilotLine({ ...a, running: false, first_missing: "Autopilot is not switched on for this workspace yet." })).toEqual({ running: false, text: "Autopilot is not switched on for this workspace yet." });
  });
});
