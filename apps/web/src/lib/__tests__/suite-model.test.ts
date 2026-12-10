/**
 * One suite model for Outreach, Funding, Recruit and Career. With Recruit and Career off, every answer equals the old two-suite functions (frozen below as the
 * reference: they are master's Outreach + Funding code). Then every mix of flags is checked against the rules in lib/funding-suite.ts.
 */
import { describe, expect, it } from "vitest";
import { activeNavUrl, commandPages, sectionsForSuite, suiteOwningPath, type SuiteFlags } from "@/components/nav-config";
import { enabledSuites, resolveSuite, soleOwner, suiteLanding, suitesListing, switchTarget, type SuiteId } from "@/lib/funding-suite";

// ---- the frozen two-suite reference (Outreach + Funding), as it was before Recruit and Career ----
function refResolve(path: string, stored: SuiteId | null, funding: boolean): SuiteId {
  if (!funding) return "outreach";
  return suiteOwningPath(path) ?? (stored === "outreach" || stored === "funding" ? stored : null) ?? "outreach";
}
function refSwitch(path: string, suite: SuiteId): string | null {
  const other: SuiteId = suite === "funding" ? "outreach" : "funding";
  const listedBy = (id: SuiteId) => activeNavUrl(path, sectionsForSuite(id, { funding: true })) !== null;
  if (listedBy(suite) || !listedBy(other)) return null;
  return suite === "funding" ? "/raise" : "/";
}

const PATHS = ["/", "/inbox", "/tasks", "/campaigns", "/crm", "/lists", "/lists/abc", "/templates", "/funnels", "/funds", "/funds/x", "/accounts", "/content-automation", "/bot", "/bot/review", "/calendar", "/messages", "/docs", "/settings", "/posts", "/raise", "/raise/matches", "/raise/profile", "/recruit", "/recruit/jobs/1", "/career", "/career/jobs", "/career/applications/a", "/nowhere"];
const STORED: Array<SuiteId | null> = [null, "outreach", "funding", "recruit", "career"];
const ALL_FLAGS: SuiteFlags[] = [];
for (const funding of [false, true]) for (const recruit of [false, true]) for (const career of [false, true]) ALL_FLAGS.push({ funding, recruit, career });
const label = (f: SuiteFlags) => Object.entries(f).filter(([, v]) => v).map(([k]) => k).join("+") || "none";

describe("Recruit and Career off: exactly the two-suite answers", () => {
  for (const funding of [false, true]) {
    it(`funding ${funding ? "on" : "off"}: resolve, switch, sections, command menu`, () => {
      const flags = { funding, recruit: false, career: false };
      for (const path of PATHS) {
        for (const stored of STORED) expect(resolveSuite(path, stored, flags), `${path} ${stored}`).toBe(refResolve(path, stored, funding));
        if (funding) for (const s of ["outreach", "funding"] as SuiteId[]) expect(switchTarget(path, s, flags), `${path} ${s}`).toBe(refSwitch(path, s));
        if (funding) expect(soleOwner(path, flags), path).toBe(suiteOwningPath(path)); // with one suite the hook never asks
      }
      expect(enabledSuites(flags)).toEqual(funding ? ["outreach", "funding"] : ["outreach"]);
      expect(sectionsForSuite("recruit", flags)).toBe(sectionsForSuite("outreach", flags));
      expect(sectionsForSuite("career", flags)).toBe(sectionsForSuite("outreach", flags));
      const urls = commandPages(flags).map((p) => p.url);
      expect(urls.some((u) => u.startsWith("/recruit") || u.startsWith("/career"))).toBe(false);
    });
  }
});

describe("every mix of flags", () => {
  for (const flags of ALL_FLAGS) {
    it(`flags ${label(flags)}`, () => {
      const suites = enabledSuites(flags);
      // order: Outreach, Funding, Recruit, Career
      expect(suites).toEqual((["outreach", "funding", "recruit", "career"] as SuiteId[]).filter((id) => id === "outreach" || flags[id as keyof SuiteFlags]));
      for (const path of PATHS) {
        const owners = suitesListing(path, flags);
        for (const o of owners) expect(suites).toContain(o);
        for (const stored of STORED) {
          const got = resolveSuite(path, stored, flags);
          expect(suites, `${path} ${stored}`).toContain(got); // a suite that is off is never shown
          if (owners.length === 1) expect(got).toBe(owners[0]);
          else if (stored && owners.includes(stored)) expect(got).toBe(stored);
          else if (stored && owners.length === 0 && suites.includes(stored)) expect(got).toBe(stored);
        }
        expect(soleOwner(path, flags)).toBe(owners.length === 1 ? owners[0] : null);
        for (const s of suites) {
          const to = switchTarget(path, s, flags);
          if (owners.includes(s) || owners.length === 0) expect(to, `${path} -> ${s}`).toBeNull();
          else expect(to).toBe(suiteLanding(s));
        }
      }
      // the suite's own pages belong to it alone
      if (flags.recruit) for (const p of ["/recruit", "/recruit/jobs/new", "/recruit/jobs/abc"]) expect(resolveSuite(p, "outreach", flags)).toBe("recruit");
      if (flags.career) for (const p of ["/career", "/career/jobs", "/career/tracker", "/career/applications/x", "/career/profile"]) expect(resolveSuite(p, "outreach", flags)).toBe("career");
      if (flags.funding) for (const p of ["/raise", "/raise/matches", "/funds"]) expect(resolveSuite(p, "outreach", flags)).toBe("funding");
      // pages of a suite that is off are in nobody's sidebar
      if (!flags.recruit) expect(suitesListing("/recruit", flags)).toEqual([]);
      if (!flags.career) expect(suitesListing("/career", flags)).toEqual([]);
      // command menu: own pages once each, and every sidebar page is reachable
      const pages = commandPages(flags);
      expect(new Set(pages.map((p) => p.url)).size).toBe(pages.length);
      expect(pages.some((p) => p.url === "/recruit")).toBe(!!flags.recruit);
      expect(pages.some((p) => p.url === "/career")).toBe(!!flags.career);
      const listed = new Set(pages.map((p) => p.url));
      for (const id of suites) for (const s of sectionsForSuite(id, flags)) for (const i of s.items) expect(listed.has(i.url), `${id}:${i.url}`).toBe(true);
    });
  }

  it("one suite alone: each suite owns its pages and shares the common ones (the remembered suite wins there)", () => {
    expect(resolveSuite("/inbox", "recruit", { recruit: true })).toBe("recruit");
    expect(resolveSuite("/inbox", "career", { career: true })).toBe("career");
    expect(resolveSuite("/inbox", "funding", { funding: true })).toBe("funding");
    expect(resolveSuite("/bot", "career", { career: true })).toBe("outreach");
    expect(resolveSuite("/bot", "recruit", { recruit: true })).toBe("outreach");
  });

  it("Recruit and Career together: the remembered suite decides a page both list, a page only one lists decides", () => {
    const f = { funding: false, recruit: true, career: true };
    expect(suitesListing("/campaigns", f)).toEqual(["outreach", "recruit", "career"]);
    expect(resolveSuite("/campaigns", "career", f)).toBe("career");
    expect(resolveSuite("/campaigns", "recruit", f)).toBe("recruit");
    expect(suitesListing("/templates", f)).toEqual(["outreach", "recruit"]); // Career has no Message library
    expect(resolveSuite("/templates", "career", f)).toBe("outreach");
    expect(resolveSuite("/career/jobs", "recruit", f)).toBe("career");
    expect(resolveSuite("/recruit", "career", f)).toBe("recruit");
    expect(switchTarget("/career/jobs", "recruit", f)).toBe("/recruit");
    expect(switchTarget("/recruit", "career", f)).toBe("/career");
    expect(switchTarget("/campaigns", "career", f)).toBeNull();
    expect(switchTarget("/settings", "recruit", f)).toBeNull();
  });

  it("all four on: Funding, Recruit and Career keep their own pages", () => {
    const f = { funding: true, recruit: true, career: true };
    expect(resolveSuite("/raise", "career", f)).toBe("funding");
    expect(resolveSuite("/recruit/jobs/1", "funding", f)).toBe("recruit");
    expect(resolveSuite("/career/profile", "recruit", f)).toBe("career");
    expect(resolveSuite("/lists", "career", f)).toBe("career");
    expect(resolveSuite("/lists", "funding", f)).toBe("funding");
    expect(resolveSuite("/settings", "recruit", f)).toBe("recruit");
    expect(switchTarget("/raise/matches", "career", f)).toBe("/career");
    expect(switchTarget("/career", "funding", f)).toBe("/raise");
    expect(commandPages(f).filter((p) => p.group === "Recruit" || p.group === "Career").map((p) => p.url)).toEqual(["/recruit", "/career", "/career/jobs", "/career/tracker", "/career/profile"]);
  });
});

describe("Recruit agency mode (a mode of Recruit, not a suite)", () => {
  it("lists the agency pages in Recruit only, and only with Recruit on", () => {
    const on = { funding: true, recruit: true, career: true, agency: true };
    for (const p of ["/recruit/clients", "/recruit/clients/abc", "/recruit/pool", "/recruit/placements", "/recruit/find-clients"]) {
      expect(resolveSuite(p, "outreach", on), p).toBe("recruit");
      // with agency mode off the page is under Jobs (the "/recruit" prefix), with it on it lights its own entry
      expect(activeNavUrl(p, sectionsForSuite("recruit", { ...on, agency: false }))).toBe("/recruit");
      expect(activeNavUrl(p, sectionsForSuite("recruit", on))).toBe(p === "/recruit/clients/abc" ? "/recruit/clients" : p);
      expect(suitesListing(p, { ...on, recruit: false }), p).toEqual([]);
    }
    expect(enabledSuites(on)).toEqual(["outreach", "funding", "recruit", "career"]);
    // agency without Recruit changes nothing, and agency on does not change any other suite's sidebar
    for (const flags of ALL_FLAGS) {
      for (const id of enabledSuites(flags).filter((x) => x !== "recruit")) expect(sectionsForSuite(id, { ...flags, agency: true })).toBe(sectionsForSuite(id, flags));
    }
    expect(commandPages({ recruit: true, career: true, agency: true }).filter((p) => p.group === "Recruit" || p.group === "Career").map((p) => p.url)).toEqual(["/recruit", "/recruit/clients", "/recruit/pool", "/recruit/placements", "/recruit/find-clients", "/career", "/career/jobs", "/career/tracker", "/career/profile"]);
  });
});

describe("four separate suites: none needs another", () => {
  it("Career works with Recruit off, and Recruit works with Career off (own entry, own sidebar, own landing page)", () => {
    const careerOnly = { career: true };
    const recruitOnly = { recruit: true };
    expect(enabledSuites(careerOnly)).toEqual(["outreach", "career"]);
    expect(enabledSuites(recruitOnly)).toEqual(["outreach", "recruit"]);
    expect(suitesListing("/career", careerOnly)).toEqual(["career"]);
    expect(suitesListing("/recruit", recruitOnly)).toEqual(["recruit"]);
    expect(suitesListing("/recruit", careerOnly)).toEqual([]);
    expect(suitesListing("/career", recruitOnly)).toEqual([]);
    expect(suiteLanding("career")).toBe("/career");
    expect(suiteLanding("recruit")).toBe("/recruit");
    const urls = (flags: Partial<SuiteFlags>, id: SuiteId) => sectionsForSuite(id, flags).flatMap((s) => s.items.map((i) => i.url));
    expect(urls(careerOnly, "career").some((u) => u.startsWith("/recruit"))).toBe(false);
    expect(urls(recruitOnly, "recruit").some((u) => u.startsWith("/career"))).toBe(false);
    expect(urls({ recruit: true, career: true }, "career").some((u) => u.startsWith("/recruit"))).toBe(false);
    expect(urls({ recruit: true, career: true }, "recruit").some((u) => u.startsWith("/career"))).toBe(false);
    expect(switchTarget("/", "career", careerOnly)).toBeNull(); // Today is shared: stays
    expect(switchTarget("/bot", "career", careerOnly)).toBe("/career");
    expect(switchTarget("/bot", "recruit", recruitOnly)).toBe("/recruit");
  });
});

