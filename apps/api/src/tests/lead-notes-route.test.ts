/** PATCH /api/v1/leads/:id saves notes, scoped to the caller's workspace, and nothing else. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {} }));

describe("PATCH /api/v1/leads/:id", () => {
    let app;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/leads/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => { mocks.execute.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 1 }); });

    const patch = (payload, workspace = "ws-1") =>
        app.inject({ method: "PATCH", url: "/api/v1/leads/lead-1", payload, headers: workspace ? { "x-workspace-id": workspace } : {} });

    it("saves notes only for a lead in the caller's workspace", async () => {
        const res = await patch({ notes: "Call on Monday" });
        expect(res.statusCode).toBe(200);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("SET notes = ?");
        expect(sql).toContain("AND workspace_id = ?");
        expect(params[0]).toBe("Call on Monday");
        expect(params.slice(-2)).toEqual(["lead-1", "ws-1"]);
    });

    it("404s for a lead outside the workspace", async () => {
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        expect((await patch({ notes: "x" })).statusCode).toBe(404);
    });

    it("ignores any attempt to change status, and rejects bad input", async () => {
        await patch({ notes: "x", status: "accepted" });
        expect(mocks.execute.mock.calls[0][0]).not.toContain("status");
        expect((await patch({ status: "accepted" })).statusCode).toBe(400);
        expect((await patch({ notes: "x".repeat(5001) })).statusCode).toBe(400);
        expect((await patch({ notes: "x" }, "")).statusCode).toBe(400);
    });
});
