import { describe, expect, it } from "vitest";
import { keywordMatcher } from "../services/trends/utils/keyword-match.js";

describe("trend monitor keyword match", () => {
    it("a short keyword no longer matches letters inside other words", () => {
        const m = keywordMatcher(["ai"]);
        expect(m("Tesla shareholders urged to vote against board Chair Denholm")).toEqual([]);
        expect(m("Walmart raises outlook again after a solid quarter, analysts said")).toEqual([]);
        expect(m("Survey: Consumers aren't ready for AI agents to make purchases")).toEqual(["ai"]);
        expect(m("Pony AI's sales beat estimates")).toEqual(["ai"]);
    });

    it("every word of a phrase must appear, in any order, singular or plural", () => {
        const m = keywordMatcher(["freight brokerage", "trucking company", "logistics operations"]);
        expect(m("Brokerages are squeezed as freight rates fall")).toEqual(["freight brokerage"]);
        expect(m("Freight rates fall again")).toEqual([]);
        expect(m("The trucking companies that survived the downturn")).toEqual(["trucking company"]);
        expect(m("As logistics operators look to 2027, operations teams face high costs")).toEqual(["logistics operations"]);
    });

    it("ignores joining words, punctuation and case", () => {
        const m = keywordMatcher(["LinkedIn and email", "service based business", "follow-ups", "B2B services"]);
        expect(m("How to mix email and LinkedIn in one sequence")).toEqual(["linkedin and email"]);
        expect(m("Pricing for a service business")).toEqual(["service based business"]);
        expect(m("Three follow ups that get replies")).toEqual(["follow-ups"]);
        expect(m("What B2B service firms get wrong")).toEqual(["b2b services"]);
    });

    it("keeps double-s words whole and skips empty keywords", () => {
        const m = keywordMatcher(["business", "", "  ", "and"]);
        expect(m("Small businesses upbeat about holiday peak")).toEqual(["business"]);
        expect(m("A busines plan")).toEqual([]);
    });
});
