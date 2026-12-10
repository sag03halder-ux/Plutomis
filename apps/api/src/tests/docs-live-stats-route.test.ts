/**
 * GET /api/v1/docs/live/stats: who may read it and what it says. The workspace guard is replaced by one that takes the role from
 * a header; the database is not touched (a live server with no rooms needs none).
 */
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: request.headers["x-workspace-id"], role: request.headers["x-test-role"] ?? "member" }; },
}));

import { liveConfigFromEnv } from "../services/docs-live/config.js";
import { startDocsLive, stopDocsLive } from "../services/docs-live/index.js";

describe("live stats route", () => {
    let app: any;
    let server: http.Server;
    const get = (role: string | null) => app.inject({ method: "GET", url: "/api/v1/docs/live/stats", headers: { "x-workspace-id": "w1", ...(role ? { "x-test-role": role } : {}) } });

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
        await app.register((await import("../routes/docs/index.js")).default);
    });
    afterAll(async () => { await stopDocsLive(); await app.close(); server?.close(); });

    it("says live editing is off when it is not running", async () => {
        const res = await get("owner");
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, enabled: false });
    });

    it("owner and admin get the numbers; member and viewer get 403", async () => {
        server = http.createServer();
        startDocsLive({ httpServer: server, log: { info() {}, warn() {}, error() {} }, config: { ...liveConfigFromEnv(), ticketSecret: "s".repeat(32), maxRooms: 7, memorySoftHeapMb: 400, memorySoftRssMb: 1000 } });
        for (const role of ["owner", "admin"]) {
            const res = await get(role);
            expect(res.statusCode, role).toBe(200);
            const b = res.json();
            expect(b).toMatchObject({ success: true, enabled: true, rooms: 0, max_rooms: 7, connections: 0, soft_heap_mb: 400, soft_rss_mb: 1000, max_doc_mb: 2, over_memory_limit: false, refused: { capacity: 0, memory: 0, too_large: 0 } });
            expect(b.rss_mb).toBeGreaterThan(10);
            expect(b.heap_mb).toBeGreaterThan(1);
        }
        for (const role of ["member", "viewer"]) {
            const res = await get(role);
            expect(res.statusCode, role).toBe(403);
            expect(res.json().error.code).toBe("forbidden");
            expect(res.json().rss_mb).toBeUndefined();
        }
        expect((await get(null)).statusCode).toBe(403); // no role resolved: treated as member
    });

    it("reports when the process is over the memory limit", async () => {
        await stopDocsLive();
        server = http.createServer();
        startDocsLive({ httpServer: server, log: { info() {}, warn() {}, error() {} }, config: { ...liveConfigFromEnv(), ticketSecret: "s".repeat(32), memorySoftHeapMb: 1 } });
        const b = (await get("admin")).json();
        expect(b.over_memory_limit).toBe(true);
    });
});
