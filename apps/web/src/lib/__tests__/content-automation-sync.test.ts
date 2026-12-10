import { describe, expect, it } from "vitest";
import { keywordsOutOfSync } from "@/lib/content-automation-sync";

const state = (over: any = {}) => ({ exists: true, settings: { keywords: ["a", "b", "c"] }, targets: { monitor: { keyword_count: 3 }, feed: [{ keyword_count: 3 }] }, ...over });

describe("keywordsOutOfSync", () => {
  it("is false when the monitor and the feed follow the saved list", () => {
    expect(keywordsOutOfSync(state())).toBe(false);
  });
  it("is true when the monitor follows another list (Save must be available then)", () => {
    expect(keywordsOutOfSync(state({ targets: { monitor: { keyword_count: 5 }, feed: [] } }))).toBe(true);
  });
  it("is true when one feed row differs", () => {
    expect(keywordsOutOfSync(state({ targets: { monitor: null, feed: [{ keyword_count: 3 }, { keyword_count: 1 }] } }))).toBe(true);
  });
  it("is false before the first save and without targets", () => {
    expect(keywordsOutOfSync(state({ exists: false, targets: { monitor: { keyword_count: 9 }, feed: [] } }))).toBe(false);
    expect(keywordsOutOfSync(state({ targets: { monitor: null, feed: [] } }))).toBe(false);
  });
});
