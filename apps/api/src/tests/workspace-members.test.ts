/**
 * Workspace membership (migration 34): the guard reads workspace_members first and falls back to the legacy
 * rules when there is no row; the member list never carries emails. DB is mocked: these pin which query runs
 * when, and what is allowed or denied.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import { verifyWorkspaceAccess, userCanAccessWorkspace } from "../middleware/workspace-guard.js";
import { getWorkspaceRole, listWorkspaceMembers, revokeInviterRowsForOwner, revokeWorkspaceMemberRows } from "../lib/workspace-role.js";
import workspaceMembersRoutes from "../routes/workspace-members/index.js";

const isTable = (sql: string) => sql.includes("FROM workspace_members");
const isLegacy = (sql: string) => sql.includes("FROM workspaces w") && sql.includes("JSON_CONTAINS");

/** Route queryOne by SQL: table answer and legacy answer are set per test. */
function setAccess({ table, legacy, tableError }: { table?: any; legacy?: any; tableError?: any }) {
    mocks.queryOne.mockReset().mockImplementation(async (sql: string) => {
        if (isTable(sql)) {
            if (tableError) throw tableError;
            return table ?? null;
        }
        if (isLegacy(sql)) return legacy ?? null;
        return null;
    });
}

async function guardedApp(userId = "user-1") {
    const app = Fastify();
    app.decorateRequest("auth", null);
    app.decorateRequest("workspace", null);
    app.addHook("preHandler", async (req: any) => { req.auth = { userId }; });
    app.addHook("preHandler", verifyWorkspaceAccess);
    app.get("/x", async (req: any) => ({ workspace: req.workspace }));
    await app.ready();
    return app;
}
const open = (app: any) => app.inject({ method: "GET", url: "/x", headers: { "x-workspace-id": "ws-1" } });

beforeEach(() => {
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 0 });
});

describe("verifyWorkspaceAccess: dual read", () => {
    it("lets a table row in without asking the legacy rules, and exposes its role", async () => {
        setAccess({ table: { role: "viewer" } });
        const res = await open(await guardedApp());
        expect(res.statusCode).toBe(200);
        expect(res.json().workspace).toEqual({ id: "ws-1", role: "viewer" });
        expect(mocks.queryOne.mock.calls.some(([sql]) => isLegacy(sql))).toBe(false);
        const [sql, params] = mocks.queryOne.mock.calls.find(([s]) => isTable(s))!;
        expect(params).toEqual(["ws-1", "user-1"]);
        expect(sql).toContain("JOIN workspaces"); // a row for a deleted workspace grants nothing
    });

    it("falls back to the legacy rules when there is no row (owner)", async () => {
        setAccess({ legacy: { id: "ws-1", owner_user_id: "user-1" } });
        const res = await open(await guardedApp());
        expect(res.statusCode).toBe(200);
        expect(res.json().workspace.role).toBe("owner");
    });

    it("falls back to the legacy rules when there is no row (assigned or inviter)", async () => {
        setAccess({ legacy: { id: "ws-1", owner_user_id: "someone-else" } });
        const res = await open(await guardedApp());
        expect(res.statusCode).toBe(200);
        expect(res.json().workspace.role).toBe("member");
    });

    it("denies when neither source has the user", async () => {
        setAccess({});
        expect((await open(await guardedApp())).statusCode).toBe(403);
    });

    it("does not lock anyone out when workspace_members does not exist yet", async () => {
        setAccess({ tableError: Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE", errno: 1146 }), legacy: { id: "ws-1", owner_user_id: "user-1" } });
        expect((await open(await guardedApp())).statusCode).toBe(200);
    });

    it("does not lock anyone out when the table lookup fails for another reason, and never grants on it", async () => {
        setAccess({ tableError: new Error("connection lost"), legacy: { id: "ws-1", owner_user_id: "user-1" } });
        expect((await open(await guardedApp())).statusCode).toBe(200);
        setAccess({ tableError: new Error("connection lost") });
        expect((await open(await guardedApp())).statusCode).toBe(403);
    });

    it("an unknown role value in the table is treated as member, not as a grant of more", async () => {
        setAccess({ table: { role: "superuser" } });
        expect((await open(await guardedApp())).json().workspace.role).toBe("member");
    });

    it("userCanAccessWorkspace follows the same rule", async () => {
        setAccess({ table: { role: "member" } });
        await expect(userCanAccessWorkspace("u", "ws-1")).resolves.toBe(true);
        setAccess({});
        await expect(userCanAccessWorkspace("u", "ws-1")).resolves.toBe(false);
        await expect(userCanAccessWorkspace(undefined, "ws-1")).resolves.toBe(false);
    });
});

describe("legacy rules stay the authority for backfilled rows", () => {
    it("(1) a backfilled row does not grant when the legacy rules deny: 403, and the user is not listed", async () => {
        setAccess({ table: { role: "admin", source: "backfill" } }); // legacy answers null: access was revoked by a path we do not hook
        expect((await open(await guardedApp())).statusCode).toBe(403);
        await expect(getWorkspaceRole(null, "ws-1", "user-1")).resolves.toBeNull();

        mocks.query.mockImplementation(async (sql: string) => {
            if (isTable(sql)) return [{ user_id: "gone", role: "member", source: "backfill" }, { user_id: "kept", role: "admin", source: "backfill" }];
            return [{ user_id: "kept", role: "member" }]; // legacy still admits only "kept"
        });
        const members = await listWorkspaceMembers(null, "ws-1");
        expect(members).toEqual([{ user_id: "kept", role: "admin" }]);
    });

    it("(2) a row from an explicit code path (any other source) grants even when the legacy rules deny", async () => {
        setAccess({ table: { role: "viewer", source: "api" } });
        const res = await open(await guardedApp());
        expect(res.statusCode).toBe(200);
        expect(res.json().workspace.role).toBe("viewer");
        expect(mocks.queryOne.mock.calls.some(([sql]) => isLegacy(sql))).toBe(false);
        await expect(getWorkspaceRole(null, "ws-1", "user-1")).resolves.toBe("viewer");

        mocks.query.mockImplementation(async (sql: string) => (isTable(sql) ? [{ user_id: "invited", role: "viewer", source: "api" }] : []));
        await expect(listWorkspaceMembers(null, "ws-1")).resolves.toEqual([{ user_id: "invited", role: "viewer" }]);
    });

    it("(3) a backfilled row plus legacy access gives the role from the table", async () => {
        setAccess({ table: { role: "admin", source: "backfill" }, legacy: { id: "ws-1", owner_user_id: "someone-else" } });
        const res = await open(await guardedApp());
        expect(res.statusCode).toBe(200);
        expect(res.json().workspace.role).toBe("admin"); // not the legacy default of "member"
        await expect(getWorkspaceRole(null, "ws-1", "user-1")).resolves.toBe("admin");
    });

    it("still falls back to the legacy rules on a missing table or a failed lookup, and never grants on an error alone", async () => {
        setAccess({ tableError: Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE" }), legacy: { id: "ws-1", owner_user_id: "user-1" } });
        expect((await open(await guardedApp())).json().workspace.role).toBe("owner");
        setAccess({ tableError: new Error("boom") });
        expect((await open(await guardedApp())).statusCode).toBe(403);
    });
});

describe("getWorkspaceRole", () => {
    it("returns the table role, the legacy role, or null", async () => {
        setAccess({ table: { role: "admin" } });
        await expect(getWorkspaceRole(null, "ws-1", "u")).resolves.toBe("admin");
        setAccess({ legacy: { id: "ws-1", owner_user_id: "u" } });
        await expect(getWorkspaceRole(null, "ws-1", "u")).resolves.toBe("owner");
        setAccess({});
        await expect(getWorkspaceRole(null, "ws-1", "u")).resolves.toBeNull();
    });
});

describe("listWorkspaceMembers", () => {
    it("merges table rows with legacy-only users; the table wins and the best legacy role wins", async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (isTable(sql)) return [{ user_id: "a", role: "viewer" }];
            return [
                { user_id: "a", role: "owner" }, // table already has a: viewer stays
                { user_id: "b", role: "member" },
                { user_id: "b", role: "admin" },
                { user_id: null, role: "member" },
            ];
        });
        const members = await listWorkspaceMembers(null, "ws-1");
        expect(Object.fromEntries(members.map((m) => [m.user_id, m.role]))).toEqual({ a: "viewer", b: "admin" });
    });

    it("works when workspace_members is missing", async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (isTable(sql)) throw Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE" });
            return [{ user_id: "o", role: "owner" }];
        });
        await expect(listWorkspaceMembers(null, "ws-1")).resolves.toEqual([{ user_id: "o", role: "owner" }]);
    });
});

describe("POST /api/v1/workspace/members/list", () => {
    const build = async (userId = "user-1") => {
        const app = Fastify();
        app.decorate("authenticate", async (req: any) => { req.auth = { userId }; });
        app.decorate("db", {});
        await app.register(workspaceMembersRoutes);
        return app;
    };

    it("returns user_id, name, avatar_url and role only, with no email anywhere", async () => {
        setAccess({ table: { role: "member" } });
        mocks.query.mockImplementation(async (sql: string) => {
            if (isTable(sql)) return [{ user_id: "u2", role: "member" }, { user_id: "u1", role: "owner" }];
            if (sql.includes("FROM user u")) {
                expect(sql.toLowerCase()).not.toContain("email");
                return [
                    { id: "u1", name: "olivia@example.com-ignored", image: "g.png", full_name: "Olivia Owner", avatar_url: null },
                    { id: "u2", name: "Mo", image: null, full_name: null, avatar_url: "a.png" },
                ];
            }
            return []; // legacy list
        });
        const app = await build();
        const res = await app.inject({ method: "POST", url: "/api/v1/workspace/members/list", payload: { workspace_id: "ws-1" } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            success: true,
            members: [
                { user_id: "u1", name: "Olivia Owner", avatar_url: "g.png", role: "owner" },
                { user_id: "u2", name: "Mo", avatar_url: "a.png", role: "member" },
            ],
        });
        expect(JSON.stringify(res.json())).not.toContain("@");
    });

    it("falls back to a neutral name, never an email, when the user has no name", async () => {
        setAccess({ table: { role: "member" } });
        mocks.query.mockImplementation(async (sql: string) => (isTable(sql) ? [{ user_id: "u9", role: "viewer" }] : []));
        const app = await build();
        const res = await app.inject({ method: "POST", url: "/api/v1/workspace/members/list", payload: { workspace_id: "ws-1" } });
        expect(res.json().members).toEqual([{ user_id: "u9", name: "Member", avatar_url: null, role: "viewer" }]);
    });

    it("verifies the workspace like other routes: 403 for a stranger, 403 for a mismatched header", async () => {
        setAccess({});
        const app = await build();
        const denied = await app.inject({ method: "POST", url: "/api/v1/workspace/members/list", payload: { workspace_id: "ws-1" } });
        expect(denied.statusCode).toBe(403);
        setAccess({ table: { role: "member" } });
        const mismatch = await app.inject({ method: "POST", url: "/api/v1/workspace/members/list", payload: { workspace_id: "ws-2" }, headers: { "x-workspace-id": "ws-1" } });
        expect(mismatch.statusCode).toBe(403);
        expect(mismatch.json().error.code).toBe("workspace_mismatch");
    });

    it("needs a workspace_id in the body", async () => {
        setAccess({ table: { role: "member" } });
        const app = await build();
        const res = await app.inject({ method: "POST", url: "/api/v1/workspace/members/list", payload: {}, headers: { "x-workspace-id": "ws-1" } });
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
    });
});

describe("revocation keeps the table in step with the legacy paths", () => {
    it("revokeWorkspaceMemberRows deletes only member and viewer rows of that user in those workspaces", async () => {
        await revokeWorkspaceMemberRows("u1", ["w1", "w2"]);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("role IN ('member','viewer')");
        expect(sql).toContain("workspace_id IN (?,?)");
        expect(params).toEqual(["u1", "w1", "w2"]);
        mocks.execute.mockClear();
        await revokeWorkspaceMemberRows("u1", []);
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("revokeInviterRowsForOwner removes only backfilled admin rows on the owner's workspaces", async () => {
        await revokeInviterRowsForOwner("owner-1");
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("wm.role = 'admin'");
        expect(sql).toContain("wm.source = 'backfill'");
        expect(params).toEqual(["owner-1"]);
    });

    it("never throws when the table is missing or the delete fails", async () => {
        mocks.execute.mockRejectedValue(Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE" }));
        await expect(revokeWorkspaceMemberRows("u1", ["w1"])).resolves.toBeUndefined();
        mocks.execute.mockRejectedValue(new Error("boom"));
        await expect(revokeInviterRowsForOwner("o")).resolves.toBeUndefined();
    });
});
