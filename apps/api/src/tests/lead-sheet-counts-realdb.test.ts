/**
 * Real-database check for the people count of a list: GET /api/v1/lead-sheets, GET /api/v1/lead-sheets/:id and GET /api/v1/lists/summary
 * count from the leads table (workspace scoped), not from the stored `lead_sheets.lead_count`, and correct a drifted counter on the way.
 * Includes 12,000 leads in one workspace to keep the endpoints fast.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the migrations applied. It writes rows into the
 * workspaces lsc-ws-a and lsc-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("List people counts on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, app: any;
    const WS = "lsc-ws-a";
    const WS2 = "lsc-ws-b";
    const STALE_ZERO = randomUUID(); // stored 0, holds 1 lead (the reported case)
    const STALE_HIGH = randomUUID(); // stored 99, holds 0 leads
    const BIG = randomUUID(); // stored 7, holds 12,000 leads
    const IMPORTING = randomUUID(); // in progress: its importer owns the counter
    const FOREIGN = randomUUID(); // other workspace, stored 5, holds 2
    const headers = (ws = WS) => ({ "x-test-user": "lsc-admin", "x-workspace-id": ws });
    const get = (path: string, ws = WS) => app.inject({ method: "GET", url: path, headers: headers(ws) });
    const stored = async (id: string) => Number((await queryOne("SELECT lead_count FROM lead_sheets WHERE id = ?", [id])).lead_count);
    const addLeads = async (ws: string, sheet: string, n: number, tag: string) => {
        for (let from = 0; from < n; from += 1000) {
            const rows = Array.from({ length: Math.min(1000, n - from) }, (_, i) => [randomUUID(), ws, sheet, `${tag}-${from + i}`, `Lead ${tag} ${from + i}`]);
            await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name) VALUES ${rows.map(() => "(?, ?, ?, ?, ?)").join(",")}`, rows.flat());
        }
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        for (const [id, owner] of [[WS, "lsc-admin"], [WS2, "lsc-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u] of [[WS, "lsc-admin"], [WS2, "lsc-admin2"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'admin', 'api')`, [ws, u]);
        const sheet = (id: string, ws: string, name: string, count: number, status = "completed") =>
            execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, lead_count, import_status, created_at, updated_at) VALUES (?, ?, ?, 'custom_list', 'custom_list', ?, ?, NOW(3), NOW(3))`, [id, ws, name, count, status]);
        await sheet(STALE_ZERO, WS, "Stale zero", 0);
        await sheet(STALE_HIGH, WS, "Stale high", 99);
        await sheet(BIG, WS, "Big", 7);
        await sheet(IMPORTING, WS, "Importing", 3, "in_progress");
        await sheet(FOREIGN, WS2, "Foreign", 5);
        await addLeads(WS, STALE_ZERO, 1, "z");
        await addLeads(WS, BIG, 12_000, "b");
        await addLeads(WS, IMPORTING, 40, "i");
        await addLeads(WS2, FOREIGN, 2, "f");
        const Fastify = (await import("fastify")).default;
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) === "lsc-admin" && request.headers["x-workspace-id"] === WS2 ? "lsc-admin2" : String(u) };
        });
        await app.register((await import("../routes/lead-sheets/index.js")).default);
        await app.register((await import("../routes/lists/index.js")).default);
        await app.ready();
    }, 120_000);
    afterAll(async () => {
        await execute(`DELETE FROM leads WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM lead_sheets WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await app?.close();
        await closePool?.();
    });

    it("the list endpoint counts from the leads table and corrects the stored counter, leaving an import in progress alone", async () => {
        const started = Date.now();
        const res = await get("/api/v1/lead-sheets");
        const took = Date.now() - started;
        expect(res.statusCode).toBe(200);
        const by = new Map<string, any>(JSON.parse(res.body).data.map((s: any) => [s.id, s]));
        expect(by.get(STALE_ZERO)!.lead_count).toBe(1);
        expect(by.get(STALE_HIGH)!.lead_count).toBe(0);
        expect(by.get(BIG)!.lead_count).toBe(12_000);
        expect(by.get(IMPORTING)!.lead_count).toBe(3);
        expect(by.has(FOREIGN)).toBe(false);
        expect(took).toBeLessThan(2_000);
        expect([await stored(STALE_ZERO), await stored(STALE_HIGH), await stored(BIG), await stored(IMPORTING)]).toEqual([1, 0, 12_000, 3]);
        expect(await stored(FOREIGN)).toBe(5); // never touched by the other workspace's call
    });

    it("the detail and the summary agree with it, and the Lists total equals the number of leads", async () => {
        await execute(`UPDATE lead_sheets SET lead_count = 0 WHERE id IN (?, ?)`, [STALE_ZERO, BIG]);
        const detail = JSON.parse((await get(`/api/v1/lead-sheets/${STALE_ZERO}`)).body).data;
        expect(detail.lead_count).toBe(1);
        await execute(`UPDATE lead_sheets SET lead_count = 0 WHERE id IN (?, ?)`, [STALE_ZERO, BIG]);
        const started = Date.now();
        const summary = JSON.parse((await get("/api/v1/lists/summary")).body).data;
        expect(Date.now() - started).toBeLessThan(3_000);
        const by = new Map<string, any>(summary.map((s: any) => [s.id, s]));
        expect(by.get(STALE_ZERO).lead_count).toBe(1);
        expect(by.get(STALE_ZERO).health).not.toContain("Empty");
        expect(by.get(STALE_HIGH).lead_count).toBe(0);
        expect(by.get(STALE_HIGH).health).toContain("Empty");
        expect(by.get(BIG).lead_count).toBe(12_000);
        const total = (JSON.parse((await get("/api/v1/lead-sheets")).body).data as any[]).filter((s) => s.id !== IMPORTING).reduce((n, s) => n + s.lead_count, 0);
        const real = Number((await queryOne("SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND lead_sheet_id <> ?", [WS, IMPORTING])).n);
        expect(total).toBe(real);
        // the other workspace sees only its own list and count
        const foreign = JSON.parse((await get("/api/v1/lead-sheets", WS2)).body).data;
        expect(foreign.map((s: any) => [s.id, s.lead_count])).toEqual([[FOREIGN, 2]]);
        expect(await stored(FOREIGN)).toBe(2);
    });
});
