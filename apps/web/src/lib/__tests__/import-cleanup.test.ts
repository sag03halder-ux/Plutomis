import { describe, expect, it } from "vitest";
import { CLEANUP_LONG_CHARS, CLEANUP_MAX_CHARS, cleanupOverMaxMessage, cleanupPartsSummary, cleanupProgressMessage, cleanupState } from "../docs/import-cleanup";

describe("AI tidy limits and wording", () => {
  it("a long document is no longer refused: only text over the import cap is", () => {
    expect(cleanupState("x".repeat(30_000))).toEqual({ overMax: false, long: true });
    expect(cleanupState("x".repeat(CLEANUP_MAX_CHARS))).toEqual({ overMax: false, long: true });
    expect(cleanupState("x".repeat(CLEANUP_MAX_CHARS + 1))).toEqual({ overMax: true, long: true });
    expect(cleanupState("short")).toEqual({ overMax: false, long: false });
    expect(cleanupState(" ".repeat(CLEANUP_LONG_CHARS + 5) + "a")).toEqual({ overMax: false, long: false });
  });

  it("says plainly what to do when the text is over the maximum, and shows a minute-long progress message for a long one", () => {
    expect(cleanupOverMaxMessage).toContain("150,000 characters");
    expect(cleanupOverMaxMessage).not.toMatch(/—|–/);
    expect(cleanupProgressMessage(true)).toMatch(/long document.*a minute/);
    expect(cleanupProgressMessage(false)).not.toMatch(/minute/);
  });

  it("summarises parts that were left as they were", () => {
    expect(cleanupPartsSummary({})).toBeNull();
    expect(cleanupPartsSummary({ pieces_total: 1, pieces_rejected: 1 })).toBeNull();
    expect(cleanupPartsSummary({ pieces_total: 9, pieces_rejected: 0 })).toBeNull();
    expect(cleanupPartsSummary({ pieces_total: 9, pieces_rejected: 1 })).toBe("1 of 9 parts was left as it was.");
    expect(cleanupPartsSummary({ pieces_total: 9, pieces_rejected: 3 })).toBe("3 of 9 parts were left as they were.");
  });
});
