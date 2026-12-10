import { describe, expect, it } from "vitest";
import { BULK_ID_CHUNK, buildBulkStatements } from "../lib/lead-bulk-action.js";
import { ignoredLeadSkip, isIgnoredLead } from "../lib/lead-ignore.js";

const SHEET = "11111111-1111-4111-8111-111111111111";
const placeholders = (sql: string) => sql.split("?").length - 1;

describe("buildBulkStatements", () => {
    it("always has one value per placeholder, for every action and both ways of choosing leads", () => {
        for (const action of ["delete", "ignore", "unignore"] as const) {
            const targets = [
                { leadSheetId: SHEET, leadIds: ["a", "b", "c"] },
                { leadSheetId: SHEET, allMatching: {} },
                { leadSheetId: SHEET, allMatching: { status: "accepted,replied", q: "100%" } },
            ];
            for (const target of targets) {
                for (const st of buildBulkStatements(action, target)) expect(placeholders(st.sql)).toBe(st.params.length);
            }
        }
    });

    it("is always scoped to the lead sheet", () => {
        for (const action of ["delete", "ignore", "unignore"] as const) {
            const [st] = buildBulkStatements(action, { leadSheetId: SHEET, allMatching: { status: "accepted" } });
            expect(st.sql).toContain("lead_sheet_id = ?");
            expect(st.params).toContain(SHEET);
        }
    });

    it("splits a large selection into chunks", () => {
        const ids = Array.from({ length: BULK_ID_CHUNK + 1 }, (_, i) => `id-${i}`);
        const statements = buildBulkStatements("ignore", { leadSheetId: SHEET, leadIds: ids });
        expect(statements).toHaveLength(2);
        expect(statements[1].params.filter((p) => String(p).startsWith("id-"))).toHaveLength(1);
    });

    it("'all matching' uses the same status filter and search as the list, without the table alias", () => {
        const [st] = buildBulkStatements("delete", { leadSheetId: SHEET, allMatching: { status: "accepted", q: "ann_a" } });
        expect(st.sql).toBe("DELETE FROM leads WHERE lead_sheet_id = ? AND status = ? AND (name LIKE ? OR headline LIKE ? OR current_company LIKE ?)");
        expect(st.params).toEqual([SHEET, "accepted", "%ann\\_a%", "%ann\\_a%", "%ann\\_a%"]);
    });

    it("no filter means the whole sheet", () => {
        const [st] = buildBulkStatements("delete", { leadSheetId: SHEET, allMatching: {} });
        expect(st.sql).toBe("DELETE FROM leads WHERE lead_sheet_id = ?");
    });

    it("ignore remembers the previous state first and skips leads that are already ignored", () => {
        const [st] = buildBulkStatements("ignore", { leadSheetId: SHEET, leadIds: ["a"] });
        const save = st.sql.indexOf("ignored_previous_status = status");
        const overwrite = st.sql.indexOf("status = 'ignored'");
        expect(save).toBeGreaterThan(-1);
        expect(save).toBeLessThan(overwrite);
        expect(st.sql).toContain("status IS NULL OR status <> 'ignored'");
        expect(st.sql).toContain("process_step = 'ignored'");
    });

    it("stop ignoring restores the remembered state (pending if none) and only touches ignored leads", () => {
        const [st] = buildBulkStatements("unignore", { leadSheetId: SHEET, leadIds: ["a"] });
        expect(st.sql).toContain("COALESCE(ignored_previous_status, 'pending')");
        expect(st.sql).toContain("process_step = ignored_previous_step");
        expect(st.sql).toContain("WHERE status = 'ignored'");
        expect(st.sql.indexOf("status = COALESCE")).toBeLessThan(st.sql.indexOf("ignored_previous_status = NULL"));
    });
});

describe("lead-ignore helpers", () => {
    it("recognises only the ignored status", () => {
        expect(isIgnoredLead({ status: "ignored" })).toBe(true);
        expect(isIgnoredLead({ status: "pending" })).toBe(false);
        expect(isIgnoredLead(null)).toBe(false);
        expect(isIgnoredLead({})).toBe(false);
    });

    it("the skip result says why nothing was done", () => {
        expect(ignoredLeadSkip("l1")).toMatchObject({ success: false, skipped: true, skip_reason: "lead_ignored", lead_id: "l1" });
    });
});
