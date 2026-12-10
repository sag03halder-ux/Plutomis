import { describe, expect, it } from "vitest";
import { parseDensity } from "../density";

describe("parseDensity", () => {
  it("accepts only compact; everything else is comfortable", () => {
    expect(parseDensity("compact")).toBe("compact");
    expect(parseDensity("comfortable")).toBe("comfortable");
    expect(parseDensity(null)).toBe("comfortable");
    expect(parseDensity("tiny")).toBe("comfortable");
  });
});
