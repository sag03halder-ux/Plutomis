/**
 * Tasks service (W1): number allocation, optimistic versions, who gets notified, mention parsing, workspace scoping
 * and the due reminder cron. The database is mocked with a small in-memory world; the shared layer (activity, links,
 * notify) is spied on so the tests see exactly what the service asks of it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    queryOne: vi.fn(),
    execute: vi.fn(),
    getPool: vi.fn(),
    notify: vi.fn(),
    recordActivity: vi.fn(),
    listActivityForEntity: vi.fn(),
    linkEntities: vi.fn(),
    unlinkEntities: vi.fn(),
    replaceMentions: vi.fn(),
    resolveWorkspaceAccess: vi.fn(),
    assertEntitiesInWorkspace: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: mocks.getPool }));
vi.mock("../services/notify.service.js", () => ({ notify: mocks.notify }));
vi.mock("../services/activity.service.js", () => ({ recordActivity: mocks.recordActivity, listActivityForEntity: mocks.listActivityForEntity }));
vi.mock("../services/entity-links.service.js", () => ({ linkEntities: mocks.linkEntities, unlinkEntities: mocks.unlinkEntities, replaceMentions: mocks.replaceMentions }));
vi.mock("../lib/workspace-role.js", () => ({ resolveWorkspaceAccess: mocks.resolveWorkspaceAccess }));
vi.mock("../lib/entity-labels.js", () => ({ describeEntities: vi.fn(async () => []) }));
vi.mock("../lib/entity-resolvers.js", async (orig) => ({
    ...(await orig<typeof import("../lib/entity-resolvers.js")>()),
    assertEntitiesInWorkspace: mocks.assertEntitiesInWorkspace,
    registerEntityResolver: vi.fn(),
}));

import { EntityRefError } from "../lib/entity-resolvers.js";
import { allocateTaskNumber, addComment, createTask, deleteTask, listTasks, runTaskDueReminders, TaskError, updateTask } from "../services/tasks.service.js";

const WS = "ws-1";
const OTHER_WS = "ws-2";
const ALICE = "alice";
const BOB = "bob";
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ctx = (userId = ALICE, workspaceId = WS, role = "owner") => ({ workspaceId, userId, role, log });

type Row = Record<string, any>;
let tasks: Map<string, Row>;
let counters: Map<string, number>;
let txLog: string[];

const taskRow = (over: Row = {}): Row => ({
    id: "t-1", workspace_id: WS, number: 1, project_id: null, title: "Call Anna", description_md: "", status: "todo", priority: 0,
    assignee_user_id: null, due_at: null, created_by_type: "user", created_by_id: ALICE, sort_order: 0, version: 1, reminded_at: null,
    completed_at: null, deleted_at: null, created_at: new Date(), updated_at: new Date(), project_name: null, project_key: null, project_color: null,
    link_count: 0, comment_count: 0, ...over,
});

beforeEach(() => {
    vi.clearAllMocks();
    tasks = new Map();
    counters = new Map();
    txLog = [];
    mocks.resolveWorkspaceAccess.mockImplementation(async (userId: string, ws: string) => ((userId === ALICE || userId === BOB) && ws === WS ? { role: "member", source: "table" } : null));
    mocks.assertEntitiesInWorkspace.mockResolvedValue(undefined);
    mocks.notify.mockResolvedValue({ success: true, notification_id: "n" });
    mocks.recordActivity.mockResolvedValue({ id: "e", created: true });
    mocks.linkEntities.mockResolvedValue({ created: true });
    mocks.replaceMentions.mockResolvedValue({ added: 0, removed: 0, total: 0 });
    mocks.listActivityForEntity.mockResolvedValue([]);

    mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM tasks t") && sql.includes("t.id = ?")) {
            const row = tasks.get(params[1]);
            return row && row.workspace_id === params[0] && !row.deleted_at ? row : null;
        }
        if (sql.includes("FROM task_projects")) return null;
        return null;
    });
    mocks.query.mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM `user` u")) return [];
        if (sql.includes("FROM tasks t") && sql.includes("t.assignee_user_id IS NOT NULL AND t.reminded_at IS NULL")) {
            const [now, from] = params as [Date, Date];
            return [...tasks.values()].filter(
                (r) => !r.deleted_at && ["backlog", "todo", "in_progress", "in_review"].includes(r.status) && r.assignee_user_id && !r.reminded_at && r.due_at && r.due_at <= now && r.due_at > from,
            );
        }
        if (sql.includes("FROM tasks t")) return [...tasks.values()].filter((r) => r.workspace_id === params[0]);
        return [];
    });
    mocks.execute.mockImplementation(async (sql: string, params: any[]) => {
        if (sql.startsWith("INSERT IGNORE INTO task_counters")) {
            if (!counters.has(params[0])) counters.set(params[0], 0);
            return { affectedRows: 1 };
        }
        if (sql.startsWith("UPDATE tasks SET reminded_at = ? WHERE")) {
            const row = tasks.get(params[1]);
            if (row && !row.reminded_at && row.workspace_id === params[2]) {
                row.reminded_at = params[0];
                return { affectedRows: 1 };
            }
            return { affectedRows: 0 };
        }
        if (sql.startsWith("UPDATE tasks SET reminded_at = NULL")) {
            tasks.get(params[0])!.reminded_at = null;
            return { affectedRows: 1 };
        }
        if (sql.startsWith("UPDATE tasks SET") && sql.includes("version = ?")) {
            const [id, ws, version] = params.slice(-3);
            const row = tasks.get(id);
            if (!row || row.workspace_id !== ws || row.deleted_at || Number(row.version) !== version) return { affectedRows: 0 };
            row.version = Number(row.version) + 1;
            return { affectedRows: 1 };
        }
        if (sql.startsWith("UPDATE tasks SET deleted_at")) {
            const row = tasks.get(params[1]);
            if (!row || row.workspace_id !== params[2]) return { affectedRows: 0 };
            row.deleted_at = params[0];
            return { affectedRows: 1 };
        }
        return { affectedRows: 1 };
    });
    // a connection whose statements are queued per workspace counter, as the real row lock would
    mocks.getPool.mockReturnValue({
        getConnection: async () => ({
            beginTransaction: async () => void txLog.push("begin"),
            commit: async () => void txLog.push("commit"),
            rollback: async () => void txLog.push("rollback"),
            release: () => void txLog.push("release"),
            execute: async (sql: string, params: any[]) => {
                if (sql.startsWith("UPDATE task_counters")) counters.set(params[0], (counters.get(params[0]) ?? 0) + 1);
                if (sql.startsWith("INSERT INTO tasks")) {
                    const [id, ws, number, project_id, title, description_md, status, priority, assignee, due_at, createdBy] = params;
                    tasks.set(id, taskRow({ id, workspace_id: ws, number, project_id, title, description_md, status, priority, assignee_user_id: assignee, due_at, created_by_id: createdBy }));
                }
                return [{ affectedRows: 1 }];
            },
            query: async (sql: string, params: any[]) => (sql.includes("task_counters") ? [[{ last_number: counters.get(params[0]) }]] : [[]]),
        }),
    });
});

const sqlCalls = () => [...mocks.query.mock.calls, ...mocks.queryOne.mock.calls, ...mocks.execute.mock.calls] as [string, any[]][];

describe("task numbers", () => {
    it("allocates by bumping the workspace counter inside the transaction and reading it back", async () => {
        const a = await createTask(ctx(), { title: "one" });
        const b = await createTask(ctx(), { title: "two" });
        const c = await createTask(ctx(ALICE, WS), { title: "three" });
        expect([a.number, b.number, c.number]).toEqual([1, 2, 3]);
        expect(a.key).toBe("T-1");
        expect(txLog.filter((s) => s === "commit")).toHaveLength(3);
        expect(txLog.filter((s) => s === "release")).toHaveLength(3);
    });

    it("keeps one counter per workspace", async () => {
        mocks.resolveWorkspaceAccess.mockResolvedValue({ role: "member", source: "table" });
        await createTask(ctx(), { title: "a" });
        const other = await createTask(ctx("zed", OTHER_WS), { title: "b" });
        expect(other.number).toBe(1);
        expect(counters.get(WS)).toBe(1);
        expect(counters.get(OTHER_WS)).toBe(1);
    });

    it("locks with an UPDATE and never inserts the counter inside the transaction (that deadlocks under load)", async () => {
        const executed: string[] = [];
        const conn = {
            execute: vi.fn(async (sql: string) => void executed.push(sql)),
            query: vi.fn(async () => [[{ last_number: 7 }]]),
        };
        expect(await allocateTaskNumber(conn, WS)).toBe(7);
        expect(executed).toHaveLength(1);
        expect(executed[0]).toMatch(/^UPDATE task_counters SET last_number = last_number \+ 1 WHERE workspace_id = \?/);
    });

    it("rolls back and releases when the insert fails, and retries a deadlock", async () => {
        let first = true;
        mocks.getPool.mockReturnValue({
            getConnection: async () => ({
                beginTransaction: async () => void txLog.push("begin"),
                commit: async () => void txLog.push("commit"),
                rollback: async () => void txLog.push("rollback"),
                release: () => void txLog.push("release"),
                execute: async (sql: string) => {
                    if (sql.startsWith("UPDATE task_counters") && first) {
                        first = false;
                        throw Object.assign(new Error("Deadlock"), { code: "ER_LOCK_DEADLOCK", errno: 1213 });
                    }
                    return [{ affectedRows: 1 }];
                },
                query: async () => [[{ last_number: 5 }]],
            }),
        });
        const task = await createTask(ctx(), { title: "retry" }).catch((e) => e);
        // the row is not in our fake map, so reading it back is a 404, but the transaction itself was retried and committed
        expect(txLog.slice(0, 4)).toEqual(["begin", "rollback", "release", "begin"]);
        expect(txLog).toContain("commit");
        expect(task).toBeInstanceOf(TaskError);
    });
});

describe("create", () => {
    it("refuses an assignee who cannot open the workspace, with the same 404 as a missing user", async () => {
        const err = await createTask(ctx(), { title: "x", assignee_user_id: "stranger" }).catch((e) => e);
        expect(err).toMatchObject({ status: 404, code: "not_found" });
        const missing = await createTask(ctx(), { title: "x", assignee_user_id: "nobody-at-all" }).catch((e) => e);
        expect(missing.message).toBe(err.message);
        expect(mocks.getPool).not.toHaveBeenCalled();
    });

    it("404s a foreign link target before anything is written", async () => {
        mocks.assertEntitiesInWorkspace.mockRejectedValue(new EntityRefError("foreign_entity", "That lead does not exist in this workspace"));
        const err = await createTask(ctx(), { title: "x", links: [{ type: "lead", id: "lead-of-ws-2" }] }).catch((e) => e);
        expect(err).toMatchObject({ status: 404 });
        expect(mocks.getPool).not.toHaveBeenCalled();
    });

    it("400s a description that links to something outside the workspace, naming the field", async () => {
        mocks.assertEntitiesInWorkspace.mockRejectedValue(new EntityRefError("foreign_entity", "x"));
        const err = await createTask(ctx(), { title: "x", description_md: "see [Anna](gp:lead/other)" }).catch((e) => e);
        expect(err).toMatchObject({ status: 400, violations: [{ field: "description_md" }] });
    });

    it("lets a viewer read but not write", async () => {
        await expect(createTask(ctx(ALICE, WS, "viewer"), { title: "x" })).rejects.toMatchObject({ status: 403 });
    });

    it("writes task_created, links, and notifies the assignee but never the actor", async () => {
        await createTask(ctx(ALICE), { title: "Assigned", assignee_user_id: BOB, links: [{ type: "lead", id: "lead-1" }] });
        expect(mocks.recordActivity).toHaveBeenCalledWith(null, expect.objectContaining({ action: "task_created", actor_type: "user", actor_id: ALICE, workspace_id: WS, entity: expect.objectContaining({ type: "task" }), also: [{ type: "lead", id: "lead-1" }] }));
        expect(mocks.linkEntities).toHaveBeenCalledWith(null, expect.objectContaining({ kind: "association", to: { type: "lead", id: "lead-1" } }), expect.anything());
        expect(mocks.notify).toHaveBeenCalledTimes(1);
        expect(mocks.notify.mock.calls[0][1]).toMatchObject({ user_id: BOB, type: "task_assigned", workspace_id: WS, entity_type: "task" });
        expect(mocks.notify.mock.calls[0][1].action_url).toMatch(/^\/tasks\?task=/);

        mocks.notify.mockClear();
        await createTask(ctx(ALICE), { title: "Mine", assignee_user_id: ALICE });
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it("a side effect that throws does not fail the create", async () => {
        mocks.recordActivity.mockRejectedValue(new Error("db down"));
        mocks.notify.mockRejectedValue(new Error("db down"));
        const task = await createTask(ctx(), { title: "still created", assignee_user_id: BOB });
        expect(task.title).toBe("still created");
        expect(log.warn).toHaveBeenCalled();
    });
});

describe("mentions", () => {
    const ref = (type: string, id: string, label = "L") => `[${label}](gp:${type}/${id})`;

    it("derives mention links from the description and notifies mentioned users once, not the actor", async () => {
        await createTask(ctx(ALICE), { title: "t", description_md: `${ref("user", BOB, "Bob")} and again ${ref("user", BOB, "Bob")} and ${ref("user", ALICE, "Me")} and ${ref("lead", "lead-1", "Anna")} and gp:bogus/1 [x](gp:bogus/1)` });
        const call = mocks.replaceMentions.mock.calls[0][1];
        expect(call.from.type).toBe("task");
        expect(call.refs.map((r: any) => `${r.type}/${r.id}`).sort()).toEqual([`lead/lead-1`, `user/${ALICE}`, `user/${BOB}`].sort());
        const mentioned = mocks.notify.mock.calls.map((c) => c[1]).filter((n) => n.type === "task_mentioned");
        expect(mentioned.map((n) => n.user_id)).toEqual([BOB]);
    });

    it("only notifies people newly mentioned by an edit", async () => {
        tasks.set("t-1", taskRow({ description_md: `hi ${ref("user", BOB, "Bob")}` }));
        await updateTask(ctx(ALICE), "t-1", { version: 1, description_md: `hi ${ref("user", BOB, "Bob")} again` });
        expect(mocks.notify).not.toHaveBeenCalled();
        tasks.set("t-2", taskRow({ id: "t-2", number: 2, description_md: "" }));
        await updateTask(ctx(ALICE), "t-2", { version: 1, description_md: `now ${ref("user", BOB, "Bob")}` });
        expect(mocks.notify).toHaveBeenCalledTimes(1);
        expect(mocks.notify.mock.calls[0][1]).toMatchObject({ user_id: BOB, type: "task_mentioned" });
    });

    it("a comment mentioning someone sends mentioned, not also commented, and tells assignee and creator except the actor", async () => {
        tasks.set("t-1", taskRow({ assignee_user_id: BOB, created_by_id: ALICE }));
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => {
            if (sql.includes("FROM tasks t")) return tasks.get(params[1]) ?? null;
            if (sql.includes("FROM task_comments")) return { id: "c-1", workspace_id: WS, task_id: "t-1", author_user_id: ALICE, body_md: "x", created_at: new Date(), updated_at: new Date(), edited_at: null };
            return null;
        });
        await addComment(ctx(ALICE), "t-1", `ping ${ref("user", BOB, "Bob")}`);
        const sent = mocks.notify.mock.calls.map((c) => [c[1].user_id, c[1].type]);
        expect(sent).toEqual([[BOB, "task_mentioned"]]);

        mocks.notify.mockClear();
        await addComment(ctx(BOB), "t-1", "plain reply");
        expect(mocks.notify.mock.calls.map((c) => [c[1].user_id, c[1].type])).toEqual([[ALICE, "task_commented"]]);
        expect(mocks.recordActivity).toHaveBeenCalledWith(null, expect.objectContaining({ action: "note_added" }));
    });

    it("a comment that links outside the workspace is a 400 on body_md and writes nothing", async () => {
        tasks.set("t-1", taskRow());
        mocks.assertEntitiesInWorkspace.mockRejectedValue(new EntityRefError("foreign_entity", "x"));
        const err = await addComment(ctx(ALICE), "t-1", ref("lead", "x")).catch((e) => e);
        expect(err).toMatchObject({ status: 400, violations: [{ field: "body_md" }] });
        expect(mocks.execute.mock.calls.some((c) => String(c[0]).startsWith("INSERT INTO task_comments"))).toBe(false);
    });
});

describe("optimistic versions", () => {
    it("409 stale with the current task when the version differs, and no UPDATE runs", async () => {
        tasks.set("t-1", taskRow({ version: 3 }));
        const err = await updateTask(ctx(), "t-1", { version: 2, title: "new" }).catch((e) => e);
        expect(err).toBeInstanceOf(TaskError);
        expect(err).toMatchObject({ status: 409, code: "stale" });
        expect(err.task).toMatchObject({ id: "t-1", version: 3 });
        expect(mocks.execute.mock.calls.some((c) => String(c[0]).startsWith("UPDATE tasks SET"))).toBe(false);
    });

    it("409 when the row changes between the read and the guarded UPDATE", async () => {
        tasks.set("t-1", taskRow({ version: 2 }));
        mocks.execute.mockImplementation(async (sql: string) => {
            if (sql.startsWith("UPDATE tasks SET")) {
                tasks.get("t-1")!.version = 3; // someone else won
                return { affectedRows: 0 };
            }
            return { affectedRows: 1 };
        });
        await expect(updateTask(ctx(), "t-1", { version: 2, title: "new" })).rejects.toMatchObject({ status: 409, code: "stale" });
    });

    it("the UPDATE is guarded by version and workspace", async () => {
        tasks.set("t-1", taskRow({ version: 2 }));
        const task = await updateTask(ctx(), "t-1", { version: 2, status: "done" });
        expect(task.version).toBe(3);
        const [sql, params] = mocks.execute.mock.calls.find((c) => String(c[0]).startsWith("UPDATE tasks SET"))!;
        expect(sql).toContain("workspace_id = ? AND deleted_at IS NULL AND version = ?");
        expect(params.slice(-3)).toEqual(["t-1", WS, 2]);
        expect(mocks.recordActivity.mock.calls.map((c) => c[1].action).sort()).toEqual(["status_changed", "task_done"]);
    });

    it("an update that changes nothing keeps the version and writes nothing", async () => {
        tasks.set("t-1", taskRow({ version: 2 }));
        const task = await updateTask(ctx(), "t-1", { version: 2, title: "Call Anna", priority: 0 });
        expect(task.version).toBe(2);
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.recordActivity).not.toHaveBeenCalled();
    });

    it("assigning someone else notifies them; assigning yourself or clearing does not", async () => {
        tasks.set("t-1", taskRow());
        await updateTask(ctx(ALICE), "t-1", { version: 1, assignee_user_id: BOB });
        expect(mocks.notify.mock.calls.map((c) => [c[1].user_id, c[1].type])).toEqual([[BOB, "task_assigned"]]);
        mocks.notify.mockClear();
        await updateTask(ctx(ALICE), "t-1", { version: 2, assignee_user_id: ALICE });
        await updateTask(ctx(ALICE), "t-1", { version: 3, assignee_user_id: null });
        expect(mocks.notify).not.toHaveBeenCalled();
    });
});

describe("workspace scoping", () => {
    it("a task of another workspace is the same 404 as a missing one, for every task operation", async () => {
        tasks.set("t-1", taskRow({ workspace_id: OTHER_WS }));
        const other = ctx(ALICE, WS);
        const ops: [string, () => Promise<unknown>][] = [
            ["update", () => updateTask(other, "t-1", { version: 1, title: "x" })],
            ["delete", () => deleteTask(other, "t-1")],
            ["comment", () => addComment(other, "t-1", "x")],
        ];
        for (const [name, op] of ops) {
            const foreign = await op().catch((e) => e);
            expect(foreign, name).toMatchObject({ status: 404, code: "not_found", message: "Task not found" });
        }
        const missing = await updateTask(other, "does-not-exist", { version: 1, title: "x" }).catch((e) => e);
        expect(missing.message).toBe("Task not found");
        expect(mocks.execute.mock.calls.some((c) => /UPDATE tasks|INSERT INTO task_comments/.test(String(c[0])))).toBe(false);
    });

    it("every statement that touches tasks carries the workspace id", async () => {
        tasks.set("t-1", taskRow());
        await updateTask(ctx(), "t-1", { version: 1, title: "x" });
        await listTasks(ctx(), { status: "todo", assignee: "me", q: "a_b%" });
        for (const [sql, params] of sqlCalls()) {
            if (!/\b(FROM|UPDATE|INTO) tasks\b/.test(sql)) continue;
            expect(sql, sql).toMatch(/workspace_id = \?/);
            expect(params, sql).toContain(WS);
        }
    });

    it("list escapes LIKE wildcards and builds a keyset cursor", async () => {
        mocks.query.mockImplementation(async () => [taskRow({ id: "a", number: 9, status: "todo", sort_order: 1.5 }), taskRow({ id: "b", number: 8, status: "todo", sort_order: 1.5 })]);
        const page = await listTasks(ctx(), { limit: 1, q: "50%_off" });
        const [sql, params] = mocks.query.mock.calls[0];
        expect(params).toContain("%50\\%\\_off%");
        expect(sql).toContain("LIMIT 2");
        expect(page.tasks).toHaveLength(1);
        expect(JSON.parse(Buffer.from(page.next_cursor!, "base64url").toString())).toEqual([2, 1.5, 9]);
        await expect(listTasks(ctx(), { cursor: "not-a-cursor" })).rejects.toMatchObject({ status: 400 });
    });
});

describe("delete", () => {
    it("the creator and an owner or admin may delete, another member may not", async () => {
        tasks.set("t-1", taskRow({ created_by_id: BOB }));
        await expect(deleteTask(ctx(ALICE, WS, "member"), "t-1")).rejects.toMatchObject({ status: 403 });
        await expect(deleteTask(ctx(BOB, WS, "member"), "t-1")).resolves.toBeUndefined();
        tasks.set("t-2", taskRow({ id: "t-2", created_by_id: BOB }));
        await expect(deleteTask(ctx(ALICE, WS, "admin"), "t-2")).resolves.toBeUndefined();
        expect(tasks.get("t-2")!.deleted_at).toBeInstanceOf(Date);
    });

    it("records the event before the soft delete, while the task still resolves", async () => {
        tasks.set("t-1", taskRow());
        const order: string[] = [];
        mocks.recordActivity.mockImplementation(async () => void order.push("activity"));
        const base = mocks.execute.getMockImplementation()!;
        mocks.execute.mockImplementation(async (sql: string, params: any[]) => {
            if (sql.startsWith("UPDATE tasks SET deleted_at")) order.push("delete");
            return base(sql, params);
        });
        await deleteTask(ctx(), "t-1");
        expect(order).toEqual(["activity", "delete"]);
    });
});

describe("due reminders", () => {
    const now = new Date("2026-10-31T12:00:00Z");
    const minutesAgo = (m: number) => new Date(now.getTime() - m * 60000);

    it("reminds once, and a second run does nothing", async () => {
        tasks.set("due", taskRow({ id: "due", number: 5, assignee_user_id: BOB, due_at: minutesAgo(20) }));
        const first = await runTaskDueReminders(log, now);
        const second = await runTaskDueReminders(log, now);
        const third = await runTaskDueReminders(log, new Date(now.getTime() + 30 * 60000));
        expect(first).toMatchObject({ scanned: 1, reminded: 1 });
        expect(second).toMatchObject({ scanned: 0, reminded: 0 });
        expect(third).toMatchObject({ scanned: 0, reminded: 0 });
        expect(mocks.notify).toHaveBeenCalledTimes(1);
        expect(mocks.notify.mock.calls[0][1]).toMatchObject({ user_id: BOB, type: "task_due", workspace_id: WS, entity_id: "due", action_url: "/tasks?task=due", title: "T-5 is due" });
    });

    it("claims the row before notifying, so two workers cannot both send", async () => {
        tasks.set("due", taskRow({ id: "due", assignee_user_id: BOB, due_at: minutesAgo(5) }));
        const [a, b] = await Promise.all([runTaskDueReminders(log, now), runTaskDueReminders(log, now)]);
        expect(a.reminded + b.reminded).toBe(1);
        expect(mocks.notify).toHaveBeenCalledTimes(1);
    });

    it("skips tasks due long ago, due later, done, unassigned or already reminded", async () => {
        tasks.set("old", taskRow({ id: "old", assignee_user_id: BOB, due_at: minutesAgo(300) }));
        tasks.set("later", taskRow({ id: "later", assignee_user_id: BOB, due_at: new Date(now.getTime() + 60000) }));
        tasks.set("done", taskRow({ id: "done", assignee_user_id: BOB, due_at: minutesAgo(5), status: "done" }));
        tasks.set("nobody", taskRow({ id: "nobody", assignee_user_id: null, due_at: minutesAgo(5) }));
        tasks.set("again", taskRow({ id: "again", assignee_user_id: BOB, due_at: minutesAgo(5), reminded_at: minutesAgo(1) }));
        expect(await runTaskDueReminders(log, now)).toMatchObject({ scanned: 0, reminded: 0 });
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it("releases the claim when the notification fails outright so the next run retries", async () => {
        tasks.set("due", taskRow({ id: "due", assignee_user_id: BOB, due_at: minutesAgo(5) }));
        mocks.notify.mockResolvedValueOnce({ success: false, error: "db" });
        expect(await runTaskDueReminders(log, now)).toMatchObject({ reminded: 0 });
        expect(tasks.get("due")!.reminded_at).toBeNull();
        expect(await runTaskDueReminders(log, now)).toMatchObject({ reminded: 1 });
    });

    it("counts a skipped notification (muted, not a member) as claimed but not reminded", async () => {
        tasks.set("due", taskRow({ id: "due", assignee_user_id: BOB, due_at: minutesAgo(5) }));
        mocks.notify.mockResolvedValue({ success: true, skipped: "muted_in_app" });
        expect(await runTaskDueReminders(log, now)).toMatchObject({ reminded: 0, skipped: 1 });
        expect(tasks.get("due")!.reminded_at).toBeInstanceOf(Date);
    });

    it("is a no-op until migration 36 is applied", async () => {
        mocks.query.mockRejectedValue(Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE", errno: 1146 }));
        expect(await runTaskDueReminders(log, now)).toMatchObject({ success: true, scanned: 0 });
    });

    it("moving due_at or the assignee re-arms the reminder", async () => {
        tasks.set("t-1", taskRow({ reminded_at: new Date() }));
        await updateTask(ctx(), "t-1", { version: 1, due_at: new Date("2027-01-01T00:00:00Z") });
        const [sql] = mocks.execute.mock.calls.find((c) => String(c[0]).startsWith("UPDATE tasks SET"))!;
        expect(sql).toContain("reminded_at = ?");
    });
});
