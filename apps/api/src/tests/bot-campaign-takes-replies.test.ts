import { describe, expect, it } from "vitest";
import { campaignTakesReplies } from "../services/bot/campaign-bot-route.js";

// 2026-12-09 (owner): pausing a campaign stops its outreach, not the replies to people who already answered
describe("campaignTakesReplies", () => {
    it("an active or paused campaign answers replies", () => {
        expect(campaignTakesReplies({ status: "active" })).toBe(true);
        expect(campaignTakesReplies({ status: "paused" })).toBe(true);
    });
    it("a draft, finished or missing campaign does not", () => {
        for (const status of ["draft", "completed", "archived", "", null, undefined]) expect(campaignTakesReplies({ status })).toBe(false);
        expect(campaignTakesReplies(null)).toBe(false);
    });
});
