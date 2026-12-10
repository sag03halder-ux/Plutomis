import { describe, expect, it } from "vitest";
import { GUIDES } from "@/content/guides";
import { excerpt, searchGuides, tokenize } from "../search";

describe("tokenize", () => {
  it("lowercases, drops punctuation and accents", () => {
    expect(tokenize("  Booking, LINK! ")).toEqual(["booking", "link"]);
    expect(tokenize("Café")).toEqual(["cafe"]);
    expect(tokenize("   ")).toEqual([]);
  });
});

describe("searchGuides", () => {
  it("returns nothing for an empty query", () => {
    expect(searchGuides(GUIDES, "")).toEqual([]);
    expect(searchGuides(GUIDES, "  ")).toEqual([]);
  });

  it("finds a guide by its title first", () => {
    const hits = searchGuides(GUIDES, "troubleshooting");
    expect(hits[0]!.guide.slug).toBe("troubleshooting");
  });

  it("searches the body, not just the titles", () => {
    const hits = searchGuides(GUIDES, "midnight UTC");
    const slugs = hits.map((h) => h.guide.slug);
    expect(slugs).toContain("connect-linkedin");
    expect(slugs).toContain("keep-account-safe");
    const hit = hits.find((h) => h.guide.slug === "connect-linkedin")!;
    expect(hit.snippet).toMatch(/midnight UTC/);
    expect(hit.section).toBeTruthy();
  });

  it("matches the start of a word, so a part of a word still finds it", () => {
    expect(searchGuides(GUIDES, "campaig").map((h) => h.guide.slug)).toContain("launch-first-campaign");
  });

  it("needs every word of the query", () => {
    expect(searchGuides(GUIDES, "snooze zebra")).toEqual([]);
    expect(searchGuides(GUIDES, "snooze archive").map((h) => h.guide.slug)).toContain("handle-replies");
  });

  it("ranks a title match above a body match", () => {
    const hits = searchGuides(GUIDES, "inbox");
    expect(hits[0]!.guide.slug).toBe("handle-replies");
    expect(hits.length).toBeGreaterThan(1);
  });

  it("finds nothing for a word no guide uses (the empty state)", () => {
    expect(searchGuides(GUIDES, "kubernetes")).toEqual([]);
  });

  it("is not thrown by characters that mean something in a pattern", () => {
    expect(() => searchGuides(GUIDES, "(.*[")).not.toThrow();
    expect(searchGuides(GUIDES, "{{first_name}}").map((h) => h.guide.slug)).toContain("write-messages");
  });
});

describe("excerpt", () => {
  it("centres on the first matching word and marks the cut", () => {
    const text = `${"a ".repeat(100)}needle ${"b ".repeat(100)}`;
    const e = excerpt(text, ["needle"]);
    expect(e).toContain("needle");
    expect(e.startsWith("...")).toBe(true);
    expect(e.endsWith("...")).toBe(true);
    expect(e.length).toBeLessThan(160);
  });
  it("strips markup", () => {
    expect(excerpt("Use **bold** and [a link](/lists) here", ["link"])).toBe("Use bold and a link here");
  });
});
