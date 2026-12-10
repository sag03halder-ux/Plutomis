import { describe, expect, it } from "vitest";
import { validateCampaignPayload } from "../lib/campaign-config.js";

describe("campaign name limits match the screens", () => {
    const name = (n: number) => "a".repeat(n);
    it("creating allows 50 characters, like the Create campaign modal, and refuses 51", () => {
        expect(validateCampaignPayload({ name: name(50) }, { creating: true })).toEqual([]);
        expect(validateCampaignPayload({ name: name(51) }, { creating: true }).map((v) => v.field)).toContain("name");
    });
    it("renaming allows 255 characters, like the campaign header, so an existing long name still saves", () => {
        expect(validateCampaignPayload({ name: name(51) })).toEqual([]);
        expect(validateCampaignPayload({ name: name(255) })).toEqual([]);
        expect(validateCampaignPayload({ name: name(256) }).map((v) => v.field)).toContain("name");
    });
    it("a payload without a name is fine on update and required on create", () => {
        expect(validateCampaignPayload({ dailyLimit: 20 })).toEqual([]);
        expect(validateCampaignPayload({}, { creating: true }).map((v) => v.field)).toContain("name");
    });
});
