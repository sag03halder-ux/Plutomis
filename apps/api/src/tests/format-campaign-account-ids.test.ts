/**
 * Campaign "Send Connection" stopped sending after an account was toggled in the UI.
 *
 * GET /campaigns returned linkedin_account_ids as the raw longtext string '["<id>"]'. The UI
 * did `[...selectedAccountIds, accountId]`, which spreads a string into single characters, and
 * saved that back: ["[","\"","6","f",...,"<new id>"]. The campaign lost its real account list and
 * its leads stayed assigned to a deleted account.
 */
import { describe, expect, it } from "vitest";
import { formatCampaignForLegacy, parseAccountIds } from "../lib/format-campaign.js";

describe("parseAccountIds", () => {
    it("parses the stored JSON string into an array", () => {
        expect(parseAccountIds('["a","b"]')).toEqual(["a", "b"]);
    });

    it("passes arrays through and tolerates empty or bad values", () => {
        expect(parseAccountIds(["a"])).toEqual(["a"]);
        expect(parseAccountIds(null)).toEqual([]);
        expect(parseAccountIds("")).toEqual([]);
        expect(parseAccountIds("not json")).toEqual([]);
        expect(parseAccountIds('{"a":1}')).toEqual([]);
    });
});

describe("formatCampaignForLegacy", () => {
    it("returns linkedin_account_ids as an array", () => {
        const out = formatCampaignForLegacy({ id: "c1", linkedin_account_ids: '["acc-1"]' });
        expect(out.linkedin_account_ids).toEqual(["acc-1"]);
    });
});
