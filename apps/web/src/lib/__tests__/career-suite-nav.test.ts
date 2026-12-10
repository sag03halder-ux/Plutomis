/**
 * The Career suite in the sidebar: off changes nothing (one suite, or Outreach + Funding exactly as before); on, a third sidebar whose pages are owned by
 * Career, shared pages keep the remembered choice, and switching lands on /career only when the page is not in the Career sidebar.
 */
import { describe, expect, it } from "vitest";
import { CAREER_SECTIONS, NAV_SECTIONS, careerCommandPages, sectionsForSuite } from "@/components/nav-config";
import { enabledSuites, parseSuite, resolveSuite, soleOwner, suiteLanding, switchTarget } from "@/lib/funding-suite";

const urls = (s: typeof NAV_SECTIONS) => s.flatMap((x) => x.items.map((i) => i.url));

describe("Career off", () => {
  it("nothing differs: a remembered 'career' choice is ignored", () => {
    expect(resolveSuite("/", "career", { funding: false, career: false })).toBe("outreach");
    expect(resolveSuite("/career", "career", { funding: false, career: false })).toBe("outreach");
    expect(resolveSuite("/raise", "career", { funding: true, career: false })).toBe("funding");
    expect(resolveSuite("/settings", "career", { funding: true, career: false })).toBe("outreach");
    expect(enabledSuites({})).toEqual(["outreach"]);
    expect(enabledSuites({ funding: true })).toEqual(["outreach", "funding"]);
  });
});

describe("Career on", () => {
  it("has its own sidebar: the shared top group, Career, and Workspace with Campaigns and Lists first", () => {
    expect(sectionsForSuite("career", { career: true })).toBe(CAREER_SECTIONS);
    expect(sectionsForSuite("career", { funding: true, career: true })).toBe(CAREER_SECTIONS);
    expect(CAREER_SECTIONS.map((s) => s.label)).toEqual(["", "Career", "Workspace"]);
    expect(urls(CAREER_SECTIONS)).toEqual(expect.arrayContaining(["/", "/inbox", "/career", "/career/jobs", "/career/tracker", "/career/profile", "/campaigns", "/lists"]));
    expect(CAREER_SECTIONS[2].items.slice(0, 2).map((i) => i.title)).toEqual(["Campaigns", "Lists"]);
    // the outreach sidebar is untouched
    expect(urls(NAV_SECTIONS)).not.toContain("/career");
  });
  it("Career pages are Career's; an application page lights Tracker", () => {
        for (const p of ["/career", "/career/jobs", "/career/tracker", "/career/applications/abc", "/career/profile"]) expect(resolveSuite(p, "outreach", { funding: false, career: true }), p).toBe("career");
    expect(soleOwner("/career/applications/abc", { career: true })).toBe("career");
  });
  it("shared pages keep the remembered choice; Outreach-only pages are Outreach; pages of no sidebar keep the choice", () => {
    expect(resolveSuite("/inbox", "career", { funding: false, career: true })).toBe("career");
    expect(resolveSuite("/inbox", "outreach", { funding: false, career: true })).toBe("outreach");
    expect(resolveSuite("/campaigns", "career", { funding: false, career: true })).toBe("career");
    expect(resolveSuite("/bot", "career", { funding: false, career: true })).toBe("outreach");
    expect(resolveSuite("/settings", "career", { funding: false, career: true })).toBe("career");
    expect(resolveSuite("/settings", "funding", { funding: false, career: true })).toBe("outreach"); // funding is off here
    expect(resolveSuite("/", null, { funding: false, career: true })).toBe("outreach");
  });
  it("with all three suites on, Funding rules still hold", () => {
    expect(resolveSuite("/raise", "career", { funding: true, career: true })).toBe("funding");
    expect(resolveSuite("/funds", "outreach", { funding: true, career: true })).toBe("funding");
    expect(resolveSuite("/templates", "funding", { funding: true, career: true })).toBe("outreach");
    expect(resolveSuite("/lists", "career", { funding: true, career: true })).toBe("career");
    expect(resolveSuite("/lists", "funding", { funding: true, career: true })).toBe("funding");
    expect(resolveSuite("/inbox", "funding", { funding: true, career: true })).toBe("funding");
  });
  it("switching: stay when the target lists the page or no suite does, else land on the suite's home", () => {
    const flags = { funding: false, career: true };
    expect(switchTarget("/inbox", "career", flags)).toBeNull();
    expect(switchTarget("/settings", "career", flags)).toBeNull();
    expect(switchTarget("/bot", "career", flags)).toBe("/career");
    expect(switchTarget("/career/jobs", "outreach", flags)).toBe("/");
    expect(switchTarget("/career/jobs", "funding", { funding: true, career: true })).toBe("/raise");
    expect(suiteLanding("career")).toBe("/career");
  });
  it("the choice is remembered and the command menu gets a Career group", () => {
    expect(parseSuite("career")).toBe("career");
    expect(parseSuite("careers")).toBeNull();
    expect(careerCommandPages().map((p) => [p.url, p.group])).toEqual([["/career", "Career"], ["/career/jobs", "Career"], ["/career/tracker", "Career"], ["/career/profile", "Career"]]);
  });
});
