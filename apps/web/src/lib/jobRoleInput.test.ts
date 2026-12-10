import { describe, expect, it } from "vitest";
import { applySuggestion, currentSegment, keywordList, shouldSearch } from "./jobRoleInput";

describe("currentSegment", () => {
  it("is what follows the last comma, or the whole text", () => {
    expect(currentSegment("head of sa")).toBe("head of sa");
    expect(currentSegment("head of sales, lead gen")).toBe("lead gen");
    expect(currentSegment("head of sales, ")).toBe("");
    expect(currentSegment("")).toBe("");
  });
});

describe("applySuggestion", () => {
  it("replaces the entry being typed and leaves room for the next one", () => {
    expect(applySuggestion("head of sa", "Head of Sales")).toBe("Head of Sales, ");
    expect(applySuggestion("Head of Sales, lead gen", "Lead Generation Specialist")).toBe("Head of Sales, Lead Generation Specialist, ");
  });
  it("adds no trailing comma once the fifth keyword is in", () => {
    expect(applySuggestion("a, b, c, d, e", "Sales Director")).toBe("a, b, c, d, Sales Director");
  });
});

describe("keywordList and shouldSearch", () => {
  it("splits and trims the entries", () => expect(keywordList(" a ,, b ,")).toEqual(["a", "b"]));
  it("searches only when the entry being typed has two characters", () => {
    expect(shouldSearch("h")).toBe(false);
    expect(shouldSearch("he")).toBe(true);
    expect(shouldSearch("head of sales, ")).toBe(false);
    expect(shouldSearch("head of sales, l")).toBe(false);
    expect(shouldSearch("head of sales, le")).toBe(true);
  });
});
