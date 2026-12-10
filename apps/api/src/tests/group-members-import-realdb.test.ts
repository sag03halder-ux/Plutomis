/**
 * The LinkedIn group members importer on a real database. Its INSERT named 18 columns, had 19 placeholders and passed 20 values, so MariaDB
 * refused every row; the error was logged at info level and swallowed, and the import still finished as "completed" with nobody added.
 *
 * Real database, the real importer and dedup. Only Unipile (fetch), the account resolver and the Appwrite mirror are faked.
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-grp", row: { id: "x" } }) }));
vi.mock("../services/lib/appwrite-sync.js", () => ({ syncLeadSheetToAppwrite: vi.fn(), syncCampaignToAppwrite: vi.fn(), syncLeadsToAppwrite: vi.fn() }));

const member = (n: number, over: Record<string, any> = {}) => ({
    id: `ACoGRP${n}`, member_urn: `urn:li:member:${n}`, name: `Group Person${n}`, headline: `Founder ${n}`,
    profile_url: `https://www.linkedin.com/in/gp${n}`, location: "Berlin", shared_connections_count: n, ...over,
});

describe.skipIf(!URL_)("LinkedIn group members import", () => {
    let execute: any, query: any, queryOne: any, closePool: any, autoImportGroupMembers: any;
    let F: Fixture;
    const realFetch = globalThis.fetch;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let SHEET: string;
    const leadsOf = (sheet: string) => query(`SELECT profile_id, name, first_name, last_name, headline, location, shared_connections_count, status, has_connection_note, workspace_id FROM leads WHERE lead_sheet_id = ? ORDER BY profile_id`, [sheet]);
    const run = (target = 10) => autoImportGroupMembers(null, { target_count: target, lead_sheet_id: SHEET, search_params: { group_url: "1234567", account_id: "uni-grp" } }, log);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ autoImportGroupMembers } = await import("../services/auto-import-group-members.service.js"));
        F = sopFixture("grp", { execute, query, queryOne });
        await F.seed();
    });
    afterAll(async () => {
        globalThis.fetch = realFetch;
        if (SHEET) await execute(`DELETE FROM leads WHERE lead_sheet_id = ?`, [SHEET]);
        await F?.cleanup();
        await closePool?.();
    });
    beforeEach(async () => {
        log.warn.mockClear();
        SHEET = `sheet-grp-${randomUUID().slice(0, 8)}`;
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, lead_count) VALUES (?, ?, 'Group test', 'linkedin_group', 'linkedin_group', 0)`, [SHEET, F.WS]);
    });

    it("adds every group member as a lead in the list", async () => {
        globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [member(1), member(2)], cursor: null }) })) as any;
        const res = await run();
        expect(res.success).toBe(true);
        const rows = await leadsOf(SHEET);
        expect(rows.map((r: any) => r.profile_id)).toEqual(["ACoGRP1", "ACoGRP2"]);
        expect(rows[0]).toMatchObject({ name: "Group Person1", first_name: "Group", last_name: "Person1", headline: "Founder 1", location: "Berlin", shared_connections_count: 1, status: "pending", workspace_id: F.WS });
        expect(log.warn).not.toHaveBeenCalled();
        expect(Number((await queryOne(`SELECT lead_count n FROM lead_sheets WHERE id = ?`, [SHEET])).n)).toBe(2);
    }, 60_000);

    it("does not import the same person twice", async () => {
        globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [member(3), member(3), member(4)], cursor: null }) })) as any;
        await run();
        globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [member(3), member(4)], cursor: null }) })) as any;
        await run();
        expect((await leadsOf(SHEET)).map((r: any) => r.profile_id)).toEqual(["ACoGRP3", "ACoGRP4"]);
    }, 60_000);
});
