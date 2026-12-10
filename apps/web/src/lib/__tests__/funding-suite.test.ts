import { describe, expect, it } from "vitest";
import {
  FUNDING_SECTIONS,
  NAV_ALL,
  NAV_SECTIONS,
  activeNavUrl,
  commandPages,
  sectionsForSuite,
  suiteOwningPath,
} from "@/components/nav-config";
import { parseSuite, resolveSuite, suiteLanding, switchTarget } from "@/lib/funding-suite";
import { titleForPath } from "@/lib/page-title";

const FUNDING_ON = { funding: true };

const urls = (sections: { items: { url: string }[] }[]) => sections.flatMap((s) => s.items.map((i) => i.url));
const titles = (sections: { items: { title: string }[] }[]) => sections.flatMap((s) => s.items.map((i) => i.title));

describe("flag off: the app is as it was", () => {
  it("has one suite, and it is NAV_SECTIONS, with no VC fund directory anywhere (it is a Funding page: suite access)", () => {
    expect(sectionsForSuite("outreach", { funding: false })).toBe(NAV_SECTIONS);
    expect(sectionsForSuite("funding", { funding: false })).toBe(NAV_SECTIONS);
    expect(titles(NAV_SECTIONS)).not.toContain("VC funds");
    expect(urls(NAV_SECTIONS)).not.toContain("/funds");
  });
  it("always resolves to Outreach, whatever is remembered or opened", () => {
    expect(resolveSuite("/raise/matches", "funding", { funding: false })).toBe("outreach");
    expect(resolveSuite("/funds", "funding", { funding: false })).toBe("outreach");
    expect(resolveSuite("/", null, { funding: false })).toBe("outreach");
  });
  it("the command menu lists exactly the sidebar pages, no Funding group", () => {
    const pages = commandPages({ funding: false });
    expect(pages.map((p) => p.url)).toEqual(urls(NAV_ALL));
    expect(pages.some((p) => p.group.startsWith("Funding"))).toBe(false);
    expect(pages.some((p) => p.url.startsWith("/raise"))).toBe(false);
    expect(pages.some((p) => p.url.startsWith("/funds"))).toBe(false);
  });
});

describe("flag on: the two sidebars", () => {
  const outreach = sectionsForSuite("outreach", { funding: true });
  const funding = sectionsForSuite("funding", { funding: true });

  it("moves VC funds out of Outreach and into Funding > Discover as Investors, same URL", () => {
    expect(urls(outreach)).not.toContain("/funds");
    expect(titles(outreach)).not.toContain("VC funds");
    const discover = funding.find((s) => s.label === "Discover")!;
    expect(discover.items.map((i) => [i.title, i.url])).toContainEqual(["Investors", "/funds"]);
  });
  it("Outreach keeps everything else, in the same groups and order", () => {
    expect(outreach.map((s) => s.label)).toEqual(["", "Outreach", "Automation", "Workspace"]);
    const expected = urls(NAV_SECTIONS).filter((u) => u !== "/funds");
    expect(urls(outreach)).toEqual(expected);
  });
  it("Funding has four groups counting the top one, as the nav rule says, and about 14 links at most", () => {
    expect(funding.map((s) => s.label)).toEqual(["", "Raise", "Discover", "Workspace"]);
    expect(funding.length).toBe(NAV_SECTIONS.length);
    expect(funding.find((s) => s.label === "Raise")!.items.map((i) => i.url)).toEqual(["/raise", "/raise/profile", "/raise/matches", "/raise/pipeline"]);
    const visible = funding.filter((s) => !s.collapsible || s.defaultOpen).flatMap((s) => s.items);
    expect(visible.length).toBeLessThanOrEqual(14);
  });
  it("the shared groups are the same objects' items: top group and Workspace entries", () => {
    expect(funding[0]).toBe(NAV_SECTIONS[0]);
    const ws = funding.find((s) => s.label === "Workspace")!;
    expect(ws.collapsible).toBe(true);
    expect(ws.defaultOpen).toBe(false);
    expect(titles([ws]).slice(0, 2)).toEqual(["People", "Campaigns"]);
    expect(titles([ws])).toEqual(expect.arrayContaining(titles([NAV_SECTIONS.find((s) => s.label === "Workspace")!])));
  });
  it("no URL and no shortcut is used twice inside a suite", () => {
    for (const sections of [outreach, funding]) {
      const u = urls(sections);
      expect(new Set(u).size).toBe(u.length);
      const sc = sections.flatMap((s) => s.items.map((i) => i.shortcut)).filter(Boolean);
      expect(new Set(sc).size).toBe(sc.length);
    }
  });
  it("no sidebar text has an em dash", () => {
    for (const s of FUNDING_SECTIONS) {
      expect(s.label).not.toMatch(/—/);
      for (const i of s.items) expect(`${i.title} ${i.keywords ?? ""}`).not.toMatch(/—/);
    }
  });
});

describe("the command menu covers both suites", () => {
  const pages = commandPages({ funding: true });
  it("lists every page of both sidebars once", () => {
    const all = new Set([...urls(sectionsForSuite("outreach", { funding: true })), ...urls(sectionsForSuite("funding", { funding: true })), ...urls(NAV_ALL.slice(4))]);
    expect(new Set(pages.map((p) => p.url))).toEqual(all);
    expect(pages.length).toBe(all.size);
  });
  it("names the Funding groups and keeps Outreach-only pages", () => {
    const by = (u: string) => pages.find((p) => p.url === u)!;
    expect(by("/raise/matches").group).toBe("Funding · Raise");
    expect(by("/funds").group).toBe("Funding · Discover");
    expect(by("/funds").title).toBe("Investors");
    expect(by("/templates").group).toBe("Outreach");
    expect(by("/accounts").group).toBe("Outreach");
    expect(by("/campaigns").group).toBe("Outreach");
    expect(pages.some((p) => p.title === "VC funds")).toBe(false);
  });
});

describe("which suite a path shows", () => {
  it("the address wins over the memory", () => {
    expect(resolveSuite("/raise", "outreach", { funding: true })).toBe("funding");
    expect(resolveSuite("/raise/matches", "outreach", { funding: true })).toBe("funding");
    expect(resolveSuite("/funds", "outreach", { funding: true })).toBe("funding");
    expect(resolveSuite("/funds/some-fund", "outreach", { funding: true })).toBe("funding");
    expect(resolveSuite("/templates", "funding", { funding: true })).toBe("outreach");
    expect(resolveSuite("/bot/review", "funding", { funding: true })).toBe("outreach");
  });
  it("a page both suites list keeps the remembered suite", () => {
    for (const path of ["/", "/inbox", "/lists", "/lists/abc", "/crm/people", "/campaigns", "/calendar", "/tasks"]) {
      expect(suiteOwningPath(path)).toBeNull();
      expect(resolveSuite(path, "funding", { funding: true })).toBe("funding");
      expect(resolveSuite(path, "outreach", { funding: true })).toBe("outreach");
    }
  });
  it("a page neither lists (Settings, Posts) keeps the remembered suite, Outreach when none", () => {
    expect(resolveSuite("/settings", "funding", { funding: true })).toBe("funding");
    expect(resolveSuite("/posts", null, { funding: true })).toBe("outreach");
  });
  it("defaults to Outreach with no memory", () => {
    expect(resolveSuite("/", null, { funding: true })).toBe("outreach");
  });
  it("ignores an unknown remembered value", () => {
    expect(parseSuite("funding")).toBe("funding");
    expect(parseSuite("outreach")).toBe("outreach");
    expect(parseSuite("raise")).toBeNull();
    expect(parseSuite("")).toBeNull();
    expect(parseSuite(null)).toBeNull();
  });
});

describe("switching suite", () => {
  it("stays on a page the other suite also lists, or one neither lists", () => {
    expect(switchTarget("/inbox", "funding", FUNDING_ON)).toBeNull();
    expect(switchTarget("/campaigns", "funding", FUNDING_ON)).toBeNull();
    expect(switchTarget("/lists/abc", "funding", FUNDING_ON)).toBeNull();
    expect(switchTarget("/settings", "funding", FUNDING_ON)).toBeNull();
    expect(switchTarget("/posts", "outreach", FUNDING_ON)).toBeNull();
  });
  it("opens the landing page when the page belongs to the suite being left", () => {
    expect(switchTarget("/templates", "funding", FUNDING_ON)).toBe("/raise");
    expect(switchTarget("/bot", "funding", FUNDING_ON)).toBe("/raise");
    expect(switchTarget("/raise/matches", "outreach", FUNDING_ON)).toBe("/");
    expect(switchTarget("/funds/some-fund", "outreach", FUNDING_ON)).toBe("/");
  });
  it("lands on Raise home for Funding and Today for Outreach", () => {
    expect(suiteLanding("funding")).toBe("/raise");
    expect(suiteLanding("outreach")).toBe("/");
  });
});

describe("highlighting and titles", () => {
  const funding = sectionsForSuite("funding", { funding: true });
  it("lights the right item on the funding pages", () => {
    expect(activeNavUrl("/raise", funding)).toBe("/raise");
    expect(activeNavUrl("/raise/profile", funding)).toBe("/raise/profile"); // the Profile page lights Profile, not Raise home
    expect(activeNavUrl("/raise/matches", funding)).toBe("/raise/matches");
    expect(activeNavUrl("/raise/pipeline", funding)).toBe("/raise/pipeline");
    expect(activeNavUrl("/funds/abc", funding)).toBe("/funds");
    expect(activeNavUrl("/lists/abc", funding)).toBe("/lists");
  });
  it("titles the funding routes", () => {
    expect(titleForPath("/raise")).toBe("Raise");
    expect(titleForPath("/raise/profile")).toBe("Your round");
    expect(titleForPath("/raise/matches")).toBe("Matches");
    expect(titleForPath("/raise/pipeline")).toBe("Pipeline");
    expect(titleForPath("/funds")).toBe("VC funds");
  });
});
