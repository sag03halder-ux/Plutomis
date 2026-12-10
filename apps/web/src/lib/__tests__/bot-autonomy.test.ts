import { describe, expect, it } from "vitest";
import { compact, describeEvent, performanceTiles, rate, riskReasonLines, shareOf, toneOf } from "../bot-autonomy";

const totals = (over: Partial<Parameters<typeof performanceTiles>[0]> = {}) => ({
  turns: 0, drafts: 0, approved: 0, edited: 0, rejected: 0, auto_sent: 0, handoffs: 0, stop_requests: 0, audit_failures: 0, sampled_good: 0, sampled_bad: 0, tokens_in: 0, tokens_out: 0, ...over,
});

describe("rate", () => {
  it("says nothing for an empty denominator and flags small samples as directional", () => {
    expect(rate(0, 0)).toMatchObject({ percent: null, directional: true });
    expect(rate(1, 4)).toMatchObject({ percent: "25 percent", directional: true });
    expect(rate(5, 40)).toMatchObject({ percent: "13 percent", directional: false });
    expect(rate(1, 40).percent).toBe("2.5 percent");
  });
});

describe("performanceTiles", () => {
  it("counts a person's sends and automatic sends together as sent", () => {
    const t = performanceTiles(totals({ approved: 6, edited: 2, auto_sent: 12, rejected: 2, turns: 40, handoffs: 4, sampled_good: 5, sampled_bad: 1, tokens_in: 1000, tokens_out: 200 }));
    expect(t.sent).toBe(20);
    expect(t.autoShare.percent).toBe("60 percent");
    expect(t.editRate.numerator).toBe(2);
    expect(t.editRate.denominator).toBe(8);
    expect(t.rejectRate.denominator).toBe(10);
    expect(t.handoffRate.percent).toBe("10 percent");
    expect(t.badRate.denominator).toBe(6);
    expect(t.tokens).toBe(1200);
  });
});

describe("caps", () => {
  it("gives a safe share and a tone", () => {
    expect(shareOf(3, 0)).toBe(0);
    expect(shareOf(30, 20)).toBe(1);
    expect(toneOf(0.5)).toBe("ok");
    expect(toneOf(0.85)).toBe("warn");
    expect(toneOf(1)).toBe("full");
  });
  it("shortens big numbers", () => {
    expect(compact(950)).toBe("950");
    expect(compact(1500)).toBe("1.5k");
    expect(compact(45000)).toBe("45k");
    expect(compact(1_500_000)).toBe("1.5M");
  });
});

describe("events and reasons", () => {
  it("explains an anomaly pause with its first finding", () => {
    expect(describeEvent({ kind: "anomaly_paused", detail: { findings: [{ rule: "stop_rate", message: "2 people asked to stop within an hour." }] } })).toBe(
      "The bot was paused by the guard rails: 2 people asked to stop within an hour.",
    );
    expect(describeEvent({ kind: "something_new", detail: null })).toBe("something new");
  });
  it("lists the most serious reasons first and stops at three", () => {
    const lines = riskReasonLines({ risk_reasons: [
      { code: "a", level: "medium", message: "A" }, { code: "b", level: "high", message: "B" }, { code: "c", level: "medium", message: "C" }, { code: "d", level: "medium", message: "D" },
    ] });
    expect(lines).toEqual(["B", "A", "C"]);
  });
});
