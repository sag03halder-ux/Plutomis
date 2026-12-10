import { describe, expect, it } from "vitest";
import { activeFilterCount, chequeText, fundTypeLabel, filtersFromParams, paramsFromFilters, peopleText, rateText, suggestListName } from "@/lib/fundraising";

describe("chequeText", () => {
  it("shows a range, one side, or nothing", () => {
    expect(chequeText(250_000, 1_500_000)).toBe("$250k to $1.5M");
    expect(chequeText(1_000_000, null)).toBe("From $1M");
    expect(chequeText(null, 2_000_000)).toBe("Up to $2M");
    expect(chequeText(500_000, 500_000)).toBe("$500k");
    expect(chequeText(null, null)).toBeNull();
  });
});

describe("filters in the URL", () => {
  it("round-trips the filters and ignores unknown keys", () => {
    const f = { q: "ann", stage: "seed", sector: "b2b_saas", fund_type: "accelerator", cheque: "500k_2m", city: "Bengaluru", active: true, cold_outreach: true, has_email: true };
    expect(filtersFromParams(paramsFromFilters(f))).toEqual(f);
    expect(filtersFromParams(new URLSearchParams("bogus=1&page=3&active=0"))).toEqual({});
  });
  it("writes several types as one comma separated value", () => {
    expect(paramsFromFilters({ fund_type: ["vc", "government"] }).get("fund_type")).toBe("vc,government");
    expect(fundTypeLabel("angel_network")).toBe("Angel network");
    expect(fundTypeLabel("zzz")).toBe("zzz");
  });
  it("counts the filters besides the search box", () => {
    expect(activeFilterCount({ q: "x" })).toBe(0);
    expect(activeFilterCount({ q: "x", stage: "seed", active: true })).toBe(2);
    expect(activeFilterCount({ fund_type: "vc" })).toBe(1);
    expect(activeFilterCount({ cold_outreach: true, has_email: true })).toBe(2);
  });
  it("names a saved list from its filters", () => {
    expect(suggestListName({})).toBe("VC funds");
    expect(suggestListName({ stage: "pre_seed", sector: "b2b_saas", city: "Bengaluru" })).toBe("VC funds: Pre-seed, B2B SaaS, Bengaluru");
  });
});

describe("small texts", () => {
  it("says what is on file for people", () => {
    expect(peopleText({ people_count: 0, decision_makers: 0 })).toBe("No people on file yet");
    expect(peopleText({ people_count: 1, decision_makers: 1 })).toBe("1 person, 1 decision maker");
    expect(peopleText({ people_count: 5, decision_makers: 3 })).toBe("5 people, 3 decision makers");
  });
  it("shows a dash instead of a rate for the first step", () => {
    expect(rateText(null)).toBe("-");
    expect(rateText(66.7)).toBe("66.7%");
  });
});
