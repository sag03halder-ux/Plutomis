/** SQL for GET /api/v1/leads: scope, filters, search, sorts and stable paging. */
import { describe, expect, it } from "vitest";
import { buildLeadListQuery, resolveLeadOrder } from "../lib/lead-list-query.js";

const build = (q = {}, ws = "ws-1") => buildLeadListQuery(q, ws);

describe("scope", () => {
    it("is always limited to the workspace and joins the lead's score", () => {
        const b = build();
        expect(b.listSql).toContain("LEFT JOIN lead_scores ls ON ls.lead_id = l.id");
        expect(b.listSql).toContain("l.workspace_id = ?");
        expect(b.listParams).toEqual(["ws-1", 25, 0]);
    });
    it("adds the lead sheet, campaign and profile when given", () => {
        const b = build({ lead_sheet_id: "s", campaign_id: "c", profile_id: "p" });
        expect(b.countSql).toContain("l.lead_sheet_id = ?");
        expect(b.countSql).toContain("l.campaign_id = ?");
        expect(b.countParams).toEqual(["ws-1", "s", "c", "p"]);
    });
});

describe("status filter", () => {
    it("one status", () => {
        const b = build({ status: "accepted" });
        expect(b.countSql).toContain("l.status = ?");
        expect(b.countParams).toEqual(["ws-1", "accepted"]);
    });
    it("several statuses", () => {
        const b = build({ status: "accepted, Replied ,messaged" });
        expect(b.countSql).toContain("l.status IN (?,?,?)");
        expect(b.countParams).toEqual(["ws-1", "accepted", "replied", "messaged"]);
    });
    it("'all' and blank mean no filter", () => {
        expect(build({ status: "all" }).countSql).not.toContain("l.status");
        expect(build({ status: "" }).countSql).not.toContain("l.status");
    });
    it("ignores anything that is not a plain status name (no SQL gets through)", () => {
        const b = build({ status: "accepted,x'; DROP TABLE leads;--,Robert" });
        expect(b.countParams).toEqual(["ws-1", "accepted", "robert"]);
        expect(b.countSql).not.toContain("DROP");
    });
    it("the status counts ignore the status filter and the search (so the chips stay stable)", () => {
        const b = build({ status: "accepted", q: "ann", campaign_id: "c" });
        expect(b.statusCountsSql).toContain("GROUP BY l.status");
        expect(b.statusCountsSql).not.toContain("l.status = ?");
        expect(b.statusCountsSql).not.toContain("LIKE");
        expect(b.statusCountsParams).toEqual(["ws-1", "c"]);
    });
});

describe("search", () => {
    it("matches name, headline or company", () => {
        const b = build({ q: "  Ann " });
        expect(b.countSql).toContain("l.name LIKE ? OR l.headline LIKE ? OR l.current_company LIKE ?");
        expect(b.countParams).toEqual(["ws-1", "%Ann%", "%Ann%", "%Ann%"]);
    });
    it("matches % and _ literally", () => {
        const b = build({ q: "100%_off" });
        expect(b.countParams[1]).toBe("%100\\%\\_off%");
    });
    it("is capped in length and ignored when blank", () => {
        expect(build({ q: "x".repeat(500) }).countParams[1].length).toBe(102);
        expect(build({ q: "   " }).countSql).not.toContain("LIKE");
    });
});

describe("sorting", () => {
    it("progression: most advanced stage first", () => {
        const o = resolveLeadOrder("progression");
        expect(o).toMatch(/CASE l\.status .*WHEN 'completed' THEN 100.*WHEN 'replied' THEN 50.*WHEN 'pending' THEN 5.*END DESC/);
        expect(o).toContain("l.id ASC");
    });
    it("score: best first, unscored last", () => {
        expect(resolveLeadOrder("score")).toBe("ORDER BY (ls.total_score IS NULL) ASC, ls.total_score DESC, l.updated_at DESC, l.id ASC");
    });
    it("recent and name", () => {
        expect(resolveLeadOrder("recent")).toBe("ORDER BY l.updated_at DESC, l.id ASC");
        expect(resolveLeadOrder("name")).toBe("ORDER BY l.name ASC, l.id ASC");
    });
    it("legacy keys keep working and default to newest first", () => {
        expect(resolveLeadOrder(undefined)).toBe("ORDER BY l.created_at DESC, l.id ASC");
        expect(resolveLeadOrder("-$createdAt")).toBe("ORDER BY l.created_at DESC, l.id ASC");
        expect(resolveLeadOrder("$createdAt")).toBe("ORDER BY l.created_at ASC, l.id ASC");
        expect(resolveLeadOrder("-updatedAt")).toBe("ORDER BY l.updated_at DESC, l.id ASC");
        expect(resolveLeadOrder("status")).toBe("ORDER BY l.status ASC, l.id ASC");
    });
    it("an unknown key falls back safely (never interpolated)", () => {
        expect(resolveLeadOrder("name; DROP TABLE leads")).toBe("ORDER BY l.created_at ASC, l.id ASC");
        expect(resolveLeadOrder("score_grade")).toBe("ORDER BY l.created_at ASC, l.id ASC");
    });
    it("every order ends with a unique tie-breaker so paging cannot repeat or skip leads", () => {
        for (const key of ["progression", "score", "recent", "name", "-$createdAt", "status", undefined]) {
            expect(resolveLeadOrder(key)).toMatch(/l\.id ASC$/);
        }
    });
});

describe("paging", () => {
    it("limit is capped at 1000 and at least 1; offset never negative", () => {
        expect(build({ limit: "99999" }).limit).toBe(1000);
        expect(build({ limit: "0" }).limit).toBe(25); // 0 is falsy -> default
        expect(build({ limit: "-5" }).limit).toBe(1);
        expect(build({ offset: "-10" }).offset).toBe(0);
        expect(build({ limit: "10", offset: "30" }).listParams.slice(-2)).toEqual([10, 30]);
    });
});
