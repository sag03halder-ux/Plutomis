/** POST /api/v1/leads/bulk-action with one lead (what the CRM lead modal sends for Ignore and Stop ignoring). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "member" };
    },
}));

const SHEET = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";

describe("POST /api/v1/leads/bulk-action for a single lead", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/leads/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.queryOne.mockResolvedValue({ id: SHEET, workspace_id: "ws-1" });
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
    });
    const post = (payload: unknown, role = "member") => app.inject({ method: "POST", url: "/api/v1/leads/bulk-action", payload: payload as any, headers: { "x-workspace-id": "ws-1", "x-test-role": role } });

    it("ignores one lead, scoped to its lead sheet, and says how many it changed", async () => {
        const res = await post({ lead_sheet_id: SHEET, action: "ignore", lead_ids: [LEAD] });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json()).toMatchObject({ success: true, action: "ignore", affected_count: 1 });
        const [sql, params] = mocks.execute.mock.calls[0]!;
        expect(sql).toContain("SET ignored_previous_status = status");
        expect(sql).toContain("lead_sheet_id = ? AND id IN (?)");
        expect(params.slice(-2)).toEqual([SHEET, LEAD]);
    });

    it("stops ignoring one lead", async () => {
        const res = await post({ lead_sheet_id: SHEET, action: "unignore", lead_ids: [LEAD] });
        expect(res.statusCode).toBe(200);
        expect(mocks.execute.mock.calls[0]![0]).toContain("COALESCE(ignored_previous_status, 'pending')");
    });

    it("a lead sheet that does not exist is a 404 and nothing is written", async () => {
        mocks.queryOne.mockResolvedValue(null);
        expect((await post({ lead_sheet_id: SHEET, action: "ignore", lead_ids: [LEAD] })).statusCode).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("a viewer cannot ignore, stop ignoring or delete", async () => {
        for (const action of ["ignore", "unignore", "delete"]) {
            const res = await post({ lead_sheet_id: SHEET, action, lead_ids: [LEAD] }, "viewer");
            expect(res.statusCode, action).toBe(403);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
