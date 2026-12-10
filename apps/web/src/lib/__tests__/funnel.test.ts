import { describe, expect, it } from "vitest";
import { DEFAULT_CONTROLS, controlsFromParams, describeRate, describeTime, drillUrl, formatDuration, localDate, paramsFromControls, periodLabel, presetPeriod, toRequest } from "../funnel";

describe("periods in the viewer's zone", () => {
  it("localDate reads the viewer's calendar day", () => {
    expect(localDate(new Date("2026-10-24T22:30:00Z"), "Europe/Berlin")).toBe("2026-10-25");
    expect(localDate(new Date("2026-10-24T22:30:00Z"), "America/Los_Angeles")).toBe("2026-10-24");
    expect(localDate(new Date("2026-10-24T22:30:00Z"), "Asia/Kolkata")).toBe("2026-10-25");
  });
  it("presets end today and count inclusive local days; All time has no period", () => {
    const now = new Date("2026-10-31T10:00:00Z");
    expect(presetPeriod("7d", "UTC", now)).toEqual({ from: "2026-10-25", to: "2026-10-31" });
    expect(presetPeriod("30d", "UTC", now)).toEqual({ from: "2026-10-02", to: "2026-10-31" });
    expect(presetPeriod("all", "UTC", now)).toBeNull();
    // the viewer is already on the next day in Kolkata
    expect(presetPeriod("7d", "Asia/Kolkata", new Date("2026-10-31T20:00:00Z"))).toEqual({ from: "2026-10-26", to: "2026-11-01" });
  });
  it("periodLabel", () => {
    expect(periodLabel("2026-10-01", "2026-10-01")).toMatch(/Oct/);
    expect(periodLabel("2026-10-01", "2026-10-31")).toMatch(/Oct 1.* to .*Oct 31/);
  });
});

describe("describeRate: counts first, a percentage only when allowed", () => {
  const r = (numerator: number, denominator: number, rate: number | null, directional: boolean) => ({ numerator, denominator, rate, directional, counts_only: rate === null });
  it("writes the counts and the percentage", () => {
    expect(describeRate(r(38, 120, 38 / 120, false))).toEqual({ counts: "38 of 120", percent: "32%", directional: false });
  });
  it("small samples: no percentage under 5, directional under 20, nothing for an empty denominator", () => {
    expect(describeRate(r(2, 4, null, true))).toEqual({ counts: "2 of 4", percent: null, directional: true });
    expect(describeRate(r(6, 12, 0.5, true))).toMatchObject({ percent: "50%", directional: true });
    expect(describeRate(r(0, 0, null, true))).toMatchObject({ percent: null, directional: false });
    expect(describeRate(null)).toEqual({ counts: "", percent: null, directional: false });
  });
});

describe("drillUrl", () => {
  it("opens the Outreach view with the stage, the state and the cohort", () => {
    const u = new URL(drillUrl({ campaign: "c1", stage: "replied", state: "moved_on", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin" }), "http://x");
    expect(u.pathname).toBe("/crm/people");
    expect(Object.fromEntries(u.searchParams)).toEqual({ view: "outreach", campaign: "c1", stage: "replied", state: "moved_on", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin" });
  });
  it("all time has no period params; a campaign wins over a sheet; state defaults to reached", () => {
    const u = new URL(drillUrl({ campaign: "c1", sheet: "s1", stage: "accepted" }), "http://x").searchParams;
    expect(Object.fromEntries(u)).toEqual({ view: "outreach", campaign: "c1", stage: "accepted", state: "reached" });
  });
});

describe("the funnel page controls", () => {
  it("round-trip through the URL and drop defaults and bad values", () => {
    expect(paramsFromControls(DEFAULT_CONTROLS).toString()).toBe("");
    const c = controlsFromParams(new URLSearchParams("campaign=c1&range=custom&from=2026-10-01&to=2026-10-31&anchor=added_in_period&by=campaign"));
    expect(c).toMatchObject({ campaign: "c1", range: "custom", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", breakdown: "campaign" });
    expect(paramsFromControls(c).toString()).toBe("campaign=c1&range=custom&from=2026-10-01&to=2026-10-31&anchor=added_in_period&by=campaign");
    const bad = controlsFromParams(new URLSearchParams("campaign=a%20b&sheet=s9&range=forever&by=owner&from=x&to=y"));
    expect(bad).toMatchObject({ campaign: null, sheet: "s9", range: "30d", breakdown: "none", from: "", to: "" });
  });
  it("toRequest: default is the last 30 days contacted, in the viewer's zone; all time sends no period; custom needs both dates", () => {
    const now = new Date("2026-10-31T10:00:00Z");
    expect(toRequest(DEFAULT_CONTROLS, undefined, "Europe/Berlin", now)).toEqual({ scope: {}, from: "2026-10-02", to: "2026-10-31", tz: "Europe/Berlin", anchor: "contacted_in_period", trend: "week" });
    expect(toRequest({ ...DEFAULT_CONTROLS, range: "all", sheet: "s1", breakdown: "campaign" }, undefined, "UTC", now)).toEqual({ scope: { lead_sheet_id: "s1" }, tz: "UTC", breakdown: "campaign", trend: "week" });
    expect(toRequest({ ...DEFAULT_CONTROLS, range: "custom", from: "2026-10-05", to: "" }, "camp9", "UTC", now)).toEqual({ scope: { campaign_id: "camp9" }, tz: "UTC", trend: "week" });
  });
  it("compare and the trend bucket: sent only with a period, kept in the URL, bad values dropped", () => {
    const now = new Date("2026-10-31T10:00:00Z");
    expect(toRequest({ ...DEFAULT_CONTROLS, compare: true, bucket: "month" }, undefined, "UTC", now)).toMatchObject({ compare: "previous_period", trend: "month" });
    expect(toRequest({ ...DEFAULT_CONTROLS, range: "all", compare: true }, undefined, "UTC", now)).not.toHaveProperty("compare");
    const c = controlsFromParams(new URLSearchParams("cmp=1&trend=day&by=actor"));
    expect(c).toMatchObject({ compare: true, bucket: "day", breakdown: "actor" });
    expect(paramsFromControls(c).toString()).toBe("by=actor&cmp=1&trend=day");
    expect(controlsFromParams(new URLSearchParams("cmp=yes&trend=hour"))).toMatchObject({ compare: false, bucket: "week" });
    expect(paramsFromControls({ ...DEFAULT_CONTROLS, range: "all", compare: true }).toString()).toBe("range=all");
  });
});

describe("durations", () => {
  it("are written in the unit a person would say", () => {
    expect(formatDuration(20)).toBe("under a minute");
    expect(formatDuration(2400)).toBe("40 min");
    expect(formatDuration(5.5 * 3600)).toBe("5.5 hours");
    expect(formatDuration(47 * 3600)).toBe("47 hours");
    expect(formatDuration(2.14 * 86_400)).toBe("2.1 days");
  });
  it("a time cell never shows zero for not known: not tracked, too few, or the median with its sample", () => {
    const block = (n: number, median: number | null, directional = false) => ({ from: "accepted", n, median_seconds: median, p75_seconds: median, directional, counts_only: n < 5, coverage: { n, of: 80 } });
    expect(describeTime(undefined, 10)).toMatchObject({ main: "Not tracked yet", muted: true });
    expect(describeTime(block(0, null), 0).sub).toBe("");
    expect(describeTime(block(3, null), 80)).toMatchObject({ main: "Too few", sub: "3 of 80 leads have exact times" });
    expect(describeTime(block(12, 7200, true), 80)).toMatchObject({ main: "2 hours", directional: true, muted: false });
  });
});
