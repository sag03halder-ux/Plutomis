/**
 * CSV import must accept Sales Navigator lead URLs, not only /in/ profile URLs.
 *
 * A Sales Navigator export has a "Sales Navigator URL" column like
 *   https://www.linkedin.com/sales/lead/ACwAAC6s...,NAME_SEARCH,h2Q6
 * Every such row used to be rejected as "Invalid LinkedIn URL", so importing the file into a
 * Custom List sheet failed outright. The lead id is the profile id, which is how the Sales
 * Navigator import already stores these leads.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("node-appwrite", () => ({ Client: vi.fn(), Storage: vi.fn() }));
vi.mock("../services/lib/appwrite-sync.js", () => ({
    syncLeadSheetToAppwrite: vi.fn(),
    syncLeadsToAppwrite: vi.fn(),
}));

import { extractProfileIdFromUrl } from "../services/import-csv-leads.service.js";

describe("extractProfileIdFromUrl", () => {
    it("reads the id from a regular profile URL", () => {
        expect(extractProfileIdFromUrl("https://www.linkedin.com/in/john-doe/?utm=1")).toBe("john-doe");
    });

    it("reads the lead id from a Sales Navigator lead URL", () => {
        expect(
            extractProfileIdFromUrl(
                "https://www.linkedin.com/sales/lead/ACwAAC6snfkBgWoA2H-J616Rt8yD2O20HaDY8FQ,NAME_SEARCH,h2Q6",
            ),
        ).toBe("ACwAAC6snfkBgWoA2H-J616Rt8yD2O20HaDY8FQ");
    });

    it("handles a Sales Navigator URL without the search suffix", () => {
        expect(extractProfileIdFromUrl("https://www.linkedin.com/sales/lead/ACwAAB7Vmk0BYRfYG1doqeH")).toBe(
            "ACwAAB7Vmk0BYRfYG1doqeH",
        );
    });

    it("rejects non-LinkedIn and empty values", () => {
        expect(extractProfileIdFromUrl("https://example.com/in/john")).toBeNull();
        expect(extractProfileIdFromUrl("")).toBeNull();
    });
});
