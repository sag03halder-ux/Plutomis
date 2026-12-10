import { describe, expect, it } from "vitest";
import { createLeadToCampaignResolver } from "../lib/campaign-resolver.js";

const A = { id: "camp-a", leadSheetId: "sheet-1" };
const B = { id: "camp-b", leadSheetId: "sheet-1" }; // shares the sheet with A
const C = { id: "camp-c", leadSheetId: "sheet-2" };

describe("createLeadToCampaignResolver", () => {
    const { resolve } = createLeadToCampaignResolver([A, B, C] as any);

    it("resolves a lead through its sheet when only one campaign uses it", () => {
        expect(resolve({ leadSheetId: "sheet-2", campaignId: null } as any)?.id).toBe("camp-c");
    });

    it("uses the lead's own campaign when the sheet is shared (it used to be skipped by every cron)", () => {
        expect(resolve({ leadSheetId: "sheet-1", campaignId: "camp-b" } as any)?.id).toBe("camp-b");
        expect(resolve({ leadSheetId: "sheet-1", campaignId: "camp-a" } as any)?.id).toBe("camp-a");
    });

    it("stays ambiguous (null) for a lead on a shared sheet that belongs to no campaign yet", () => {
        expect(resolve({ leadSheetId: "sheet-1", campaignId: null } as any)).toBeNull();
        expect(resolve({ leadSheetId: "sheet-1", campaignId: "not-active" } as any)).toBeNull();
    });
});
