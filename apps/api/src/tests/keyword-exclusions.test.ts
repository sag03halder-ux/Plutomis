import { describe, expect, it } from "vitest";
import { cleanExcludedKeywords, withKeywordExclusions } from "../lib/keyword-exclusions.js";

describe("withKeywordExclusions", () => {
    it("appends NOT terms to the keyword query", () => {
        expect(withKeywordExclusions("CEO", ["assistant", "intern"])).toBe('CEO NOT "assistant" NOT "intern"');
    });

    it("keeps OR queries together so the exclusion applies to all of them", () => {
        expect(withKeywordExclusions("founder OR owner", ["agency"])).toBe('(founder OR owner) NOT "agency"');
    });

    it("leaves a query alone when there is nothing to exclude, or nothing to exclude from", () => {
        expect(withKeywordExclusions("CEO", [])).toBe("CEO");
        expect(withKeywordExclusions("CEO", undefined)).toBe("CEO");
        expect(withKeywordExclusions("", ["x"])).toBeUndefined();
        expect(withKeywordExclusions(undefined, ["x"])).toBeUndefined();
    });

    it("cannot be broken out of with quotes or control characters", () => {
        expect(withKeywordExclusions("CEO", ['bad" OR "all', "a\nb"])).toBe('CEO NOT "bad OR all" NOT "a b"');
    });
});

describe("cleanExcludedKeywords", () => {
    it("trims, de-duplicates (case-insensitively), drops blanks and non-strings, and caps the list", () => {
        expect(cleanExcludedKeywords([" Intern ", "intern", "", null, 5, "Sales"])).toEqual(["Intern", "5", "Sales"]);
        expect(cleanExcludedKeywords("not an array")).toEqual([]);
        expect(cleanExcludedKeywords(Array.from({ length: 50 }, (_, i) => `w${i}`))).toHaveLength(20);
    });
});
