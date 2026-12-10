/**
 * Real-database checks for the import dry run, import_runs and the list summary (migration 58): the preview writes nothing and agrees
 * with what the real import then does, the real import keeps working and records one run per import (chunks add to it), the running
 * campaign gate, and tenancy (a foreign list id is the same 404 as a missing one, runs and summaries never cross workspaces).
 *
 * Skipped unless R6R7_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations applied through 58. It writes rows into
 * workspaces named li-ws-a and li-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.R6R7_TEST_DATABASE_URL;
const log = { info: () => {}, warn: () => {}, error: () => {} };

describe.skipIf(!URL_)("List import on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, importCsvLeads: any, app: any;
    const WS = "li-ws-a";
    const WS2 = "li-ws-b";
    const RUN = randomUUID().slice(0, 6);
    const SHEET = randomUUID();
    const OTHER = randomUUID();
    const FOREIGN = randomUUID();
    const user = (id: string, ws = WS) => ({ "x-test-user": id, "x-workspace-id": ws });
    const url = (slug: string) => `https://www.linkedin.com/in/${RUN}-${slug}`;
    const row = (slug: string, name = "Ada Lovelace") => ({ profile_url: url(slug), name, headline: "Engineer", company: "Acme" });
    const post = (path: string, body: any, headers = user("li-admin")) => app.inject({ method: "POST", url: path, headers: { ...headers, "content-type": "application/json" }, payload: JSON.stringify(body) });
    const get = (path: string, headers = user("li-admin")) => app.inject({ method: "GET", url: path, headers });
    const leadsIn = async (sheet: string) => Number((await queryOne("SELECT COUNT(*) AS n FROM leads WHERE lead_sheet_id = ?", [sheet])).n);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ importCsvLeads } = await import("../services/import-csv-leads.service.js"));
        for (const [id, owner] of [[WS, "li-admin"], [WS2, "li-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "li-admin", "admin"], [WS, "li-viewer", "viewer"], [WS2, "li-admin2", "admin"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        await execute(`INSERT IGNORE INTO \`user\` (id, name, email) VALUES ('li-admin', 'Ada Admin', 'li-admin@example.com')`);
        for (const [id, ws, name] of [[SHEET, WS, "Main list"], [OTHER, WS, "Other list"], [FOREIGN, WS2, "Foreign list"]]) {
            await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, lead_count, created_at, updated_at) VALUES (?, ?, ?, 'custom_list', 'custom_list', 0, NOW(3), NOW(3))`, [id, ws, name]);
        }
        const Fastify = (await import("fastify")).default;
        const routes = (await import("../routes/lists/index.js")).default;
        const leadExt = (await import("../routes/leads-extended/index.js")).default;
        app = Fastify({ bodyLimit: 50 * 1024 * 1024 });
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) };
        });
        await app.register(routes);
        await app.register(leadExt);
        await app.ready();
    });
    afterAll(async () => {
        await execute(`DELETE FROM leads WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM import_runs WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM campaigns WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM lead_sheets WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await app?.close();
        await closePool?.();
    });

    it("the real import still adds people, and importing the same file again skips every one as a duplicate", async () => {
        const first = await importCsvLeads(null, { lead_sheet_id: SHEET, rows: [row("a"), row("b"), row("c")] }, log);
        expect(first).toMatchObject({ success: true, created_count: 3, skipped_count: 0 });
        expect(await leadsIn(SHEET)).toBe(3);
        const again = await importCsvLeads(null, { lead_sheet_id: SHEET, rows: [row("a"), row("b"), row("c"), row("d")] }, log);
        expect(again.created_count).toBe(1);
        expect(again.duplicate_count).toBe(3);
        expect(await leadsIn(SHEET)).toBe(4);
    });

    it("counts invalid rows apart from duplicates", async () => {
        const res = await importCsvLeads(null, { lead_sheet_id: SHEET, rows: [row("e"), { profile_url: "", name: "No Url" }, { profile_url: "https://example.com/x", name: "Not LinkedIn" }, row("a")] }, log);
        expect(res).toMatchObject({ created_count: 1, invalid_count: 2, duplicate_count: 1, skipped_count: 3 });
    });

    it("the dry run writes nothing and its counts equal what the real import then does", async () => {
        const before = await leadsIn(SHEET);
        const runsBefore = Number((await queryOne("SELECT COUNT(*) AS n FROM import_runs WHERE workspace_id = ?", [WS])).n);
        const rows = [row("a"), row("a"), row("f"), row("g", ""), { profile_url: "", name: "x" }, { profile_url: "https://example.com/p", name: "y" }];
        const res = await post("/api/v1/leads/import/preview", { lead_sheet_id: SHEET, rows });
        expect(res.statusCode).toBe(200);
        const data = JSON.parse(res.body).data;
        expect(data).toMatchObject({ total: 6, new_count: 1, duplicate_in_list: 1, duplicate_in_file: 1, invalid: 3, missing_name: 1, in_other_lists: 0 });
        expect(data.rejected.map((r: any) => r.reason).sort()).toEqual(["duplicate_in_file", "duplicate_in_list", "missing_name", "missing_url", "not_linkedin_profile"]);
        expect(data.sample).toHaveLength(1);
        expect(await leadsIn(SHEET)).toBe(before);
        expect(Number((await queryOne("SELECT COUNT(*) AS n FROM import_runs WHERE workspace_id = ?", [WS])).n)).toBe(runsBefore);
        // the real import of the same rows adds exactly what the preview promised
        const real = await importCsvLeads(null, { lead_sheet_id: SHEET, rows: rows.map((r) => ({ ...r })) }, log);
        expect(real.created_count).toBe(data.new_count);
        expect(await leadsIn(SHEET)).toBe(before + data.new_count);
    });

    it("flags people who are already in another list, with the row numbers, and names the list", async () => {
        await importCsvLeads(null, { lead_sheet_id: OTHER, rows: [row("shared"), row("shared2")] }, log);
        const res = await post("/api/v1/leads/import/preview", { lead_sheet_id: SHEET, rows: [row("fresh"), row("SHARED"), row("shared2")] });
        const data = JSON.parse(res.body).data;
        expect(data).toMatchObject({ new_count: 3, in_other_lists: 2, other_list_rows: [1, 2] });
        expect(data.other_lists).toEqual([{ id: OTHER, name: "Other list", count: 2 }]);
    });

    it("the gate names a running campaign that reads the list, and a paused one apart", async () => {
        const running = randomUUID();
        const paused = randomUUID();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, lead_sheet_id, created_at, updated_at) VALUES (?, ?, 'Running one', 'active', ?, NOW(3), NOW(3)), (?, ?, 'Paused one', 'paused', ?, NOW(3), NOW(3))`, [running, WS, SHEET, paused, WS, SHEET]);
        const res = await post("/api/v1/leads/import/preview", { lead_sheet_id: SHEET, rows: [row("gate1")] });
        const gate = JSON.parse(res.body).data.gate;
        expect(gate.requires_confirmation).toBe(true);
        expect(gate.running).toEqual([{ id: running, name: "Running one", status: "active" }]);
        expect(gate.paused.map((c: any) => c.name)).toEqual(["Paused one"]);
        const none = JSON.parse((await post("/api/v1/leads/import/preview", { lead_sheet_id: OTHER, rows: [row("gate2")] })).body).data.gate;
        expect(none).toEqual({ running: [], paused: [], requires_confirmation: false });
    });

    it("answers a foreign list and a missing list with the same 404, and a viewer cannot run the dry run", async () => {
        const foreign = await post("/api/v1/leads/import/preview", { lead_sheet_id: FOREIGN, rows: [row("x1")] });
        const missing = await post("/api/v1/leads/import/preview", { lead_sheet_id: randomUUID(), rows: [row("x1")] });
        expect(foreign.statusCode).toBe(404);
        expect(missing.statusCode).toBe(404);
        expect(foreign.body).toBe(missing.body);
        expect((await post("/api/v1/leads/import/preview", { lead_sheet_id: SHEET, rows: [row("x1")] }, user("li-viewer"))).statusCode).toBe(403);
        expect((await post("/api/v1/leads/import/preview", { lead_sheet_id: SHEET, rows: [] })).statusCode).toBe(400);
    });

    it("records one run per import: chunks add to the run, the import route still answers as before, and who ran it is stored", async () => {
        const runId = randomUUID();
        const sheet = OTHER;
        const send = (rows: any[]) => post("/api/v1/leads/csv-import", { lead_sheet_id: sheet, rows, import_run_id: runId, file_name: "people.csv" });
        const a = await send([row("r1"), row("r2"), { profile_url: "", name: "bad" }]);
        expect(a.statusCode).toBe(200);
        expect(JSON.parse(a.body)).toMatchObject({ success: true, created_count: 2, skipped_count: 1, invalid_count: 1, duplicate_count: 0, import_run_id: runId });
        await send([row("r2"), row("r3")]);
        const run = await queryOne("SELECT * FROM import_runs WHERE id = ?", [runId]);
        expect(run).toMatchObject({ workspace_id: WS, lead_sheet_id: sheet, source: "csv", file_name: "people.csv", status: "completed", created_by: "li-admin", rows_total: 5 });
        expect(Number(run.created_count)).toBe(3);
        expect(Number(run.duplicate_count)).toBe(1);
        expect(Number(run.invalid_count)).toBe(1);
        expect(Number((await queryOne("SELECT COUNT(*) AS n FROM import_runs WHERE id = ?", [runId])).n)).toBe(1);
        const list = JSON.parse((await get(`/api/v1/leads/import-runs?lead_sheet_id=${sheet}`)).body).data;
        expect(list[0]).toMatchObject({ id: runId, created_by_name: "Ada Admin", lead_sheet_name: "Other list", created_count: 3 });
    });

    it("an import without a run id gets its own run, and a run id of another workspace is never added to", async () => {
        const foreignRun = randomUUID();
        await execute(`INSERT INTO import_runs (id, workspace_id, lead_sheet_id, source, status, created_count) VALUES (?, ?, ?, 'csv', 'completed', 7)`, [foreignRun, WS2, FOREIGN]);
        const res = await post("/api/v1/leads/csv-import", { lead_sheet_id: SHEET, rows: [row("own1")], import_run_id: foreignRun });
        const body = JSON.parse(res.body);
        expect(body.import_run_id).not.toBe(foreignRun);
        expect(Number((await queryOne("SELECT created_count AS n FROM import_runs WHERE id = ?", [foreignRun])).n)).toBe(7);
        const solo = await post("/api/v1/leads/csv-import", { lead_sheet_id: SHEET, rows: [row("own2")] });
        expect(JSON.parse(solo.body).import_run_id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("a failed import is recorded as failed with its reason", async () => {
        const runId = randomUUID();
        const res = await post("/api/v1/leads/csv-import", { lead_sheet_id: SHEET, rows: [{ profile_url: "", name: "only bad" }], import_run_id: runId });
        expect(JSON.parse(res.body).success).toBe(false);
        expect(await queryOne("SELECT status, error FROM import_runs WHERE id = ?", [runId])).toMatchObject({ status: "failed" });
    });

    it("import runs and the list summary never cross workspaces; a foreign list filter is a 404", async () => {
        const mine = JSON.parse((await get("/api/v1/leads/import-runs")).body).data;
        expect(mine.every((r: any) => r.lead_sheet_id !== FOREIGN)).toBe(true);
        const theirs = JSON.parse((await get("/api/v1/leads/import-runs", user("li-admin2", WS2))).body).data;
        expect(theirs.map((r: any) => r.lead_sheet_id)).toEqual([FOREIGN]);
        expect((await get(`/api/v1/leads/import-runs?lead_sheet_id=${FOREIGN}`)).statusCode).toBe(404);
        const summary = JSON.parse((await get("/api/v1/lists/summary")).body).data;
        expect(summary.map((s: any) => s.id).sort()).toEqual([SHEET, OTHER].sort());
        const main = summary.find((s: any) => s.id === SHEET);
        expect(main.used_by.map((c: any) => c.name).sort()).toEqual(["Paused one", "Running one"]);
        expect(main.last_import).toMatchObject({ source: "csv" });
        expect(main.grades.unscored).toBeGreaterThan(0);
    });
});
