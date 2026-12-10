import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTEXTUAL_GUIDES, GUIDES, PATH_STEPS, SETTINGS_TAB_GUIDES, TOPICS, TOURS, guideBySlug, neighbours } from "..";
import { DIAGRAM_IDS } from "../types";
import { REGISTERED_DIAGRAM_IDS } from "@/components/guides/diagrams";
import { inlineLinks } from "@/lib/guides/inline";
import { allStrings, readingMinutes } from "@/lib/guides/text";

/** Every route the app registers (App.tsx), as matchers: ":id" matches one path segment. The test reads the real file, so it cannot drift. */
const APP = readFileSync(new URL("../../../App.tsx", import.meta.url), "utf8");
const ROUTES = [...APP.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]!).filter((p) => p !== "*");
const matchers = ROUTES.map((r) => new RegExp(`^${r.replace(/:[^/]+/g, "[^/]+")}$`));
const routeExists = (to: string) => {
  const path = to.split("?")[0]!.split("#")[0]!;
  return matchers.some((m) => m.test(path));
};

/** Every internal path the guides mention: links in text, "Try it now" buttons, the path, the tours and the contextual table. */
function allPaths(): { where: string; to: string }[] {
  const out: { where: string; to: string }[] = [];
  for (const g of GUIDES) {
    for (const s of allStrings(g)) for (const to of inlineLinks(s)) out.push({ where: `${g.slug} text`, to });
    for (const b of g.blocks) if (b.type === "tryIt") out.push({ where: `${g.slug} tryIt "${b.label}"`, to: b.to });
  }
  PATH_STEPS.forEach((s) => out.push({ where: `path ${s.id}`, to: s.to }));
  TOURS.forEach((t) => out.push({ where: `tour ${t.id}`, to: t.route }));
  CONTEXTUAL_GUIDES.forEach((c) => out.push({ where: `contextual ${c.slug}`, to: c.route }));
  return out;
}

describe("the guides", () => {
  it("are the thirteen from the plan, in reading order, with unique slugs", () => {
    expect(GUIDES.map((g) => g.slug)).toEqual([
      "welcome", "connect-linkedin", "connect-email", "build-first-list", "write-messages", "launch-first-campaign", "handle-replies",
      "meetings-and-booking", "meet-copilot", "teach-it-about-your-company", "keep-account-safe", "your-team", "troubleshooting",
    ]);
    expect(new Set(GUIDES.map((g) => g.slug)).size).toBe(GUIDES.length);
  });

  it("each belong to a known topic, and every topic has guides", () => {
    for (const g of GUIDES) expect(TOPICS.map((t) => t.id)).toContain(g.topic);
    for (const t of TOPICS) expect(GUIDES.some((g) => g.topic === t.id)).toBe(true);
  });

  it("only link to routes that exist in App.tsx", () => {
    expect(ROUTES.length).toBeGreaterThan(20);
    const missing = allPaths().filter((p) => !routeExists(p.to));
    expect(missing).toEqual([]);
  });

  it("link to guides that exist", () => {
    const bad = allPaths().filter((p) => p.to.startsWith("/guides/") && !guideBySlug(p.to.split("?")[0]!.replace("/guides/", "")));
    expect(bad).toEqual([]);
  });

  it("use only diagram ids that are registered, and register no unknown id", () => {
    const used = GUIDES.flatMap((g) => g.blocks.flatMap((b) => (b.type === "diagram" ? [b.id] : [])));
    for (const id of used) expect(REGISTERED_DIAGRAM_IDS).toContain(id);
    expect([...REGISTERED_DIAGRAM_IDS].sort()).toEqual([...DIAGRAM_IDS].sort());
  });

  it("contain no em dash anywhere a person reads", () => {
    const bad = GUIDES.flatMap((g) => allStrings(g).filter((s) => /—|–|--/.test(s)).map((s) => `${g.slug}: ${s.slice(0, 60)}`));
    expect(bad).toEqual([]);
    const meta = [...PATH_STEPS.flatMap((s) => [s.title, s.summary, s.action]), ...TOURS.flatMap((t) => [t.title, ...t.steps.flatMap((s) => [s.title, s.body])])];
    expect(meta.filter((s) => /—|–|--/.test(s))).toEqual([]);
  });

  it("never infer pronouns and never promise what cannot be promised", () => {
    const text = GUIDES.flatMap(allStrings).join("\n");
    expect(text).not.toMatch(/\b(he|she|his|hers|him)\b/i);
    expect(text).not.toMatch(/\b(guarantee[sd]?|risk[- ]free|undetectable|cannot be detected|bypass)\b/i);
  });

  it("have a heading for each section, with unique anchor ids, and at least one checklist or a stated reason", () => {
    for (const g of GUIDES) {
      const ids = g.blocks.flatMap((b) => (b.type === "heading" ? [b.id] : []));
      expect(new Set(ids).size, g.slug).toBe(ids.length);
      for (const id of ids) expect(id, `${g.slug} ${id}`).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(ids.length, g.slug).toBeGreaterThanOrEqual(2);
    }
    const withoutChecklist = GUIDES.filter((g) => !g.blocks.some((b) => b.type === "checklist")).map((g) => g.slug);
    expect(withoutChecklist).toEqual(["troubleshooting"]);
  });

  it("state a reading time within a minute of the word count", () => {
    for (const g of GUIDES) expect(Math.abs(g.minutes - readingMinutes(g)), `${g.slug}: says ${g.minutes}, counts ${readingMinutes(g)}`).toBeLessThanOrEqual(1);
  });

  it("start each \"Try it now\" with a deliberate verb and never promise an action", () => {
    for (const g of GUIDES) for (const b of g.blocks) if (b.type === "tryIt") expect(b.label, g.slug).toMatch(/^(Open|See|Run|Go to)\b/);
  });

  it("tie tours, path steps and the contextual links to real guides", () => {
    for (const s of PATH_STEPS) expect(guideBySlug(s.guide), `path ${s.id}`).toBeTruthy();
    for (const t of TOURS) {
      expect(guideBySlug(t.guide), `tour ${t.id}`).toBeTruthy();
      expect(t.steps.length).toBeGreaterThanOrEqual(3);
      for (const s of t.steps) if (s.target) expect(s.target).toMatch(/^\[data-tour="[a-z-]+"\]$/);
    }
    for (const c of CONTEXTUAL_GUIDES) expect(guideBySlug(c.slug), `contextual ${c.route}`).toBeTruthy();
    for (const slug of Object.values(SETTINGS_TAB_GUIDES)) expect(guideBySlug(slug)).toBeTruthy();
    for (const g of GUIDES) {
      if (g.tour) expect(TOURS.find((t) => t.id === g.tour)?.guide, g.slug).toBe(g.slug);
      if (g.pathStep) expect(PATH_STEPS.some((s) => s.id === g.pathStep), g.slug).toBe(true);
    }
  });

  it("cover every contextual page the plan names", () => {
    expect(CONTEXTUAL_GUIDES.map((c) => c.route).sort()).toEqual(["/accounts", "/calendar", "/campaigns", "/copilot", "/inbox", "/lists", "/settings"]);
  });

  it("link previous and next in reading order", () => {
    expect(neighbours("welcome")).toMatchObject({ prev: null, next: { slug: "connect-linkedin" } });
    expect(neighbours("troubleshooting")).toMatchObject({ prev: { slug: "your-team" }, next: null });
    expect(neighbours("nope")).toEqual({ prev: null, next: null });
  });

  it("keep the safety promises the product makes, in plain words", () => {
    const campaign = GUIDES.find((g) => g.slug === "launch-first-campaign")!;
    expect(allStrings(campaign).join(" ")).toMatch(/Start is always a deliberate click/);
    const inbox = GUIDES.find((g) => g.slug === "handle-replies")!;
    expect(allStrings(inbox).join(" ")).toMatch(/Nothing sends without your tap/);
    const copilot = GUIDES.find((g) => g.slug === "meet-copilot")!;
    expect(allStrings(copilot).join(" ")).toMatch(/cannot send a message or connection request, start, pause, resume or stop a campaign/);
  });
});
