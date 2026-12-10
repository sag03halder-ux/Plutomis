/**
 * The Recruit suite in the sidebar model: with it off nothing differs (a remembered "recruit" choice is ignored, the command menu lists the same pages);
 * with it on, Recruit owns /recruit, shares the rest, and keeps four groups. The full "off equals two-suite" proof for every flag mix is in suite-model.test.ts.
 */
import { describe, expect, it } from "vitest";
import { NAV_SECTIONS, RECRUIT_SECTIONS, commandPages, sectionsForSuite } from "@/components/nav-config";
import { enabledSuites, parseSuite, resolveSuite, soleOwner, suiteLanding, switchTarget } from "@/lib/funding-suite";
import { bodyOf, problemsOf } from "@/components/recruit/JobForm";
import { postingGaps } from "@/components/recruit/PostingPanel";
import { salaryText, yearsText } from "@/lib/recruit";

describe("Recruit off", () => {
  for (const funding of [false, true]) {
    it(`funding ${funding ? "on" : "off"}: a remembered Recruit choice is ignored, the sidebar and command menu are the two-suite ones`, () => {
      const flags = { funding, recruit: false, career: false };
      for (const path of ["/", "/campaigns", "/recruit", "/settings", "/raise"]) expect(resolveSuite(path, "recruit", flags), path).toBe(resolveSuite(path, null, flags));
      expect(enabledSuites(flags)).toEqual(funding ? ["outreach", "funding"] : ["outreach"]);
      expect(sectionsForSuite("recruit", flags)).toBe(sectionsForSuite("outreach", flags));
      expect(commandPages(flags).some((p) => p.url === "/recruit")).toBe(false);
    });
  }
  it("a remembered Recruit choice is ignored while the suite is off", () => {
    expect(resolveSuite("/campaigns", "recruit", { funding: false, recruit: false })).toBe("outreach");
    expect(sectionsForSuite("outreach", { funding: false })).toBe(NAV_SECTIONS);
  });
});

describe("Recruit on", () => {
  const flags = { funding: false, recruit: true };
  it("owns its own pages, shares the rest, and keeps the remembered choice on shared pages", () => {
    expect(enabledSuites(flags)).toEqual(["outreach", "recruit"]);
    expect(enabledSuites({ funding: true, recruit: true })).toEqual(["outreach", "funding", "recruit"]);
    expect(resolveSuite("/recruit", "outreach", flags)).toBe("recruit");
    expect(resolveSuite("/recruit/jobs/abc", null, flags)).toBe("recruit");
    expect(soleOwner("/recruit/jobs/abc", flags)).toBe("recruit");
    expect(resolveSuite("/templates", "recruit", flags)).toBe("recruit");
    expect(resolveSuite("/bot", "recruit", flags)).toBe("outreach");
    expect(resolveSuite("/settings", "recruit", flags)).toBe("recruit");
    expect(resolveSuite("/", null, flags)).toBe("outreach");
    expect(resolveSuite("/raise", "recruit", { funding: true, recruit: true })).toBe("funding");
  });
  it("switching stays on a page both list, else opens the suite's landing page", () => {
    expect(switchTarget("/campaigns", "recruit", flags)).toBeNull();
    expect(switchTarget("/bot", "recruit", flags)).toBe("/recruit");
    expect(switchTarget("/recruit", "outreach", flags)).toBe("/");
    expect(switchTarget("/settings", "recruit", flags)).toBeNull();
    expect(suiteLanding("recruit")).toBe("/recruit");
    expect(parseSuite("recruit")).toBe("recruit");
    expect(parseSuite("hr")).toBeNull();
  });
  it("has four groups and lists Jobs in the command menu once", () => {
    expect(sectionsForSuite("recruit", { recruit: true })).toBe(RECRUIT_SECTIONS);
    expect(RECRUIT_SECTIONS.length).toBe(4);
    expect(RECRUIT_SECTIONS.map((s) => s.label)).toEqual(["", "Recruit", "Reach", "Workspace"]);
    const pages = commandPages({ funding: true, recruit: true });
    expect(pages.filter((p) => p.url === "/recruit")).toHaveLength(1);
    expect(pages.find((p) => p.url === "/recruit")!.group).toBe("Recruit");
    expect(new Set(pages.map((p) => p.url)).size).toBe(pages.length);
  });
});

describe("job form and labels", () => {
  const base = { title: "Engineer", status: "draft" as const, location_text: "", locations: [], workplace: null, employment_type: null, seniority: null, min_years: "", max_years: "", description: "", must_haves: [], nice_to_haves: [], salary_min: "", salary_max: "", salary_currency: "", salary_period: "year" as const, hiring_manager_id: null, hiring_manager_name: "", linkedin_account_id: null, meeting_type_id: null };
  it("says what is wrong in plain words", () => {
    expect(problemsOf({ ...base, title: " " })).toEqual({ title: "Give the job a title" });
    expect(problemsOf({ ...base, min_years: "9", max_years: "3" })).toEqual({ max_years: "More than the minimum, please" });
    expect(problemsOf({ ...base, min_years: "x" })).toEqual({ min_years: "A whole number from 0 to 50" });
    expect(problemsOf({ ...base, salary_min: "90,000" })).toEqual({ salary_min: "Digits only, no commas" });
    expect(problemsOf({ ...base, salary_currency: "euro" })).toEqual({ salary_currency: "Three letters, like EUR or INR" });
    expect(problemsOf(base)).toEqual({});
  });
  it("sends numbers as numbers and blanks as null; a named manager only without a member", () => {
    const b = bodyOf({ ...base, min_years: "3", salary_min: "80000", salary_currency: "eur", hiring_manager_name: "Sam" });
    expect(b).toMatchObject({ min_years: 3, max_years: null, salary_min: 80000, salary_currency: "EUR", salary_period: "year", hiring_manager_name: "Sam", location_text: null, description: null });
    expect(bodyOf({ ...base, hiring_manager_id: "u1", hiring_manager_name: "Sam" }).hiring_manager_name).toBeNull();
    expect(bodyOf(base).salary_period).toBeNull();
  });
  it("posting gaps, salary and years text", () => {
    expect(postingGaps({ linkedin_account_id: "a", locations: [{ id: "1", title: "Berlin" }], workplace: "remote", description: "x".repeat(100) } as any, "Acme")).toEqual([]);
    expect(postingGaps({ linkedin_account_id: null, locations: [], workplace: null, description: null } as any, " ")).toHaveLength(5);
    expect(salaryText({ min: 80000, max: 100000, currency: "EUR", period: "year" })).toBe("80,000 to 100,000 EUR a year");
    expect(salaryText({ min: null, max: 50, currency: null, period: "hour" })).toBe("Up to 50 an hour");
    expect(salaryText(null)).toBeNull();
    expect(yearsText(3, null)).toBe("3+ years");
    expect(yearsText(null, null)).toBeNull();
  });
});
