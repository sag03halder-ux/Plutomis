/**
 * Incremental lead indexer (watermark, batches, idempotency, workspace isolation, deletion), indexLead, the cron that runs
 * it, and migration 42. The database is a scripted recorder; the real-database run is reported in the PR.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: db.query, execute: db.execute, queryOne: db.queryOne, getPool: vi.fn(() => ({})) }));

import { LEAD_BATCH, MAX_BATCHES_PER_STREAM, PRUNE_CHUNK, SAFETY_SECONDS, indexLeadNow, runIncrementalLeadIndex } from "../services/search-leads.service.js";
import { indexLead } from "../services/search-sources.service.js";
import { runCronSearchLeadsJob, CRON_SEARCH_LEADS_JOB } from "../queues/cron-search-leads.job.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = "2026-10-31 12:00:00.000";
const EPOCH = "1970-01-02 00:00:00.000";

type Cursor = { ts: string; id: string; ws?: string };
/** Scripted database: a cursor store, queues of lead ids per stream, a recorder of everything written. */
function fake(o: { cursors?: Record<string, Cursor>; updated?: { id: string; ts: string }[]; created?: { id: string; ts: string }[]; edge?: { workspace_id: string; entity_id: string } | null } = {}) {
    const cursors: Record<string, Cursor> = { leads_updated: { ts: EPOCH, id: "" }, leads_created: { ts: EPOCH, id: "" }, leads_prune: { ts: EPOCH, id: "", ws: "" }, ...o.cursors };
    const pending = { updated: [...(o.updated ?? [])], created: [...(o.created ?? [])] };
    const writes: { sql: string; params: any[] }[] = [];
    const idQueries: { sql: string; params: any[] }[] = [];
    db.query.mockImplementation(async (sql: string, params: any[] = []) => {
        if (sql.includes("NOW(3) - INTERVAL")) return [{ t: TARGET }];
        if (sql.includes("FROM search_watermark")) {
            const c = cursors[params[0]]!;
            return [{ ts: c.ts, last_id: c.id, last_ws: c.ws ?? "" }];
        }
        if (sql.startsWith("SELECT id, DATE_FORMAT")) {
            idQueries.push({ sql, params });
            const stream = sql.includes("updated_at IS NULL AND") ? pending.created : pending.updated;
            return stream.splice(0, LEAD_BATCH);
        }
        if (sql.startsWith("SELECT workspace_id, entity_id FROM search_index")) return o.edge ? [o.edge] : [];
        return [];
    });
    db.execute.mockImplementation(async (sql: string, params: any[] = []) => {
        writes.push({ sql, params });
        if (sql.startsWith("UPDATE search_watermark")) {
            const name = params[3];
            cursors[name] = { ts: params[0], id: params[1], ws: params[2] };
        }
        return { affectedRows: 1 };
    });
    return { cursors, writes, idQueries, inserts: () => writes.filter((w) => w.sql.startsWith("INSERT INTO search_index")), prunes: () => writes.filter((w) => w.sql.startsWith("DELETE FROM search_index")) };
}
const rows = (n: number, startTs = 1) => Array.from({ length: n }, (_, i) => ({ id: `lead-${startTs + i}`, ts: `2026-10-31 11:00:${String(startTs + i).padStart(2, "0")}.000` }));

beforeEach(() => {
    db.query.mockReset();
    db.execute.mockReset();
});

describe("incremental lead indexer: watermark and batches", () => {
    it("indexes in batches of 500, moves the cursor after each batch, then to the target", async () => {
        const batch = Array.from({ length: 1200 }, (_, i) => ({ id: `lead-${String(i).padStart(5, "0")}`, ts: `2026-10-31 11:00:00.${String(i % 1000).padStart(3, "0")}` }));
        const f = fake({ updated: batch });
        const out = await runIncrementalLeadIndex(null);
        const inserts = f.inserts();
        expect(inserts.map((w) => w.params.length)).toEqual([500, 500, 200]);
        expect(inserts.every((w) => w.sql.includes("FROM leads t"))).toBe(true);
        expect(out.streams.leads_updated).toEqual({ indexed: 1200, batches: 3, caughtUp: true });
        const cursorWrites = f.writes.filter((w) => w.sql.startsWith("UPDATE search_watermark") && w.params[3] === "leads_updated").map((w) => [w.params[0], w.params[1]]);
        expect(cursorWrites).toEqual([
            [batch[499]!.ts, batch[499]!.id],
            [batch[999]!.ts, batch[999]!.id],
            [batch[1199]!.ts, batch[1199]!.id],
            [TARGET, ""], // caught up: the next pass starts at the target
        ]);
        expect(out.indexed).toBe(1200);
    });
    it("reads only the window (cursor, target]: the target is the database clock minus the safety margin, in (time, id) order", async () => {
        const f = fake({ cursors: { leads_updated: { ts: "2026-10-31 10:00:00.000", id: "abc" } } });
        await runIncrementalLeadIndex(null);
        const targetQuery = db.query.mock.calls.find((c) => String(c[0]).includes("NOW(3) - INTERVAL"))!;
        expect(String(targetQuery[0])).toContain(`INTERVAL ${SAFETY_SECONDS} SECOND`);
        const q = f.idQueries[0]!;
        expect(q.sql).toContain("updated_at >= ? AND updated_at <= ? AND (updated_at > ? OR id > ?)");
        expect(q.sql).toContain("ORDER BY updated_at, id LIMIT 500");
        expect(q.params).toEqual(["2026-10-31 10:00:00.000", TARGET, "2026-10-31 10:00:00.000", "abc"]);
    });
    it("a second stream takes the rows that never set updated_at, by created_at", async () => {
        const f = fake({ created: rows(2) });
        const out = await runIncrementalLeadIndex(null);
        const q = f.idQueries.find((x) => x.sql.includes("updated_at IS NULL AND created_at >= ?"))!;
        expect(q.sql).toContain("ORDER BY created_at, id LIMIT 500");
        expect(out.streams.leads_created!.indexed).toBe(2);
    });
    it("a huge backlog is worked off over several passes: at most 10 batches per stream, cursor left at the last row", async () => {
        const backlog = Array.from({ length: LEAD_BATCH * (MAX_BATCHES_PER_STREAM + 2) }, (_, i) => ({ id: `l${String(i).padStart(6, "0")}`, ts: "2026-10-30 00:00:00.000" }));
        const f = fake({ updated: backlog });
        const out = await runIncrementalLeadIndex(null);
        expect(out.streams.leads_updated).toMatchObject({ batches: MAX_BATCHES_PER_STREAM, indexed: LEAD_BATCH * MAX_BATCHES_PER_STREAM, caughtUp: false });
        expect(f.cursors.leads_updated).toEqual({ ts: "2026-10-30 00:00:00.000", id: backlog[LEAD_BATCH * MAX_BATCHES_PER_STREAM - 1]!.id, ws: "" });
        // the next pass resumes after that row and finishes
        const next = await runIncrementalLeadIndex(null);
        expect(next.streams.leads_updated).toMatchObject({ indexed: LEAD_BATCH * 2, caughtUp: true });
        expect(f.cursors.leads_updated!.ts).toBe(TARGET);
    });
    it("nothing new: no index writes at all, and the cursor never moves backwards", async () => {
        const f = fake({ cursors: { leads_updated: { ts: "2026-10-31 12:30:00.000", id: "" }, leads_created: { ts: EPOCH, id: "" } } });
        const out = await runIncrementalLeadIndex(null);
        expect(out.indexed).toBe(0);
        expect(f.inserts()).toHaveLength(0);
        expect(f.cursors.leads_updated!.ts).toBe("2026-10-31 12:30:00.000"); // ahead of the target: left alone
        expect(f.cursors.leads_created!.ts).toBe(TARGET); // behind: advanced
    });
    it("is idempotent: a pass over rows that were already indexed writes the same upserts again and nothing else", async () => {
        const same = rows(3);
        const first = fake({ updated: same });
        await runIncrementalLeadIndex(null);
        const a = first.inserts().map((w) => [w.sql, w.params]);
        db.query.mockReset();
        db.execute.mockReset();
        const second = fake({ updated: same }); // a rewound cursor reads the same rows again
        await runIncrementalLeadIndex(null);
        expect(second.inserts().map((w) => [w.sql, w.params])).toEqual(a);
        for (const w of first.inserts()) expect(w.sql).toContain("ON DUPLICATE KEY UPDATE");
    });
    it("creates its cursors itself (INSERT IGNORE from the start of time), so a first run indexes everything", async () => {
        const f = fake();
        await runIncrementalLeadIndex(null);
        const created = f.writes.filter((w) => w.sql.startsWith("INSERT IGNORE INTO search_watermark")).map((w) => w.params[0]);
        expect(created).toEqual(["leads_updated", "leads_created", "leads_prune"]);
        expect(f.writes.find((w) => w.sql.startsWith("INSERT IGNORE INTO search_watermark"))!.params[1]).toBe(EPOCH);
    });
});

describe("incremental lead indexer: workspace isolation", () => {
    it("each row is written under its own workspace_id and every join is bound to it", async () => {
        const f = fake({ updated: rows(2) });
        await runIncrementalLeadIndex(null);
        const sql = f.inserts()[0]!.sql;
        expect(sql).toMatch(/SELECT t\.workspace_id, 'lead', t\.id/);
        expect(sql).toContain("c.workspace_id = t.workspace_id");
        expect(sql).toContain("lsh.workspace_id = t.workspace_id");
        expect(sql).toContain("sc.workspace_id = t.workspace_id");
        expect(sql).toContain("t.workspace_id IS NOT NULL");
        // the ids come from the leads table; no workspace value is ever supplied by the indexer
        expect(f.inserts()[0]!.params).toEqual(["lead-1", "lead-2"]);
    });
    it("indexLead(workspace, id) only indexes a lead of that workspace; for any other id it writes nothing", async () => {
        db.execute.mockResolvedValue({ affectedRows: 0 });
        await indexLeadNow("ws-b", "lead-of-a");
        const insert = db.execute.mock.calls.find((c) => String(c[0]).startsWith("INSERT INTO search_index"))!;
        expect(String(insert[0])).toContain("t.id IN (?) AND t.workspace_id = ?");
        expect(insert[1]).toEqual(["lead-of-a", "ws-b"]);
        // nothing was indexed: the only other statement is a delete scoped to the same workspace
        const del = db.execute.mock.calls.find((c) => String(c[0]).startsWith("DELETE FROM search_index"))!;
        expect(String(del[0])).toContain("workspace_id = ? AND entity_type = 'lead' AND entity_id = ?");
        expect(del[1]).toEqual(["ws-b", "lead-of-a"]);
    });
    it("indexLead through search-sources never throws and does not write for empty ids", async () => {
        db.execute.mockRejectedValue(new Error("db down"));
        const warn = vi.fn();
        await expect(indexLead("ws-a", "l1", { warn })).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
        db.execute.mockReset();
        await indexLead("", "l1");
        await indexLead("ws-a", "");
        expect(db.execute).not.toHaveBeenCalled();
    });
});

describe("incremental lead indexer: deleted leads", () => {
    it("every pass checks a chunk of the index's lead rows against leads, bound to the workspace, and removes the orphans", async () => {
        const f = fake();
        const out = await runIncrementalLeadIndex(null);
        const del = f.prunes().find((w) => w.sql.includes("FROM leads t"))!;
        expect(del.sql).toContain("entity_type = ?");
        expect(del.sql).toContain("NOT EXISTS (SELECT 1 FROM leads t WHERE t.id = search_index.entity_id AND t.workspace_id = search_index.workspace_id");
        expect(del.params[0]).toBe("lead");
        expect(out.pruned).toBe(1);
    });
    it("the chunk is bounded, the cursor remembers where it stopped, and it wraps to the start at the end", async () => {
        const f = fake({ edge: { workspace_id: "ws-m", entity_id: "lead-m" } });
        await runIncrementalLeadIndex(null);
        const edgeQuery = db.query.mock.calls.find((c) => String(c[0]).startsWith("SELECT workspace_id, entity_id FROM search_index"))!;
        expect(String(edgeQuery[0])).toContain(`LIMIT 1 OFFSET ${PRUNE_CHUNK - 1}`);
        expect(f.cursors.leads_prune).toMatchObject({ id: "lead-m", ws: "ws-m" });
        // no edge: fewer rows than a chunk are left, so the whole rest was checked and the cursor goes back to the start
        db.query.mockReset();
        db.execute.mockReset();
        const g = fake({ cursors: { leads_prune: { ts: EPOCH, id: "lead-m", ws: "ws-m" } } });
        await runIncrementalLeadIndex(null);
        expect(g.cursors.leads_prune).toMatchObject({ id: "", ws: "" });
    });
    it("a lead whose name was emptied is dropped in the same batch that re-read it", async () => {
        const f = fake({ updated: rows(2) });
        await runIncrementalLeadIndex(null);
        const del = f.prunes().find((w) => w.sql.includes("entity_id IN (?,?)"))!;
        expect(del.params).toEqual(["lead", "lead-1", "lead-2"]);
        expect(del.sql).toContain("t.name <> ''");
    });
});

describe("cron:search-leads", () => {
    it("is registered every 2 minutes and handled by the worker", () => {
        const def = CRON_JOB_DEFINITIONS.find((d: any) => d.jobName === CRON_SEARCH_LEADS_JOB);
        expect(def).toMatchObject({ jobName: "cron:search-leads", pattern: "*/2 * * * *", portStatus: "done" });
        const workers = readFileSync(join(HERE, "../queues/workers.ts"), "utf8");
        expect(workers).toContain("[CRON_SEARCH_LEADS_JOB]: () => runCronSearchLeadsJob(fastify.log)");
        // the nightly reconcile stays
        expect(CRON_JOB_DEFINITIONS.some((d: any) => d.jobName === "cron:search-reconcile")).toBe(true);
    });
    it("runs one pass and returns its stats; a failure is logged and returned, never thrown", async () => {
        fake({ updated: rows(1) });
        const ok: any = await runCronSearchLeadsJob({ info: vi.fn(), error: vi.fn() });
        expect(ok.indexed).toBe(1);
        db.query.mockReset();
        db.query.mockRejectedValue(Object.assign(new Error("Table 'search_watermark' doesn't exist"), { code: "ER_NO_SUCH_TABLE" }));
        db.execute.mockRejectedValue(Object.assign(new Error("Table 'search_watermark' doesn't exist"), { code: "ER_NO_SUCH_TABLE" }));
        const error = vi.fn();
        const bad: any = await runCronSearchLeadsJob({ error });
        expect(bad.error).toMatch(/search_watermark/);
        expect(error).toHaveBeenCalled();
    });
});

describe("migration 42", () => {
    const sql = readFileSync(join(HERE, "../../../../infra/database/42-search-watermark.sql"), "utf8");
    it("is re-runnable and creates only the watermark table", () => {
        const statements = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
        expect(statements).toMatch(/CREATE TABLE IF NOT EXISTS `search_watermark`/);
        expect([...statements.matchAll(/CREATE TABLE/g)]).toHaveLength(1);
        expect(statements).not.toMatch(/ALTER TABLE|DROP |INSERT |UPDATE |DELETE /i);
        expect(statements).toContain("PRIMARY KEY (`name`)");
    });
});
