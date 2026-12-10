import { describe, expect, it } from "vitest";
import { monitorNote } from "@/components/trends/trend-utils";

describe("monitorNote", () => {
  it("says a quiet run in plain words, not the raw server text", () => {
    const n = monitorNote("below min_item_count (3)")!;
    expect(n.kind).toBe("info");
    expect(n.text).toBe("Found fewer than 3 matching posts on the last run, so no trend was made. It tries again on the next run.");
    expect(n.text).not.toMatch(/min_item_count/);
  });
  it("copes with the count missing", () => {
    expect(monitorNote("below min_item_count")!.text).toMatch(/too few matching posts/);
  });
  it("keeps a real error as an error with its text", () => {
    expect(monitorNote("RSS fetch failed: 500")).toEqual({ kind: "error", text: "RSS fetch failed: 500" });
  });
  it("is null for nothing", () => {
    expect(monitorNote(null)).toBeNull();
    expect(monitorNote("  ")).toBeNull();
  });
});
