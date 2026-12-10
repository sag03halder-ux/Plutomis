import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));

import { autoApproveMinCompanies, listSightings, promoteSightings, recordSightings, reviewSightings, sightingStats } from "../services/job-title-sightings.service.js";

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.queryOne.mockResolvedValue(null); mocks.query.mockResolvedValue([]); mocks.execute.mockResolvedValue({ affectedRows: 1 });
    delete process.env.JOB_ROLES_AUTO_APPROVE_MIN_COMPANIES;
});

describe("recordSightings", () => {
    it("cleans titles, counts repeats of one company once per row, and stores them in one statement", async () => {
        const n = await recordSightings([
            { title: "Account Executive (m/f/d)", companyRef: "greenhouse:acme" }, { title: "Account Executive - Remote", companyRef: "greenhouse:acme" },
            { title: "Account Executive", companyRef: "lever:beta" }, { title: "Future Opportunities", companyRef: "lever:beta" }, { title: null, companyRef: "x" }, { title: "SDR", companyRef: "" },
        ], "greenhouse");
        expect(n).toBe(2);
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("ON DUPLICATE KEY UPDATE seen_count = seen_count + VALUES(seen_count)");
        expect(args.slice(0, 5)).toEqual(["account executive", "greenhouse:acme", "greenhouse", "Account Executive", 2]);
        expect(args[7]).toBe("account executive");
        expect(args[8]).toBe("lever:beta");
    });
    it("stores nothing for nothing, and returns 0 instead of throwing when the database fails", async () => {
        expect(await recordSightings([], "linkedin")).toBe(0);
        expect(mocks.execute).not.toHaveBeenCalled();
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        expect(await recordSightings([{ title: "Sales Manager", companyRef: "1" }], "linkedin")).toBe(0);
    });
});

describe("promotion and review", () => {
    it("promotes titles posted by enough companies, never ones already decided, and merges waiting suggestions", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 4 }).mockResolvedValueOnce({ affectedRows: 1 });
        expect(await promoteSightings(5)).toBe(4);
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("NOT EXISTS (SELECT 1 FROM job_roles r WHERE r.title_key = s.title_key AND r.scope_key = '' AND r.status IN ('approved', 'rejected'))");
        expect(sql).toContain("HAVING COUNT(DISTINCT s.company_ref) >= ?");
        expect(args[2]).toBe(5);
        expect(mocks.execute.mock.calls[1][0]).toContain("SET p.status = 'merged'");
        mocks.execute.mockClear();
        expect(await promoteSightings(0)).toBe(0);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("does not merge anything when nothing was promoted", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 0 });
        expect(await promoteSightings(3)).toBe(0);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
    });
    it("lets an admin approve with a family or dismiss, only for titles not yet decided", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 2 }).mockResolvedValueOnce({ affectedRows: 0 }).mockResolvedValueOnce({ affectedRows: 1 });
        expect(await reviewSightings("approve", ["a", "b", "a"], "admin-1", "  Sales and Revenue ")).toBe(2);
        let [sql, args] = mocks.execute.mock.calls[0];
        expect(args.slice(0, 2)).toEqual(["Sales and Revenue", "approved"]);
        expect(args.slice(-2)).toEqual(["a", "b"]);
        expect(sql).toContain("AND NOT EXISTS");
        mocks.execute.mockClear(); mocks.execute.mockResolvedValue({ affectedRows: 1 });
        await reviewSightings("dismiss", ["z"], "admin-1", "ignored family");
        [sql, args] = mocks.execute.mock.calls[0];
        expect(args.slice(0, 2)).toEqual([null, "rejected"]);
        expect(mocks.execute.mock.calls).toHaveLength(1);                            // dismissing merges nothing
        expect(await reviewSightings("approve", [], "admin-1")).toBe(0);
    });
    it("reads the automatic promotion threshold from the environment: 5 by default, 0 turns it off, junk falls back", () => {
        expect(autoApproveMinCompanies()).toBe(5);
        process.env.JOB_ROLES_AUTO_APPROVE_MIN_COMPANIES = "0"; expect(autoApproveMinCompanies()).toBe(0);
        process.env.JOB_ROLES_AUTO_APPROVE_MIN_COMPANIES = "8"; expect(autoApproveMinCompanies()).toBe(8);
        process.env.JOB_ROLES_AUTO_APPROVE_MIN_COMPANIES = "-3"; expect(autoApproveMinCompanies()).toBe(5);
        process.env.JOB_ROLES_AUTO_APPROVE_MIN_COMPANIES = "abc"; expect(autoApproveMinCompanies()).toBe(5);
    });
});

describe("listSightings and stats", () => {
    it("groups by role, most companies first, hides decided titles, and filters and pages", async () => {
        mocks.query.mockResolvedValueOnce([{ key: "gtm engineer", title: "GTM Engineer", companies: 7, seen: 12, sources: "ashby,greenhouse", last_seen: "x" }]);
        mocks.queryOne.mockResolvedValueOnce({ n: 31 });
        const out = await listSightings({ q: "gtm", minCompanies: 3, limit: 10, offset: 20 });
        expect(out.total).toBe(31);
        const [sql, args] = mocks.query.mock.calls[0];
        expect(sql).toContain("ORDER BY companies DESC, seen DESC");
        expect(sql).toContain("NOT EXISTS");
        expect(args).toEqual(["%gtm%", 3, 10, 20]);
        await listSightings({ limit: 9999 });
        expect(mocks.query.mock.calls[1][1]).toEqual([1, 200, 0]);
    });
    it("counts sightings and probed boards", async () => {
        mocks.queryOne.mockResolvedValueOnce({ titles: 900, pairs: 2400, last_seen: "t" }).mockResolvedValueOnce({ found: "42", probed: 300, last_probe: "p" });
        expect(await sightingStats()).toEqual({ titles: 900, pairs: 2400, last_seen: "t", boards_found: 42, boards_probed: 300, last_harvest_at: "p" });
    });
});
