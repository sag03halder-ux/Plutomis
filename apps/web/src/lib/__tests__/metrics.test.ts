import { describe, expect, it } from "vitest";
import { countDelta, formatPercent, rateStat } from "../metrics";

describe("rateStat", () => {
  it("shows the count behind the percent", () => {
    const r = rateStat(41, 120);
    expect(r.percent).toBe(34);
    expect(r.detail).toBe("41 of 120");
    expect(r.directional).toBe(false);
  });
  it("marks fewer than 20 events as directional", () => {
    expect(rateStat(3, 19).directional).toBe(true);
    expect(rateStat(4, 20).directional).toBe(false);
  });
  it("never turns no data into 0%", () => {
    const r = rateStat(0, 0);
    expect(r.empty).toBe(true);
    expect(r.percent).toBeNull();
    expect(formatPercent(r)).toBe("-");
  });
  it("caps a numerator above the denominator and ignores junk", () => {
    expect(rateStat(30, 20).percent).toBe(100);
    expect(rateStat(Number.NaN, 10).percent).toBe(0);
  });
});

describe("countDelta", () => {
  it("is null unless both periods have 20 or more events", () => {
    expect(countDelta(30, 10)).toBeNull();
    expect(countDelta(10, 30)).toBeNull();
    expect(countDelta(30, null)).toBeNull();
  });
  it("signs the difference", () => {
    expect(countDelta(34, 30)).toEqual({ label: "+4", direction: "up" });
    expect(countDelta(28, 30)).toEqual({ label: "-2", direction: "down" });
    expect(countDelta(30, 30)).toEqual({ label: "0", direction: "flat" });
  });
});
