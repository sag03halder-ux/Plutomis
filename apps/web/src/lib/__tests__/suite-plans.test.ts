import { describe, expect, it } from "vitest";
import { chargedLine, lockedCta, lockedSuites, priceLine, stateBadge, suiteNote } from "@/lib/suite-plans";
import type { SuiteEntry } from "@/lib/api/suite-plans-api";

const plan = (over: Partial<SuiteEntry["plans"][number]> = {}) => ({ key: "p", label: "Career", tagline: null, kind: "standalone" as const, parts: null, includes_outreach_seat: false, seat_model: "single" as const, max_seats: 1, price: 1000, currency: "INR" as const, tax: "plus_gst" as const, gst_percent: 18, price_with_gst: 1180, trial_days: 7, credits_per_seat: 4000, features: [], available: true, ...over });
const entry = (over: Partial<SuiteEntry> = {}): SuiteEntry => ({ suite: "career", label: "Career", sold_as: "standalone", open_by_flag: false, access: "none", state: "none", trial_days_left: 0, can_try: true, offered: true, plans: [plan()], subscription: null, ...over });

describe("lockedCta", () => {
  it("offers Try it when a trial is on offer, Upgrade when the plan is the way in", () => {
    expect(lockedCta(entry())).toBe("try");
    expect(lockedCta(entry({ can_try: false }))).toBe("upgrade");
    expect(lockedCta(entry({ access: "read_only", state: "ended", can_try: false }))).toBe("upgrade");
  });
  it("offers nothing for a suite with full access, one that is not sold yet, or a plan that cannot be bought", () => {
    expect(lockedCta(entry({ access: "full", state: "active" }))).toBeNull();
    expect(lockedCta(entry({ offered: false, plans: [] }))).toBeNull();
    expect(lockedCta(entry({ plans: [plan({ available: false })] }))).toBeNull();
  });
});

describe("lockedSuites", () => {
  it("lists only what is locked and sold, with its call to action", () => {
    const list = lockedSuites([entry({ suite: "funding", label: "Funding", access: "full", state: "active" }), entry({ suite: "recruit", label: "Recruit", can_try: false }), entry({ suite: "career" })]);
    expect(list.map((e) => [e.suite, e.cta])).toEqual([["recruit", "upgrade"], ["career", "try"]]);
  });
});

describe("stateBadge and suiteNote", () => {
  it("says every state in words", () => {
    expect(stateBadge(entry({ state: "trial", trial_days_left: 5 })).label).toBe("Free trial: 5 days left");
    expect(stateBadge(entry({ state: "trial", trial_days_left: 1 })).label).toBe("Free trial: 1 day left");
    expect(stateBadge(entry({ state: "active" })).tone).toBe("success");
    expect(stateBadge(entry({ state: "past_due" })).tone).toBe("warning");
    expect(stateBadge(entry({ state: "ended" })).label).toContain("read only");
    expect(stateBadge(entry({ state: "none" })).label).toBe("Not started");
    expect(stateBadge(entry({ state: "included" })).label).toBe("On for your team");
    expect(stateBadge(entry({ state: "outreach_lapsed" }))).toEqual({ tone: "warning", label: "Needs Outreach, read only" });
  });
  it("has a note only for a state that needs attention", () => {
    expect(suiteNote(entry({ state: "active" }))).toBeNull();
    expect(suiteNote(entry({ state: "included" }))).toBeNull();
    expect(suiteNote(entry({ state: "none" }))).toBeNull();
    expect(suiteNote(entry({ state: "trial", trial_days_left: 3 }))?.text).toBe("Career trial: 3 days left");
    expect(suiteNote(entry({ state: "past_due" }))?.cta).toBe("Fix payment");
    expect(suiteNote(entry({ state: "ended" }))?.text).toContain("data is safe");
    expect(suiteNote(entry({ state: "outreach_lapsed" }))?.text).toContain("Outreach seats ended");
  });
  it("uses no em dash anywhere in what it says", () => {
    const all: SuiteEntry["state"][] = ["none", "included", "trial", "trial_ended", "active", "past_due", "canceling", "ended", "outreach_lapsed"];
    const texts = all.flatMap((state) => {
      const e = entry({ state, trial_days_left: 2, subscription: { plan_key: "p", plan_label: "Career", kind: "standalone", usable_seats: 1, status: "x", provider: "razorpay", seats: 1, currency: "INR", trial_ends_at: null, renews_at: null, ends_at: "2026-12-01T00:00:00Z" } });
      const n = suiteNote(e);
      return [stateBadge(e).label, n?.text ?? "", n?.cta ?? ""];
    });
    expect(texts.filter((t) => /[—–]/.test(t))).toEqual([]);
  });
});

describe("prices", () => {
  const p = (o: any) => ({ price: 1000, currency: "INR" as const, tax: "plus_gst" as const, gst_percent: 18, price_with_gst: 1180, seat_model: "single" as const, ...o });
  it("shows the price before GST with + GST, and what is charged", () => {
    expect(priceLine(p({}))).toBe("₹1,000 per month + GST");
    expect(priceLine(p({ price: 2999, price_with_gst: 3538.82, seat_model: "per_seat" }))).toBe("₹2,999 per seat per month + GST");
    expect(chargedLine(p({}))).toBe("₹1,180 charged with 18% GST");
    expect(chargedLine(p({ price: 2999, price_with_gst: 3538.82 }))).toBe("₹3,538.82 charged with 18% GST");
    expect(chargedLine(p({ price: 1999, price_with_gst: 2358.82 }))).toBe("₹2,358.82 charged with 18% GST");
  });
  it("shows a dollar price as is, with no tax line", () => {
    const usd = p({ price: 15, currency: "USD", tax: "none", gst_percent: 0, price_with_gst: 15 });
    expect(priceLine(usd)).toBe("$15 per month");
    expect(chargedLine(usd)).toBeNull();
    expect(priceLine(p({ price: 59, currency: "USD", tax: "none", gst_percent: 0, price_with_gst: 59, seat_model: "per_seat" }))).toBe("$59 per seat per month");
  });
  it("has a safe line for a plan with no price", () => {
    expect(priceLine(p({ price: null, price_with_gst: null }))).toBe("Price not set");
    expect(chargedLine(p({ price: null, price_with_gst: null }))).toBeNull();
  });
  it("uses no em dash", () => {
    expect([priceLine(p({})), chargedLine(p({}))].join(" ")).not.toMatch(/[\u2014\u2013]/);
  });
});
