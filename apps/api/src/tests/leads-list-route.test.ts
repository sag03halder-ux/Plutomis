/** GET /api/v1/leads: the pager's total, scores, per-status counts and filters, end to end through the route. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {} }));

const row = (i, over = {}) => ({
    id: `lead-${i}`, workspace_id: "ws", lead_sheet_id: "sheet", campaign_id: null, name: `Lead ${i}`, headline: "CEO",
    status: "pending", created_at: new Date("2026-10-01T00:00:00Z"), updated_at: new Date("2026-10-02T00:00:00Z"),
    total_score: null, score_grade: null, ...over,
});

describe("GET /api/v1/leads", () => {
    let app;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/leads/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });

    beforeEach(() => {
        mocks.queryOne.mockReset();
        mocks.query.mockReset();
        mocks.queryOne.mockResolvedValue({ count: 36 });
        mocks.query.mockImplementation(async (sql) =>
            sql.includes("GROUP BY l.status") ? [{ status: "pending", n: 10 }, { status: "accepted", n: "26" }] : [row(1), row(2, { total_score: "82", score_grade: "hot" })],
        );
    });

    const get = (qs) => app.inject({ method: "GET", url: `/api/v1/leads?workspace_id=ws${qs ? `&${qs}` : ""}` });

    it("returns the SERVER's total, not the size of the page (36 leads, 25 per page -> 36)", async () => {
        const res = await get("limit=25&offset=0");
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, total: 36 });
        expect(res.json().data).toHaveLength(2);
    });

    it("exposes each lead's score from lead_scores (null until scored)", async () => {
        const [a, b] = (await get("")).json().data;
        expect(a).toMatchObject({ id: "lead-1", total_score: null, score_grade: null });
        expect(b).toMatchObject({ id: "lead-2", total_score: 82, score_grade: "hot" });
    });

    it("status counts only when asked for, as numbers", async () => {
        expect((await get("")).json().status_counts).toBeUndefined();
        expect((await get("include_counts=1")).json().status_counts).toEqual({ pending: 10, accepted: 26 });
    });

    it("applies the status filter, search and sort to both the page and the total", async () => {
        await get("status=accepted&q=ann&orderBy=score&limit=10&offset=20");
        const list = mocks.query.mock.calls.find(([sql]) => sql.includes("LEFT JOIN lead_scores"));
        expect(list[0]).toContain("l.status = ?");
        expect(list[0]).toContain("LIKE");
        expect(list[0]).toContain("ls.total_score DESC");
        expect(list[1].slice(-2)).toEqual([10, 20]);
        const count = mocks.queryOne.mock.calls[0];
        expect(count[0]).toContain("l.status = ?");
        expect(count[1]).toEqual(["ws", "accepted", "%ann%", "%ann%", "%ann%"]);
    });

    it("every page is ordered with a unique tie-breaker (stable paging)", async () => {
        await get("limit=25&offset=25");
        const list = mocks.query.mock.calls.find(([sql]) => sql.includes("LEFT JOIN lead_scores"));
        expect(list[0]).toMatch(/l\.id ASC LIMIT \? OFFSET \?/);
    });
});
