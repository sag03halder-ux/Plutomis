import { describe, it, expect } from "vitest";
import { lowReasoning, plainHyphens, postProcessComment, stripDashes } from "../services/ai/groq.js";

describe("postProcessComment", () => {
  it("turns the non-breaking hyphen the model emits into a plain hyphen", () => {
    expect(postProcessComment("Dropping the take‑home test cut time‐to‑hire.")).toBe("Dropping the take-home test cut time-to-hire.");
  });
  it("still removes em and en dashes and collapses whitespace", () => {
    expect(postProcessComment("Fast — and cheap\n\nenough – mostly")).toBe("Fast, and cheap enough, mostly");
  });
});

describe("lowReasoning", () => {
  it("asks gpt-oss models for low reasoning effort (otherwise ~1,300 tokens go to thinking and replies come back empty)", () => {
    expect(lowReasoning("openai/gpt-oss-120b")).toEqual({ reasoning_effort: "low" });
    expect(lowReasoning("openai/gpt-oss-20b")).toEqual({ reasoning_effort: "low" });
  });
  it("sends nothing for other models, which would reject the parameter", () => {
    expect(lowReasoning("llama-3.3-70b-versatile")).toEqual({});
    expect(lowReasoning(undefined)).toEqual({});
  });
});

describe("plainHyphens", () => {
  it("replaces U+2010 and U+2011 only", () => {
    expect(plainHyphens("take\u2011home and well\u2010known and a-b")).toBe("take-home and well-known and a-b");
    expect(plainHyphens(undefined)).toBe("");
  });
});

describe("stripDashes", () => {
  it("replaces em and en dashes with commas and tidies spacing", () => {
    expect(stripDashes("Fast \u2014 and cheap \u2013 mostly")).toBe("Fast, and cheap, mostly");
  });
  it("keeps a numeric range as a hyphen", () => {
    expect(stripDashes("Open 9\u20135, 2020\u20142021")).toBe("Open 9-5, 2020-2021");
  });
  it("leaves plain hyphens and empty input alone", () => {
    expect(stripDashes("take-home")).toBe("take-home");
    expect(stripDashes(undefined)).toBe("");
  });
});
