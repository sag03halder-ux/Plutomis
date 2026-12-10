import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/http";
import type { AuditResult, DraftView } from "@/lib/api/bot-api";
import { approvalEffect, auditHeadline, decisionErrorMessage, describeReminders, effectsLine, emailStatusLabel, failedChecks, intentLabel, leadMessages, pendingIds, schedulingKindLabel, stateLabel, timeAgo } from "../bot-queue";

const audit = (checks: AuditResult["checks"]): AuditResult => ({ ok: checks.every((c) => c.ok || c.severity !== "block"), clean: checks.every((c) => c.ok), checks });
const check = (id: string, ok: boolean, severity: "block" | "warn" = "block") => ({ id, ok, severity, message: id });

describe("bot queue helpers", () => {
  it("words intents and states, with a fallback", () => {
    expect(intentLabel("asked_if_ai")).toBe("Asked if it is an AI");
    expect(intentLabel("some_new_thing")).toBe("some new thing");
    expect(intentLabel(null)).toBe("Reply");
    expect(stateLabel("handed_off")).toBe("With a person");
    expect(stateLabel(null)).toBe("Not started");
  });
  it("writes relative times", () => {
    const now = Date.parse("2026-11-01T12:00:00Z");
    expect(timeAgo("2026-11-01T11:59:40Z", now)).toBe("just now");
    expect(timeAgo("2026-11-01T11:46:00Z", now)).toBe("14 min ago");
    expect(timeAgo("2026-11-01T09:00:00Z", now)).toBe("3 h ago");
    expect(timeAgo("2026-10-30T12:00:00Z", now)).toBe("2 days ago");
    expect(timeAgo("2026-10-31T12:00:00Z", now)).toBe("1 day ago");
    expect(timeAgo(null)).toBe("");
    expect(timeAgo("not a date")).toBe("");
  });
  it("summarises the checks", () => {
    expect(auditHeadline(audit([check("a", true), check("b", true)]))).toEqual({ tone: "ok", text: "All 2 checks passed" });
    expect(auditHeadline(audit([check("a", true), check("b", false, "warn")]))).toEqual({ tone: "warn", text: "1 thing to look at" });
    expect(auditHeadline(audit([check("a", false), check("b", false, "warn")]))).toEqual({ tone: "bad", text: "2 checks failed" });
    expect(auditHeadline(null).tone).toBe("warn");
    expect(failedChecks(audit([check("w", false, "warn"), check("b", false), check("ok", true)])).map((c) => c.id)).toEqual(["b", "w"]);
  });
  it("picks the lead's last messages and the pending ids", () => {
    const d = { context: [{ from: "us", text: "hi", at: null }, { from: "lead", text: "a", at: null }, { from: "lead", text: "b", at: null }] } as unknown as DraftView;
    expect(leadMessages(d, 1).map((m) => m.text)).toEqual(["b"]);
    expect(pendingIds([{ id: "1", status: "pending" }, { id: "2", status: "approved" }] as DraftView[])).toEqual(["1"]);
  });
  it("turns API failures into plain sentences", () => {
    expect(decisionErrorMessage(new ApiError("x", 409, "draft_not_pending"))).toMatch(/already decided/);
    expect(decisionErrorMessage(new ApiError("The lead asked to stop.", 409, "not_sendable"))).toMatch(/Nothing was sent/);
    expect(decisionErrorMessage(new ApiError("no", 403))).toMatch(/read the queue/);
    expect(decisionErrorMessage(new Error("boom"))).toMatch(/Nothing was sent/);
  });
  it("describes the disclosure and persona effect of a test turn", () => {
    expect(effectsLine({ decision: "draft", effects: { disclosure_mode: "off", persona_mode: "me", voice_used: true, disclosure_added: false } })).toEqual([
      "Speaks as you in the first person, using your Brand Voice.",
      "The AI disclosure is off, so no disclosure line is added.",
    ]);
    expect(effectsLine({ decision: "draft", effects: { disclosure_mode: "first_message", persona_mode: "assistant", voice_used: false, disclosure_added: true } })[1]).toMatch(/line was added/);
  });
  it("says so when the first person has no voice to use, and never invents one", () => {
    const [line] = effectsLine({ decision: "draft", effects: { disclosure_mode: "off", persona_mode: "me", voice_used: false, disclosure_added: false } });
    expect(line).toBe("Speaks as you in the first person, no voice imported yet, so a plain first-person style.");
  });
});

describe("scheduling wording", () => {
  it("words the email status and the draft kinds", () => {
    expect(emailStatusLabel("needs_confirmation")).toBe("Waiting for the lead to confirm");
    expect(emailStatusLabel("confirmed")).toBe("Confirmed by the lead");
    expect(emailStatusLabel(null)).toBe("");
    expect(schedulingKindLabel("offer_slots")).toBe("Proposes times");
    expect(schedulingKindLabel("something_new")).toBe("something new");
    expect(intentLabel("reminder")).toBe("Meeting reminder");
    expect(intentLabel("rebook")).toBe("Missed meeting");
  });
  it("says what approving does, and never promises an invite without a confirmed address", () => {
    expect(approvalEffect("book", true)).toContain("sends the calendar invite to the confirmed email");
    expect(approvalEffect("book", false)).toContain("No invite is sent");
    expect(approvalEffect("cancel", false)).toBe("Approving cancels the meeting.");
    expect(approvalEffect("none", true)).toBe("");
    expect(approvalEffect(null, true)).toBe("");
  });
  it("describes reminder timings", () => {
    expect(describeReminders([24, 1])).toBe("1 day and 1 hour before");
    expect(describeReminders([1, 24])).toBe("1 day and 1 hour before");
    expect(describeReminders([48, 24, 2])).toBe("2 days, 1 day and 2 hours before");
    expect(describeReminders([])).toBe("No reminders");
    expect(describeReminders(null)).toBe("No reminders");
  });
});
