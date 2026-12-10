/**
 * Tasks routes (W1): validation table with violations[], the same 404 for a foreign id as for a missing one on every
 * route, 409 stale, viewer read-only, empty DELETE bodies. The real service runs on top of a mocked database that
 * holds one task in workspace ws-A; requests come in as workspace ws-A or ws-B through the x-workspace-id header.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), getPool: vi.fn(), notify: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: mocks.getPool }));
vi.mock("../services/notify.service.js", () => ({ notify: mocks.notify }));
vi.mock("../services/activity.service.js", () => ({ recordActivity: vi.fn(async () => ({ id: "e", created: true })), listActivityForEntity: vi.fn(async () => []) }));
vi.mock("../services/entity-links.service.js", () => ({ linkEntities: vi.fn(async () => ({ created: true })), unlinkEntities: vi.fn(async () => ({ removed: 0 })), replaceMentions: vi.fn(async () => ({})) }));
vi.mock("../lib/entity-labels.js", () => ({ describeEntities: vi.fn(async () => []) }));
vi.mock("../lib/workspace-role.js", () => ({ resolveWorkspaceAccess: vi.fn(async () => ({ role: "member", source: "table" })) }));
vi.mock("../lib/entity-resolvers.js", async (orig) => ({
    ...(await orig<typeof import("../lib/entity-resolvers.js")>()),
    assertEntitiesInWorkspace: vi.fn(async () => undefined),
    registerEntityResolver: vi.fn(),
}));
// The real guard is covered by tenant-guard tests; here the header decides the workspace and x-role the role.
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: request.headers["x-workspace-id"], role: request.headers["x-role"] ?? "member" };
    },
}));

const WS_A = "ws-A";
const WS_B = "ws-B";
const TASK = "11111111-1111-4111-8111-111111111111";
const COMMENT = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const NOT_FOUND_TASK = { success: false, error: { code: "not_found", message: "Task not found" } };

const row = (over: Record<string, any> = {}) => ({
    id: TASK, workspace_id: WS_A, number: 4, project_id: null, title: "T", description_md: "", status: "todo", priority: 0, assignee_user_id: null, due_at: null,
    created_by_type: "user", created_by_id: "u1", sort_order: 0, version: 3, reminded_at: null, completed_at: null, deleted_at: null, created_at: new Date(), updated_at: new Date(),
    project_name: null, project_key: null, project_color: null, link_count: 0, comment_count: 0, ...over,
});

let app: ReturnType<typeof Fastify>;
beforeAll(async () => {
    const routes = (await import("../routes/tasks/index.js")).default;
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorateRequest("workspace", null);
    app.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u1" };
    });
    await app.register(routes as any);
    await app.ready();
});
afterAll(async () => {
    await app?.close();
});

const seen: [string, any[]][] = [];
beforeEach(() => {
    vi.clearAllMocks();
    seen.length = 0;
    // one task and one comment in ws-A and one project; everything is looked up by workspace
    mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => {
        seen.push([sql, params]);
        if (sql.includes("FROM tasks t") && sql.includes("t.id = ?")) return params[0] === WS_A && params[1] === TASK ? row() : null;
        if (sql.includes("FROM task_comments")) return params[0] === WS_A && params[2] === COMMENT ? { id: COMMENT, workspace_id: WS_A, task_id: TASK, author_user_id: "u1", body_md: "hi", created_at: new Date(), updated_at: new Date(), edited_at: null } : null;
        if (sql.includes("FROM task_projects")) return params[0] === WS_A && params.includes(PROJECT) ? { id: PROJECT, name: "P", key: "PRJ", color: null, archived_at: null, open_count: 0 } : null;
        if (sql.includes("COUNT(*) AS n")) return { n: 0 };
        return null;
    });
    mocks.query.mockImplementation(async (sql: string, params: any[]) => {
        seen.push([sql, params]);
        return [];
    });
    mocks.execute.mockImplementation(async (sql: string, params: any[]) => {
        seen.push([sql, params]);
        return { affectedRows: params?.includes(WS_A) ? 1 : 0 };
    });
    mocks.getPool.mockReturnValue({
        getConnection: async () => ({
            beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
            execute: async () => [{ affectedRows: 1 }],
            query: async () => [[{ last_number: 1 }]],
        }),
    });
    mocks.notify.mockResolvedValue({ success: true });
});

const call = (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: method as any, url, payload: payload as any, headers: { "x-workspace-id": WS_A, ...headers } });

describe("validation", () => {
    const tooLong = (n: number) => "x".repeat(n);
    const cases: [string, string, string, unknown, string][] = [
        // method, url, name, body, field that must be named
        ["POST", "/api/v1/tasks", "no title", {}, "title"],
        ["POST", "/api/v1/tasks", "empty title", { title: "   " }, "title"],
        ["POST", "/api/v1/tasks", "title 301", { title: tooLong(301) }, "title"],
        ["POST", "/api/v1/tasks", "title not text", { title: 5 }, "title"],
        ["POST", "/api/v1/tasks", "description 20001", { title: "a", description_md: tooLong(20001) }, "description_md"],
        ["POST", "/api/v1/tasks", "bad status", { title: "a", status: "open" }, "status"],
        ["POST", "/api/v1/tasks", "priority 5", { title: "a", priority: 5 }, "priority"],
        ["POST", "/api/v1/tasks", "priority -1", { title: "a", priority: -1 }, "priority"],
        ["POST", "/api/v1/tasks", "priority 1.5", { title: "a", priority: 1.5 }, "priority"],
        ["POST", "/api/v1/tasks", "priority as text", { title: "a", priority: "2" }, "priority"],
        ["POST", "/api/v1/tasks", "due_at junk", { title: "a", due_at: "tomorrow" }, "due_at"],
        ["POST", "/api/v1/tasks", "due_at impossible", { title: "a", due_at: "2026-13-45" }, "due_at"],
        ["POST", "/api/v1/tasks", "21 links", { title: "a", links: Array.from({ length: 21 }, (_, i) => ({ type: "lead", id: `l${i}` })) }, "links"],
        ["POST", "/api/v1/tasks", "link type not allowed", { title: "a", links: [{ type: "doc", id: "d" }] }, "links.0.type"],
        ["POST", "/api/v1/tasks", "link id with spaces", { title: "a", links: [{ type: "lead", id: "a b" }] }, "links.0.id"],
        ["POST", "/api/v1/tasks", "unknown field", { title: "a", created_by_id: "x" }, "created_by_id"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "no version", { title: "a" }, "version"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "version 0", { version: 0 }, "version"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "version as text", { version: "3" }, "version"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "title empty", { version: 3, title: "" }, "title"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "status bad", { version: 3, status: "nope" }, "status"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "priority null", { version: 3, priority: null }, "priority"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "sort_order text", { version: 3, sort_order: "1" }, "sort_order"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "cannot set number", { version: 3, number: 9 }, "number"],
        ["PATCH", `/api/v1/tasks/${TASK}`, "cannot set workspace_id to another", { version: 3, workspace_id: WS_A, deleted_at: "x" }, "deleted_at"],
        ["POST", `/api/v1/tasks/${TASK}/comments`, "comment missing", {}, "body_md"],
        ["POST", `/api/v1/tasks/${TASK}/comments`, "comment blank", { body_md: "  " }, "body_md"],
        ["POST", `/api/v1/tasks/${TASK}/comments`, "comment 10001", { body_md: tooLong(10001) }, "body_md"],
        ["PATCH", `/api/v1/tasks/${TASK}/comments/${COMMENT}`, "edit comment blank", { body_md: "" }, "body_md"],
        ["POST", `/api/v1/tasks/${TASK}/links`, "link type bad", { type: "person", id: "x" }, "type"],
        ["POST", `/api/v1/tasks/${TASK}/links`, "link id missing", { type: "lead" }, "id"],
        ["DELETE", `/api/v1/tasks/${TASK}/links`, "unlink type bad", { type: "doc", id: "x" }, "type"],
        ["POST", "/api/v1/task-projects", "project no name", {}, "name"],
        ["POST", "/api/v1/task-projects", "project name 81", { name: tooLong(81) }, "name"],
        ["POST", "/api/v1/task-projects", "key one letter", { name: "a", key: "A" }, "key"],
        ["POST", "/api/v1/task-projects", "key seven letters", { name: "a", key: "ABCDEFG" }, "key"],
        ["POST", "/api/v1/task-projects", "key with digit", { name: "a", key: "AB1" }, "key"],
        ["POST", "/api/v1/task-projects", "color junk", { name: "a", color: "<script>" }, "color"],
        ["PATCH", `/api/v1/task-projects/${PROJECT}`, "archived text", { archived: "yes" }, "archived"],
        ["GET", "/api/v1/tasks?limit=0", "limit 0", undefined, "limit"],
        ["GET", "/api/v1/tasks?limit=501", "limit 501", undefined, "limit"],
        ["GET", "/api/v1/tasks?limit=abc", "limit text", undefined, "limit"],
        ["GET", "/api/v1/tasks?bogus=1", "unknown query", undefined, "bogus"],
        ["GET", "/api/v1/tasks?status=nope", "status filter", undefined, "status"],
        ["GET", "/api/v1/tasks?priority=9", "priority filter", undefined, "priority"],
        ["GET", "/api/v1/tasks?linked_type=lead", "linked_type alone", undefined, "linked_type"],
        ["GET", "/api/v1/tasks?linked_type=doc&linked_id=x", "linked type not allowed", undefined, "linked_type"],
        ["GET", "/api/v1/tasks?cursor=zzz", "cursor", undefined, "cursor"],
    ];

    it.each(cases)("%s %s: %s is 400 with violations naming the field and writes nothing", async (method, url, _name, body, field) => {
        const res = await call(method, url, body);
        expect(res.statusCode).toBe(400);
        const json = res.json();
        expect(json.success).toBe(false);
        expect(json.error.code).toBe("invalid_request");
        expect(typeof json.error.message).toBe("string");
        expect(json.violations.map((v: any) => v.field)).toContain(field);
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.getPool).not.toHaveBeenCalled();
    });

    const accepted: [string, unknown][] = [
        ["title 300", { title: "x".repeat(300) }],
        ["description 20000", { title: "a", description_md: "x".repeat(20000) }],
        ["20 links", { title: "a", links: Array.from({ length: 20 }, (_, i) => ({ type: "lead", id: `l${i}` })) }],
        ["due_at date only", { title: "a", due_at: "2026-11-05" }],
        ["due_at with offset", { title: "a", due_at: "2026-11-05T10:00:00+05:30" }],
        ["priority 0 and 4", { title: "a", priority: 4 }],
        ["workspace_id repeated in body", { title: "a", workspace_id: WS_A }],
    ];
    it.each(accepted)("POST /api/v1/tasks accepts %s", async (_name, body) => {
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => (sql.includes("FROM tasks t") ? row({ id: params[1] }) : null));
        const res = await call("POST", "/api/v1/tasks", body);
        expect(res.statusCode, res.body).toBe(201);
        expect(res.json().task.key).toBe("T-4");
    });
});

describe("404 for a foreign id is the same as for a missing id", () => {
    const routes: [string, string, () => string, unknown][] = [
        ["GET", "task", () => `/api/v1/tasks/@`, undefined],
        ["PATCH", "task", () => `/api/v1/tasks/@`, { version: 1, title: "x" }],
        ["DELETE", "task", () => `/api/v1/tasks/@`, undefined],
        ["POST", "task comments", () => `/api/v1/tasks/@/comments`, { body_md: "x" }],
        ["PATCH", "task comment", () => `/api/v1/tasks/@/comments/${COMMENT}`, { body_md: "x" }],
        ["DELETE", "task comment", () => `/api/v1/tasks/@/comments/${COMMENT}`, undefined],
        ["POST", "task links", () => `/api/v1/tasks/@/links`, { type: "lead", id: "lead-1" }],
        ["DELETE", "task links", () => `/api/v1/tasks/@/links`, { type: "lead", id: "lead-1" }],
    ];
    it.each(routes)("%s %s", async (method, _name, url, body) => {
        const missing = await call(method, url().replace("@", "99999999-9999-4999-8999-999999999999"), body);
        const foreign = await call(method, url().replace("@", TASK), body, { "x-workspace-id": WS_B });
        const own = await call(method, url().replace("@", TASK), body);
        expect(missing.statusCode).toBe(404);
        expect(foreign.statusCode).toBe(404);
        expect(foreign.json()).toEqual(missing.json());
        expect(foreign.json()).toEqual(NOT_FOUND_TASK);
        expect(own.json()).not.toEqual(NOT_FOUND_TASK); // the task itself resolves for its own workspace
    });

    it("a foreign comment id inside the caller's own task, and a foreign project, are 404 too", async () => {
        const comment = await call("PATCH", `/api/v1/tasks/${TASK}/comments/99999999-9999-4999-8999-999999999999`, { body_md: "x" });
        expect(comment.statusCode).toBe(404);
        expect(comment.json()).toEqual({ success: false, error: { code: "not_found", message: "Comment not found" } });
        const project = await call("PATCH", `/api/v1/task-projects/${PROJECT}`, { name: "x" }, { "x-workspace-id": WS_B });
        const missing = await call("PATCH", `/api/v1/task-projects/99999999-9999-4999-8999-999999999999`, { name: "x" });
        expect(project.statusCode).toBe(404);
        expect(project.json()).toEqual(missing.json());
        const inTask = await call("POST", "/api/v1/tasks", { title: "x", project_id: PROJECT }, { "x-workspace-id": WS_B });
        expect(inTask.statusCode).toBe(404);
        expect(inTask.json()).toEqual({ success: false, error: { code: "not_found", message: "Project not found" } });
        const listed = await call("GET", `/api/v1/tasks?project_id=${PROJECT}`, undefined, { "x-workspace-id": WS_B });
        expect(listed.statusCode).toBe(404);
    });

    it("every task lookup is scoped to the workspace of the request", async () => {
        await call("GET", `/api/v1/tasks/${TASK}`, undefined, { "x-workspace-id": WS_B });
        await call("PATCH", `/api/v1/tasks/${TASK}`, { version: 1, title: "x" }, { "x-workspace-id": WS_B });
        for (const [sql, params] of seen) {
            if (/\b(FROM|UPDATE) tasks\b/.test(sql)) expect(params[0], sql).toBe(WS_B);
        }
        expect(mocks.execute.mock.calls.some((c) => /UPDATE tasks/.test(String(c[0])))).toBe(false);
    });
});

describe("stale writes and permissions", () => {
    it("PATCH with an old version is 409 stale and carries the current task", async () => {
        const res = await call("PATCH", `/api/v1/tasks/${TASK}`, { version: 2, title: "mine" });
        expect(res.statusCode).toBe(409);
        const json = res.json();
        expect(json).toMatchObject({ success: false, error: { code: "stale" }, task: { id: TASK, version: 3, key: "T-4" } });
        expect(typeof json.error.message).toBe("string");
        expect(mocks.execute.mock.calls.some((c) => /UPDATE tasks/.test(String(c[0])))).toBe(false);
    });

    it("PATCH with the current version succeeds", async () => {
        const res = await call("PATCH", `/api/v1/tasks/${TASK}`, { version: 3, title: "mine" });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json().success).toBe(true);
    });

    it("a viewer can read but every write is 403", async () => {
        const v = { "x-role": "viewer" };
        expect((await call("GET", `/api/v1/tasks/${TASK}`, undefined, v)).statusCode).toBe(200);
        expect((await call("GET", "/api/v1/tasks", undefined, v)).statusCode).toBe(200);
        const writes: [string, string, unknown][] = [
            ["POST", "/api/v1/tasks", { title: "x" }],
            ["PATCH", `/api/v1/tasks/${TASK}`, { version: 3, title: "x" }],
            ["DELETE", `/api/v1/tasks/${TASK}`, undefined],
            ["POST", `/api/v1/tasks/${TASK}/comments`, { body_md: "x" }],
            ["POST", `/api/v1/tasks/${TASK}/links`, { type: "lead", id: "l" }],
            ["POST", "/api/v1/task-projects", { name: "x" }],
        ];
        for (const [m, u, b] of writes) {
            const res = await call(m, u, b, v);
            expect(res.statusCode, `${m} ${u}`).toBe(403);
            expect(res.json().error.code).toBe("forbidden");
        }
    });

    it("someone who is not the creator and not an admin cannot delete (403); the creator can", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM tasks t") ? row({ created_by_id: "someone-else" }) : null));
        expect((await call("DELETE", `/api/v1/tasks/${TASK}`)).statusCode).toBe(403);
        expect((await call("DELETE", `/api/v1/tasks/${TASK}`, undefined, { "x-role": "admin" })).statusCode).toBe(200);
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM tasks t") ? row({ created_by_id: "u1" }) : null));
        expect((await call("DELETE", `/api/v1/tasks/${TASK}`)).statusCode).toBe(200);
    });

    it("DELETE with a JSON content type and an empty body works", async () => {
        const res = await app.inject({ method: "DELETE", url: `/api/v1/tasks/${TASK}`, headers: { "x-workspace-id": WS_A, "content-type": "application/json" } });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json()).toEqual({ success: true });
    });

    it("malformed JSON is a 400, not a crash", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/tasks", headers: { "x-workspace-id": WS_A, "content-type": "application/json" }, payload: "{nope" });
        expect(res.statusCode).toBe(400);
    });
});

describe("response shapes", () => {
    it("project list answers { projects } with open_count, and archived ones are opt in", async () => {
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM task_projects p") ? [{ id: PROJECT, name: "P", key: "PRJ", color: null, archived_at: null, open_count: 2 }] : []));
        const res = await call("GET", "/api/v1/task-projects");
        expect(res.json()).toEqual({ success: true, projects: [{ id: PROJECT, name: "P", key: "PRJ", color: null, archived: false, open_count: 2 }] });
        expect(mocks.query.mock.calls[0][0]).toContain("archived_at IS NULL");
        await call("GET", "/api/v1/task-projects?include_archived=true");
        expect(mocks.query.mock.calls[1][0]).not.toContain("archived_at IS NULL");
    });

    it("list answers { tasks, next_cursor }", async () => {
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM tasks t") ? [row()] : []));
        const res = await call("GET", "/api/v1/tasks?status=todo,in_progress&assignee=me&limit=5");
        expect(res.statusCode, res.body).toBe(200);
        const json = res.json();
        expect(json.next_cursor).toBeNull();
        expect(Object.keys(json.tasks[0]).sort()).toEqual(
            ["assignee", "comment_count", "completed_at", "created_at", "created_by", "description_md", "due_at", "id", "key", "link_count", "number", "priority", "project", "sort_order", "status", "title", "updated_at", "version"].sort(),
        );
        const [sql, params] = mocks.query.mock.calls.find((c) => String(c[0]).includes("FROM tasks t"))!;
        expect(sql).toContain("t.status IN (?,?)");
        expect(params).toEqual([WS_A, "todo", "in_progress", "u1"]);
    });

    it("creating a project derives a key and answers { project }", async () => {
        let inserted: any[] = [];
        mocks.execute.mockImplementation(async (sql: string, params: any[]) => {
            if (sql.startsWith("INSERT INTO task_projects")) inserted = params;
            return { affectedRows: 1 };
        });
        mocks.queryOne.mockImplementation(async () => ({ id: "p", name: "Acme Corp Launch", key: "ACL", color: null, archived_at: null, open_count: 0 }));
        const res = await call("POST", "/api/v1/task-projects", { name: "Acme Corp Launch" });
        expect(res.statusCode, res.body).toBe(200);
        expect(inserted[3]).toBe("ACL");
        expect(res.json().project).toMatchObject({ key: "ACL", open_count: 0 });
    });

    it("a taken explicit key is 409, an auto key moves to the next free one", async () => {
        const dup = Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY", errno: 1062 });
        const keys: string[] = [];
        mocks.execute.mockImplementation(async (sql: string, params: any[]) => {
            if (sql.startsWith("INSERT INTO task_projects")) {
                keys.push(params[3]);
                if (params[3] === "ACL" || params[3] === "ACLA") throw dup;
            }
            return { affectedRows: 1 };
        });
        mocks.queryOne.mockImplementation(async () => ({ id: "p", name: "x", key: "ACLB", color: null, archived_at: null, open_count: 0 }));
        const explicit = await call("POST", "/api/v1/task-projects", { name: "Acme", key: "acl" });
        expect(explicit.statusCode).toBe(409);
        expect(explicit.json().error.code).toBe("key_taken");
        keys.length = 0;
        const auto = await call("POST", "/api/v1/task-projects", { name: "Acme Corp Launch" });
        expect(auto.statusCode).toBe(200);
        expect(keys).toEqual(["ACL", "ACLA", "ACLB"]);
    });
});
