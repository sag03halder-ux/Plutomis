import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn(), queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute, queryOne: mocks.queryOne, query: vi.fn() }));

import { dismissTask, failInterruptedAtBoot, latestTask, startTask, sweepStale, viewOf } from "../services/ai-tasks/ai-tasks.service.js";

const ctx = { workspaceId: "w1", userId: "u1", role: "admin", log: { error: vi.fn() } };
const row = (over: any = {}) => ({ id: "t1", kind: "playbooks.compile", status: "running", stage: null, stages_json: null, params_json: "{}", result_json: null, error_code: null, error_message: null, error_status: null, created_at: new Date("2026-11-05T10:00:00Z"), updated_at: new Date("2026-11-05T10:00:01Z"), finished_at: null, ...over });
const sqls = () => mocks.execute.mock.calls.map((c) => String(c[0]));
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => { mocks.execute.mockReset(); mocks.queryOne.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 1 }); ctx.log.error.mockReset(); });

describe("viewOf", () => {
    it("shows the result only for a done task and the error only for a failed one", () => {
        expect(viewOf(row({ status: "done", result_json: '{"created":2}' })).result).toEqual({ created: 2 });
        expect(viewOf(row({ status: "running", result_json: '{"created":2}' })).result).toBeNull();
        expect(viewOf(row({ status: "failed", error_code: "no_sops", error_message: "No SOP", error_status: 422 })).error).toEqual({ code: "no_sops", message: "No SOP", status: 422 });
        expect(viewOf(row()).error).toBeNull();
    });
    it("survives broken JSON in a column", () => {
        const v = viewOf(row({ status: "done", result_json: "{oops", stages_json: "[" }));
        expect(v.result).toBeNull(); expect(v.stages).toEqual([]);
    });
});

describe("startTask", () => {
    it("inserts a running row, starts the runner, and stores its result when it finishes", async () => {
        mocks.queryOne.mockResolvedValue(row());
        const runner = vi.fn(async (report: any) => { await report("read", "2 documents"); return { created: 3 }; });
        const out = await startTask(ctx, "playbooks.compile", { force: true }, runner);
        expect(out.started).toBe(true);
        expect(sqls().some((s) => s.includes("INSERT INTO ai_tasks") && s.includes("'running'"))).toBe(true);
        await settle();
        expect(runner).toHaveBeenCalledTimes(1);
        const stageCall = mocks.execute.mock.calls.find((c) => String(c[0]).includes("SET stage = ?"));
        expect(stageCall?.[1][0]).toBe("read");
        expect(JSON.parse(stageCall![1][1])[0]).toMatchObject({ stage: "read", detail: "2 documents" });
        const done = mocks.execute.mock.calls.find((c) => String(c[0]).includes("status = 'done'"));
        expect(done?.[1][0]).toBe('{"created":3}');
        expect(String(done![0])).toContain("active_key = NULL");
    });
    it("a second start while one runs returns the running one and does not run again", async () => {
        mocks.execute.mockImplementation(async (sql: string) => { if (sql.includes("INSERT INTO ai_tasks")) throw Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY", errno: 1062 }); return { affectedRows: 0 }; });
        mocks.queryOne.mockResolvedValue(row({ id: "running-1" }));
        const runner = vi.fn();
        const out = await startTask(ctx, "playbooks.compile", {}, runner);
        expect(out).toMatchObject({ started: false, task: { id: "running-1", status: "running" } });
        await settle();
        expect(runner).not.toHaveBeenCalled();
    });
    it("a failure with a code and status is kept for the person; an unknown failure says nothing technical", async () => {
        mocks.queryOne.mockResolvedValue(row());
        await startTask(ctx, "brain.fill", {}, async () => { throw Object.assign(new Error("There is no SOP to read yet."), { status: 422, code: "no_sops" }); });
        await settle();
        let failed = mocks.execute.mock.calls.find((c) => String(c[0]).includes("error_status = ?"));
        expect(failed?.[1].slice(0, 3)).toEqual(["no_sops", "There is no SOP to read yet.", 422]);
        mocks.execute.mockClear();
        await startTask(ctx, "brain.fill", {}, async () => { throw new Error("ECONNRESET at 10.0.0.5:3306 password=hunter2"); });
        await settle();
        failed = mocks.execute.mock.calls.find((c) => String(c[0]).includes("error_status = ?"));
        expect(failed?.[1][0]).toBe("failed");
        expect(String(failed?.[1][1])).not.toMatch(/ECONNRESET|hunter2|10\.0\.0\.5/);
        expect(failed?.[1][2]).toBe(500);
        expect(ctx.log.error).toHaveBeenCalled();
    });
    it("rethrows an insert error that is not a duplicate", async () => {
        mocks.execute.mockImplementation(async (sql: string) => { if (sql.includes("INSERT INTO ai_tasks")) throw Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE", errno: 1146 }); return {}; });
        await expect(startTask(ctx, "brain.fill", {}, vi.fn())).rejects.toMatchObject({ code: "ER_NO_SUCH_TABLE" });
    });
});

describe("sweeping, reading, dismissing", () => {
    it("fails tasks whose heartbeat stopped, only in this workspace", async () => {
        await sweepStale("w1");
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("status = 'failed'"); expect(sql).toContain("INTERVAL 90 SECOND"); expect(sql).toContain("workspace_id = ?");
        expect(args[args.length - 1]).toBe("w1");
    });
    it("at boot every running task is failed", async () => {
        mocks.execute.mockResolvedValue({ affectedRows: 2 });
        expect(await failInterruptedAtBoot()).toBe(2);
        expect(String(mocks.execute.mock.calls[0][0])).toContain("WHERE status = 'running'");
    });
    it("latest sweeps first, skips dismissed ones, and is scoped to the workspace", async () => {
        mocks.queryOne.mockResolvedValue(row({ status: "done", result_json: "{}" }));
        const t = await latestTask(ctx, "brain.fill");
        expect(t?.status).toBe("done");
        const [sql, args] = mocks.queryOne.mock.calls[0];
        expect(sql).toContain("dismissed_at IS NULL"); expect(args).toEqual(["w1", "brain.fill"]);
        expect(sqls()[0]).toContain("UPDATE ai_tasks");
        mocks.queryOne.mockResolvedValue(null);
        expect(await latestTask(ctx, "brain.fill")).toBeNull();
    });
    it("dismiss never touches a running task", async () => {
        await dismissTask(ctx, "t1");
        const sql = sqls()[0];
        expect(sql).toContain("status <> 'running'"); expect(sql).toContain("workspace_id = ?");
    });
});
