/**
 * Workspace purge (docs/nov-security-gaps.md, D2). Mocked database only: nothing here touches a real one.
 *  - schema guard: reads every migration, finds each table with a workspace_id column and fails when one is not covered by the purge
 *    plan, when a retention-looking name (billing, audit, payment, ledger, grant ...) is not classified on purpose, or when the denylist
 *    or the explicit step list names a table that does not exist;
 *  - planPurge and purgeWorkspaceData: batches, order, missing tables, denylist, settle pass, error isolation;
 *  - DELETE /api/v1/workspaces/:id: 202, access revoked first, background purge started.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), purgeFiles: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn() }));
vi.mock("../services/files.service.js", () => ({ purgeWorkspaceFiles: mocks.purgeFiles }));

import {
    CHILD_STEPS,
    resumeWorkspacePurges,
    ORDERED_WORKSPACE_TABLES,
    WORKSPACE_PURGE_DENYLIST,
    discoverWorkspaceTables,
    planPurge,
    purgeWorkspaceData,
    resetWorkspaceTableCache,
    runWorkspacePurge,
} from "../services/workspace-purge.service.js";

const DB_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../../infra/database");
const OPS_DIR = join(DB_DIR, "../../scripts/ops");

/** Every table that carries a workspace_id column according to the migrations and the full schema dump. */
function tablesWithWorkspaceId(): string[] {
    const found = new Set<string>();
    for (const f of readdirSync(DB_DIR).filter((n) => n.endsWith(".sql"))) {
        const sql = readFileSync(join(DB_DIR, f), "utf8");
        for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+`?(\w+)`?\s*\(([\s\S]*?)\n\)\s*(?:ENGINE|;|DEFAULT|COMMENT|CHARACTER|COLLATE)/gi)) {
            if (/^\s*`?workspace_id`?\s/im.test(m[2])) found.add(m[1]);
        }
        for (const m of sql.matchAll(/ALTER TABLE\s+`?(\w+)`?\s+ADD COLUMN(?: IF NOT EXISTS)?\s+`?workspace_id`?/gi)) found.add(m[1]);
    }
    return [...found].sort();
}

/** A table whose name suggests money or an audit trail must be on the denylist or listed here WITH a reason it may be purged. */
const SENSITIVE_NAME = /billing|invoice|audit|payment|subscription|ledger|purchase|grant|admin|refund|receipt|credit|consent|suppress|blacklist/i;
const PURGE_DESPITE_SENSITIVE_NAME: Record<string, string> = {
    // Empty on purpose: opt-out, block and consent records are retained (WORKSPACE_PURGE_DENYLIST, owner decision 2026-12-06).
};

describe("schema guard: every table with a workspace_id is purged or deliberately retained", () => {
    const schema = tablesWithWorkspaceId();

    it("finds the schema (sanity: far more than the 19 tables the old route knew)", () => {
        expect(schema.length).toBeGreaterThan(200);
        expect(schema).toContain("leads");
        expect(schema).toContain("workspace_members");
    });

    it("the plan covers each schema table exactly once: explicit step, generic pass or denylist", () => {
        const plan = planPurge(schema);
        for (const t of schema) {
            const where = [plan.ordered.includes(t), plan.generic.includes(t), plan.retained.includes(t)].filter(Boolean).length;
            expect(where, `${t} must be purged or on the denylist`).toBe(1);
        }
    });

    it("a table with a billing, audit, payment, ledger or grant style name is never purged by accident", () => {
        const plan = planPurge(schema);
        const purged = new Set([...plan.ordered, ...plan.generic]);
        const unclassified = schema.filter((t) => SENSITIVE_NAME.test(t) && purged.has(t) && !(t in PURGE_DESPITE_SENSITIVE_NAME));
        expect(unclassified, `add to WORKSPACE_PURGE_DENYLIST (retain) or to PURGE_DESPITE_SENSITIVE_NAME in this test (purge, with a reason)`).toEqual([]);
    });

    it("every denylist entry and every explicit step names a real table, and each denylist entry has a reason", () => {
        for (const [t, reason] of Object.entries(WORKSPACE_PURGE_DENYLIST)) {
            expect(schema, `denylist names ${t}`).toContain(t);
            expect(reason.length, `${t} needs a reason`).toBeGreaterThan(20);
        }
        for (const t of ORDERED_WORKSPACE_TABLES) expect(schema, `explicit step ${t}`).toContain(t);
        for (const t of Object.keys(PURGE_DESPITE_SENSITIVE_NAME)) expect(schema).toContain(t);
    });

    it("the purge-jobs table does not use the column name workspace_id (the purge would delete its own job rows)", () => {
        expect(schema).not.toContain("workspace_purge_jobs");
    });

    it("the orphan report script keeps the same retained list as the denylist", () => {
        const src = readFileSync(join(OPS_DIR, "workspace-orphan-report.mjs"), "utf8");
        const listed = /const RETAINED = \[([^\]]*)\]/.exec(src)?.[1].match(/"([^"]+)"/g)?.map((s) => s.replace(/"/g, "")) ?? [];
        expect([...listed].sort()).toEqual(Object.keys(WORKSPACE_PURGE_DENYLIST).sort());
    });
});

describe("planPurge", () => {
    it("explicit steps first in their fixed order, then the rest alphabetically, denylisted tables never", () => {
        const plan = planPurge(["zeta_notes", "alpha_docs", "leads", "ai_credit_ledger", "files"]);
        expect(plan.ordered).toEqual(ORDERED_WORKSPACE_TABLES.filter((t) => !(t in WORKSPACE_PURGE_DENYLIST)));
        expect(plan.generic).toEqual(["alpha_docs", "zeta_notes"]);
        expect(plan.retained).toEqual(["ai_credit_ledger"]);
        expect(plan.ordered.indexOf("campaigns")).toBeLessThan(plan.ordered.indexOf("leads"));
        expect(plan.ordered.indexOf("files")).toBeGreaterThan(plan.ordered.indexOf("workspace_members"));
    });
});

// ------------------------------------------------------------------------------------------------------------------------
// purgeWorkspaceData against a fake database
// ------------------------------------------------------------------------------------------------------------------------

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const WS = "11111111-1111-4111-8111-111111111111";

/** rows per table for WS; DELETE ... LIMIT n removes up to n. `missingTables` answer ER_NO_SUCH_TABLE, `failing` throw a lock error. */
function fakeDb(rows: Record<string, number>, discovered: string[], opts: { missingTables?: string[]; failing?: string[]; lateRows?: Record<string, number> } = {}) {
    const calls: string[] = [];
    const late = { ...(opts.lateRows ?? {}) };
    mocks.query.mockImplementation(async (sql: string) => {
        if (/information_schema/.test(sql)) return discovered.map((t) => ({ t }));
        return [];
    });
    mocks.execute.mockImplementation(async (sql: string) => {
        const m = /DELETE FROM `(\w+)` WHERE (.+) LIMIT (\d+)/.exec(sql);
        if (!m) return { affectedRows: 0 };
        const [, table, where, limit] = m;
        const key = where.startsWith("workspace_id") ? table : `${table}#child`;
        calls.push(key);
        if (opts.missingTables?.includes(table)) throw Object.assign(new Error("no table"), { errno: 1146 });
        if (opts.failing?.includes(table)) throw Object.assign(new Error("lock wait timeout"), { errno: 1205 });
        const have = rows[key] ?? 0;
        const n = Math.min(have, Number(limit));
        rows[key] = have - n;
        // workers keep writing into one table after the first sweep reached it
        if (rows[key] === 0 && late[key]) {
            rows[key] = late[key];
            delete late[key];
        }
        return { affectedRows: n };
    });
    return { calls, rows };
}

beforeEach(() => {
    vi.clearAllMocks();
    resetWorkspaceTableCache();
    mocks.purgeFiles.mockResolvedValue(3);
});

describe("discoverWorkspaceTables", () => {
    it("reads base tables with a workspace_id from the current schema and caches the answer", async () => {
        fakeDb({}, ["docs", "tasks", "bad name; DROP TABLE x"]);
        expect(await discoverWorkspaceTables()).toEqual(["docs", "tasks"]);
        await discoverWorkspaceTables();
        const sqls = mocks.query.mock.calls.map((c) => c[0] as string);
        expect(sqls.filter((s) => /information_schema/.test(s))).toHaveLength(1);
        expect(sqls[0]).toMatch(/TABLE_SCHEMA = DATABASE\(\)/);
        expect(sqls[0]).toMatch(/TABLE_TYPE = 'BASE TABLE'/);
    });
});

describe("purgeWorkspaceData", () => {
    it("deletes in batches of the configured size until a short batch, and counts every row", async () => {
        const { calls } = fakeDb({ docs: 2500 }, ["docs"]);
        const r = await purgeWorkspaceData({ log }, WS, { batchSize: 1000, sleepMs: 0 });
        expect(r.deleted.docs).toBe(2500);
        expect(calls.filter((c) => c === "docs").length).toBe(3 + 1); // 1000, 1000, 500 in pass 1; one more pass finds nothing
        expect(r.errors).toEqual([]);
        expect(r.passes).toBe(2);
        expect(mocks.execute.mock.calls.every((c) => /LIMIT 1000$/.test(c[0] as string))).toBe(true);
    });

    it("never touches a denylisted table, even though it was discovered, and reports it as retained", async () => {
        const { calls, rows } = fakeDb({ ai_credit_ledger: 50, ai_credit_purchases: 5, contact_suppressions: 2, docs: 1 }, ["ai_credit_ledger", "ai_credit_purchases", "contact_suppressions", "ai_usage_events", "docs"]);
        const r = await purgeWorkspaceData({ log }, WS, { sleepMs: 0 });
        for (const t of Object.keys(WORKSPACE_PURGE_DENYLIST)) expect(calls).not.toContain(t);
        expect(rows.ai_credit_ledger).toBe(50);
        expect(r.retained).toEqual(["ai_credit_ledger", "ai_credit_purchases", "ai_usage_events", "contact_suppressions"]);
        expect(r.deleted).toEqual({ docs: 1 });
    });

    it("keeps the old order: children by parent first, accounts and campaigns before leads, R2 objects before the files rows", async () => {
        const order: string[] = [];
        mocks.purgeFiles.mockImplementation(async () => {
            order.push("R2");
            return 2;
        });
        fakeDb({ "lead_sheets#child": 1, "leads#child": 1, linkedin_accounts: 1, campaigns: 1, leads: 1, files: 1, workspace_members: 1 }, ["leads", "files"]);
        mocks.execute.mockImplementationOnce(async () => ({ affectedRows: 0 }));
        const base = mocks.execute.getMockImplementation()!;
        mocks.execute.mockImplementation(async (sql: string, p: any[]) => {
            const m = /DELETE FROM `(\w+)` WHERE (\S+)/.exec(sql);
            if (m) order.push(m[2] === "workspace_id" ? m[1] : `${m[1]}#child`);
            return base(sql, p);
        });
        const r = await purgeWorkspaceData({ log }, WS, { sleepMs: 0, maxPasses: 1 });
        expect(r.files_removed).toBe(2);
        const first = (t: string) => order.indexOf(t);
        expect(first("lead_sheets#child")).toBeLessThan(first("linkedin_accounts"));
        expect(first("leads#child")).toBeLessThan(first("campaigns"));
        expect(first("linkedin_accounts")).toBeLessThan(first("campaigns"));
        expect(first("campaigns")).toBeLessThan(first("leads"));
        expect(first("R2")).toBeLessThan(first("files"));
        expect(first("R2")).toBeLessThan(first("workspace_members"));
        expect(CHILD_STEPS.map((s) => s.table)).toEqual(["lead_sheets", "leads"]);
    });

    it("tolerates a table that does not exist and reports it", async () => {
        fakeDb({ docs: 4 }, ["docs", "ghost"], { missingTables: ["ghost", "funnel_versions"] });
        const r = await purgeWorkspaceData({ log }, WS, { sleepMs: 0, maxPasses: 1 });
        expect(r.deleted.docs).toBe(4);
        expect(r.missing_tables).toContain("ghost");
        expect(r.missing_tables).toContain("funnel_versions");
        expect(r.errors).toEqual([]);
    });

    it("one failing table does not stop the others; the error is reported", async () => {
        fakeDb({ docs: 1, tasks: 2 }, ["docs", "tasks"], { failing: ["docs"] });
        const r = await purgeWorkspaceData({ log }, WS, { sleepMs: 0, maxPasses: 1 });
        expect(r.deleted.tasks).toBe(2);
        expect(r.errors).toEqual([{ table: "docs", message: "lock wait timeout" }]);
    });

    it("a second pass deletes rows a worker wrote after the first sweep, and only revisits tables that had rows", async () => {
        const { calls } = fakeDb({ docs: 3, tasks: 0 }, ["docs", "tasks"], { lateRows: { docs: 2 } });
        const r = await purgeWorkspaceData({ log }, WS, { sleepMs: 0 });
        expect(r.deleted.docs).toBe(5);
        expect(r.passes).toBe(3);
        expect(calls.filter((c) => c === "tasks")).toHaveLength(1); // pass 1 only
    });

    it("still runs the explicit steps when discovery fails, and says so", async () => {
        fakeDb({ campaigns: 2 }, []);
        mocks.query.mockRejectedValue(new Error("information_schema denied"));
        const r = await purgeWorkspaceData({ log }, WS, { sleepMs: 0, maxPasses: 1 });
        expect(r.deleted.campaigns).toBe(2);
        expect(r.errors[0].table).toBe("(discovery)");
    });
});

describe("purgeWorkspaceData guard", () => {
    it("refuses a blank or missing workspace id before any DELETE", async () => {
        fakeDb({}, ["docs"]);
        for (const bad of ["", "   ", undefined as any, null as any]) await expect(purgeWorkspaceData({ log }, bad)).rejects.toThrow(/workspaceId is required/);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});

describe("heartbeat inside the purge", () => {
    const beats = () => mocks.execute.mock.calls.filter((c) => /SET heartbeat_at = NOW\(3\) WHERE id/.test(c[0] as string)).length;
    const withJobSql = () => {
        const base = mocks.execute.getMockImplementation()!;
        mocks.execute.mockImplementation(async (sql: string, p: any[]) => (/workspace_purge_jobs/.test(sql) ? { affectedRows: 1 } : base(sql, p)));
    };

    it("beats after every batch of one big table, not just once per table", async () => {
        fakeDb({ docs: 5000 }, ["docs"]);
        withJobSql();
        await runWorkspacePurge({ log }, WS, "job-hb", { batchSize: 1000, sleepMs: 0, maxPasses: 1, heartbeatMs: 0 });
        expect(beats()).toBeGreaterThanOrEqual(5);
    });

    it("beats inside the R2 purge", async () => {
        fakeDb({}, ["docs"]);
        withJobSql();
        mocks.purgeFiles.mockImplementation(async (_ctx: any, _id: string, onBeat?: () => void) => {
            for (let i = 0; i < 4; i++) onBeat?.();
            return 4;
        });
        await runWorkspacePurge({ log }, WS, "job-hb2", { sleepMs: 0, maxPasses: 1, heartbeatMs: 0 });
        expect(beats()).toBeGreaterThanOrEqual(4);
    });

    it("is throttled: with the default 30 s interval a quick purge sends no extra heartbeat", async () => {
        fakeDb({ docs: 3000 }, ["docs"]);
        withJobSql();
        await runWorkspacePurge({ log }, WS, "job-hb3", { batchSize: 1000, sleepMs: 0, maxPasses: 1 });
        expect(beats()).toBe(0);
    });
});

describe("resumeWorkspacePurges", () => {
    it("closes a job that used up its attempts and went quiet as failed, with an error log, and does not run it", async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (/attempts >= \?/.test(sql)) return [{ id: "job-x", purged_workspace_id: WS, attempts: 5 }];
            return [];
        });
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        expect(await resumeWorkspacePurges({ log })).toBe(0);
        const upd = mocks.execute.mock.calls.find((c) => /SET status = 'failed'/.test(c[0] as string))!;
        expect(upd[1][0]).toMatch(/gave up after 5 attempts/);
        expect(upd[1][1]).toBe("job-x");
        expect(log.error).toHaveBeenCalledWith(expect.stringContaining("job-x"));
        expect(mocks.execute.mock.calls.some((c) => /DELETE FROM/.test(c[0] as string))).toBe(false);
    });

    it("does nothing when the jobs table is missing", async () => {
        mocks.query.mockRejectedValue(Object.assign(new Error("missing"), { errno: 1146 }));
        expect(await resumeWorkspacePurges({ log })).toBe(0);
    });
});

describe("runWorkspacePurge (job bookkeeping)", () => {
    it("claims the job, runs, and records done; a job someone else holds is skipped", async () => {
        fakeDb({ docs: 1 }, ["docs"]);
        const base = mocks.execute.getMockImplementation()!;
        const sqls: string[] = [];
        let claim = 1;
        mocks.execute.mockImplementation(async (sql: string, p: any[]) => {
            if (/workspace_purge_jobs/.test(sql)) {
                sqls.push(sql);
                return { affectedRows: /SET status = 'running'/.test(sql) ? claim : 1 };
            }
            return base(sql, p);
        });
        const r = await runWorkspacePurge({ log }, WS, "job-1", { sleepMs: 0 });
        expect(r?.deleted.docs).toBe(1);
        expect(sqls.some((s) => /SET status = 'running'/.test(s))).toBe(true);
        expect(sqls.some((s) => /SET status = \?, finished_at/.test(s))).toBe(true);
        expect(mocks.execute.mock.calls.find((c) => /finished_at/.test(c[0] as string))![1][0]).toBe("done");

        claim = 0;
        mocks.execute.mockClear();
        expect(await runWorkspacePurge({ log }, WS, "job-2", { sleepMs: 0 })).toBeNull();
        expect(mocks.execute.mock.calls.some((c) => /DELETE FROM/.test(c[0] as string))).toBe(false);
    });

    it("retries recording the result once, so a finished purge is not left running", async () => {
        fakeDb({ docs: 1 }, ["docs"]);
        const base = mocks.execute.getMockImplementation()!;
        let finishCalls = 0;
        mocks.execute.mockImplementation(async (sql: string, p: any[]) => {
            if (/SET status = \?, finished_at/.test(sql)) {
                finishCalls++;
                if (finishCalls === 1) throw new Error("connection lost");
                return { affectedRows: 1 };
            }
            if (/workspace_purge_jobs/.test(sql)) return { affectedRows: 1 };
            return base(sql, p);
        });
        await runWorkspacePurge({ log }, WS, "job-retry", { sleepMs: 0, maxPasses: 1 });
        expect(finishCalls).toBe(2);
        expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining("could not record the result"));
    });

    it("forgets the cached table list when a purge starts, so a table added meanwhile is seen", async () => {
        fakeDb({}, ["docs"]);
        await discoverWorkspaceTables();
        mocks.query.mockClear();
        await runWorkspacePurge({ log }, WS, null, { sleepMs: 0, maxPasses: 1 });
        expect(mocks.query.mock.calls.filter((c) => /information_schema/.test(c[0] as string))).toHaveLength(1);
    });

    it("runs without a job row when the jobs table is missing (migration 224 not applied)", async () => {
        fakeDb({ docs: 1 }, ["docs"]);
        const base = mocks.execute.getMockImplementation()!;
        mocks.execute.mockImplementation(async (sql: string, p: any[]) => {
            if (/workspace_purge_jobs/.test(sql)) throw Object.assign(new Error("missing"), { errno: 1146 });
            return base(sql, p);
        });
        const r = await runWorkspacePurge({ log }, WS, "job-3", { sleepMs: 0 });
        expect(r?.deleted.docs).toBe(1);
    });
});

// ------------------------------------------------------------------------------------------------------------------------
// The route
// ------------------------------------------------------------------------------------------------------------------------

describe("DELETE /api/v1/workspaces/:id", () => {
    const build = async () => {
        vi.resetModules();
        vi.doMock("../services/org.service.js", () => ({ addWorkspaceOwnerRow: vi.fn(), OrgError: class extends Error {}, workspaceCreationRule: vi.fn() }));
        vi.doMock("../lib/posthog-capture.js", () => ({ captureWorkspaceCreated: vi.fn() }));
        vi.doMock("../middleware/workspace-guard.js", () => ({ OWNED_BY_MY_INVITEE_SQL: "1=0" }));
        vi.doMock("../lib/workspace-role.js", () => ({ ORG_ADMIN_ACCESS_SQL: "1=0", schemaMissing: (e: any) => e?.errno === 1146 }));
        const routes = (await import("../routes/workspaces/index.js")).default;
        const app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any) => {
            request.auth = { userId: "owner-1" };
        });
        app.decorate("r2", null);
        app.decorate("log2", null);
        await app.register(routes as any);
        await app.ready();
        return app;
    };

    it("answers 202, ends access first (members, then the workspace row), and starts the background purge with a job id", async () => {
        const seq: string[] = [];
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (/FROM workspaces WHERE id = \? AND owner_user_id/.test(sql)) return { id: WS, owner_user_id: "owner-1" };
            if (/COUNT\(\*\)/.test(sql)) return { n: 2 };
            return null;
        });
        mocks.query.mockResolvedValue([]);
        mocks.execute.mockImplementation(async (sql: string) => {
            seq.push(sql.replace(/\s+/g, " ").slice(0, 60));
            return { affectedRows: /UPDATE workspace_purge_jobs/.test(sql) ? 1 : 0 };
        });
        const app = await build();
        const res = await app.inject({ method: "DELETE", url: `/api/v1/workspaces/${WS}` });
        expect(res.statusCode).toBe(202);
        const body = res.json();
        expect(body).toMatchObject({ success: true, status: "purging", deleted: { workspaces: 1, linkedin_accounts: 2, campaigns: 2 } });
        expect(typeof body.job_id).toBe("string");
        expect(seq[0]).toMatch(/DELETE FROM workspace_members/);
        expect(seq[1]).toMatch(/DELETE FROM workspaces WHERE id/);
        expect(seq[2]).toMatch(/INSERT INTO workspace_purge_jobs/);
        await new Promise((r) => setTimeout(r, 50)); // the background purge runs after the reply
        expect(seq.some((s) => /DELETE FROM `/.test(s))).toBe(true);
        await app.close();
    });

    it("404 and no delete for a workspace the caller does not own", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        const app = await build();
        const res = await app.inject({ method: "DELETE", url: `/api/v1/workspaces/${WS}` });
        expect(res.statusCode).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
        await app.close();
    });
});
