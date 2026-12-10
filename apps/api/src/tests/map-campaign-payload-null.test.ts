/**
 * "Start campaign" failed with "Bind parameters must not contain undefined".
 *
 * startCampaign first saves the form, sending workingHours / messageTemplate / scheduleTimezone as
 * null for a fresh campaign. The mapper turned those nulls into undefined, and updateCampaign bound
 * every key of its update object, so mysql2 rejected the UPDATE.
 */
import { describe, expect, it } from "vitest";
import { mapCampaignPayloadToRow } from "../lib/map-campaign-payload.js";

describe("mapCampaignPayloadToRow with null fields", () => {
    const row = mapCampaignPayloadToRow({
        name: "c",
        workingHours: null,
        messageTemplate: null,
        scheduleTimezone: null,
        keywords: null,
        selectedFilters: null,
    });

    it("never produces undefined values", () => {
        expect(Object.values(row).filter((v) => v === undefined)).toEqual([]);
    });

    it("clears nullable columns with null", () => {
        expect(row.workingHours).toBeNull();
        expect(row.messageTemplate).toBeNull();
        expect(row.keywords).toBeNull();
        expect(row.selectedFilters).toBeNull();
    });

    it("leaves the timezone alone instead of nulling it", () => {
        expect("scheduleTimezone" in row).toBe(false);
    });

    it("still stringifies objects", () => {
        expect(mapCampaignPayloadToRow({ workingHours: { a: 1 } }).workingHours).toBe('{"a":1}');
    });
});
