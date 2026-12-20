import { describe, expect, it } from "vitest";
import { sameKeywordList, usedByLine } from "@/lib/shared-keywords";

describe("sameKeywordList", () => {
  it("compares in order and ignores case", () => {
    expect(sameKeywordList(["AI SDR", "b"], ["ai sdr", "B"])).toBe(true);
    expect(sameKeywordList(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameKeywordList(["a"], ["a", "b"])).toBe(false);
    expect(sameKeywordList([], [])).toBe(true);
  });
});

describe("usedByLine", () => {
  it("names who follows the list", () => {
    expect(usedByLine({ engagement: { accounts: 2, running: 1 }, trends: { monitors: 1, running: 0 } })).toBe(
      "Used by Engagement (2 accounts, 1 on) and Trends (1 monitor, 0 on), your posts and Pluto",
    );
  });
  it("works with nothing set up and never uses an em dash", () => {
    const s = usedByLine({ engagement: { accounts: 0, running: 0 }, trends: { monitors: 0, running: 0 } });
    expect(s).toContain("Used by your posts and Pluto");
    expect(s).not.toContain("—");
  });
});
