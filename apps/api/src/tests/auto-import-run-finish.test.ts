/**
 * The import history row of an importer that keeps working after it answered (LinkedIn search, LinkedIn URL, post engagers) was written as
 * "started" and never closed: it read "Running in the background" for ever. The importer now reports how it ended and the row gets the
 * final status and the number of people added. Importers that finish before they answer record their end at once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({
    query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(),
    autoImportLeads: vi.fn(), autoImportLeadsFromUrl: vi.fn(), autoImportPostEngagers: vi.fn(), autoImportGroupMembers: vi.fn(), importExistingConnections: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: "ws-1", role: "member" }; } }));
vi.mock("../services/auto-import-leads.service.js", () => ({ autoImportLeads: mocks.autoImportLeads }));
vi.mock("../services/auto-import-leads-from-url.service.js", () => ({ autoImportLeadsFromUrl: mocks.autoImportLeadsFromUrl }));
vi.mock("../services/auto-import-post-engagers.service.js", () => ({ autoImportPostEngagers: mocks.autoImportPostEngagers }));
vi.mock("../services/auto-import-group-members.service.js", () => ({ autoImportGroupMembers: mocks.autoImportGroupMembers }));
vi.mock("../services/import-existing-connections.service.js", () => ({ importExistingConnections: mocks.importExistingConnections }));

const SHEET = "11111111-1111-4111-8111-111111111111";
const settle = () => new Promise((r) => setTimeout(r, 10));

describe("import history rows of background importers", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/leads-extended/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.query.mockResolvedValue([]);
        // the list and the account the requests name are this workspace's own (the routes check both before importing)
        mocks.queryOne.mockImplementation(async (sql: string, params: unknown[]) => {
            if (/FROM lead_sheets WHERE id = \? AND workspace_id = \?/.test(sql)) return params[1] === "ws-1" ? { id: params[0] } : null;
            if (/FROM linkedin_accounts/.test(sql) && params.includes("ws-1")) return { id: params[0], account_id: params[0], workspace_id: "ws-1", removed_at: null, status: "active" };
            return null;
        });
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
    });
    const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as any });
    const search = { target_count: 50, search_params: { keywords: "ceo" }, lead_sheet_id: SHEET };
    const inserted = () => mocks.execute.mock.calls.filter(([q]) => String(q).startsWith("INSERT INTO import_runs"));
    const finished = () => mocks.execute.mock.calls.filter(([q]) => String(q).includes("UPDATE import_runs SET status = ?, created_count = COALESCE"));

    it("LinkedIn search: opens the run as started, then closes it as completed with the number of people added", async () => {
        let report: any;
        mocks.autoImportLeads.mockImplementation(async (_db: any, input: any) => { report = input.onSettled; return { success: true, message: "started" }; });
        const res = await post("/api/v1/leads/auto-import", search);
        expect(res.statusCode, res.body).toBe(200);
        expect(inserted()).toHaveLength(1);
        expect(inserted()[0]![1][5]).toBe("started");
        expect(finished()).toHaveLength(0);
        report({ status: "completed", created_count: 37 });
        await settle();
        expect(finished()).toHaveLength(1);
        const [sql, args] = finished()[0]!;
        expect(String(sql)).toContain("status = 'started'");
        expect([args[0], args[1], args[2]]).toEqual(["completed", 37, null]);
        expect(args[5]).toBe("ws-1");
        expect(args[4]).toBe(inserted()[0]![1][0]);
    });

    it("LinkedIn URL: a failed import closes the run as failed with the error and what got in", async () => {
        let report: any;
        mocks.autoImportLeadsFromUrl.mockImplementation(async (_db: any, input: any) => { report = input.onSettled; return { success: true }; });
        await post("/api/v1/leads/auto-import-url", { target_count: 20, search_params: { account_id: "a1", url: "https://www.linkedin.com/search/results/people/?keywords=x" }, lead_sheet_id: SHEET });
        report({ status: "failed", created_count: 4, error: "LinkedIn asked us to slow down (429). Try again in a few minutes." });
        await settle();
        const [, args] = finished()[0]!;
        expect([args[0], args[1], args[2]]).toEqual(["failed", 4, "LinkedIn asked us to slow down (429). Try again in a few minutes."]);
    });

    it("post engagers: an importer that ends before the route has recorded the run still closes it", async () => {
        mocks.autoImportPostEngagers.mockImplementation(async (_db: any, input: any) => { input.onSettled({ status: "completed", created_count: 9 }); return { success: true, imported_count: 9 }; });
        await post("/api/v1/leads/import-post-engagers", { target_count: 10, account_id: "a1", social_id: "s1", lead_sheet_id: SHEET });
        await settle();
        expect(inserted()).toHaveLength(1);
        expect(finished()).toHaveLength(1);
        expect(finished()[0]![1][1]).toBe(9);
    });

    it("an importer that refuses to start is recorded as failed and never as started", async () => {
        mocks.autoImportLeads.mockResolvedValue({ success: false, error: "No account" });
        await post("/api/v1/leads/auto-import", search);
        expect(inserted()[0]![1][5]).toBe("failed");
    });

    it("an importer that throws leaves no run behind and does not hang", async () => {
        mocks.autoImportLeads.mockRejectedValue(new Error("Lead sheet not found"));
        const res = await post("/api/v1/leads/auto-import", search);
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(inserted()).toHaveLength(0);
    });

    it("existing connections and group members finish before they answer: recorded as completed with their counts", async () => {
        mocks.importExistingConnections.mockResolvedValue({ success: true, imported_count: 12, duplicates_skipped: 3 });
        await post("/api/v1/leads/import-connections", { lead_sheet_id: SHEET, account_id: "a1" });
        const conn = inserted()[0]!;
        expect([conn[1][5], conn[1][7], conn[1][9]]).toEqual(["completed", 12, 3]);
        mocks.execute.mockClear();
        mocks.autoImportGroupMembers.mockResolvedValue({ success: true, imported_count: 8 });
        await post("/api/v1/leads/import-group-members", { target_count: 10, search_params: { account_id: "a1", group_url: "https://www.linkedin.com/groups/1" }, lead_sheet_id: SHEET });
        const grp = inserted()[0]!;
        expect([grp[1][5], grp[1][7]]).toEqual(["completed", 8]);
    });
});
