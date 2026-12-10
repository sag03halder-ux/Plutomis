/**
 * An inviter couldn't see the workspace their invitee created.
 *
 * Ayush was invited by Deepak (member.invitedBy), but his workspace belongs only to Ayush, so
 * Deepak's workspace list and every workspace guard check excluded it, and the LinkedIn account
 * Ayush connected there was invisible to Deepak. The guard and the workspace routes now also
 * allow workspaces owned by someone the caller personally invited.
 *
 * DB is mocked: these check the rule is in each query and that placeholders match bound values.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));
vi.mock("../lib/posthog-capture.js", () => ({ captureWorkspaceCreated: vi.fn() }));

import { userCanAccessWorkspace, verifyWorkspaceAccess } from "../middleware/workspace-guard.js";
import workspacesRoutes from "../routes/workspaces/index.js";

const placeholders = (sql: string) => (sql.match(/\?/g) ?? []).length;

function expectInviteeRule(sql: string, params: unknown[], userId: string) {
    expect(sql).toContain("m.invitedBy");
    expect(placeholders(sql)).toBe(params.length);
    expect(params[params.length - 1]).toBe(userId);
}

describe("workspace access for an inviter", () => {
    beforeEach(() => {
        // no workspace_members row, so the guard falls back to the legacy rules under test
        // a pure workspace_members lookup finds nothing; the combined access queries (which also carry the invitee rule) find the workspace
        mocks.queryOne.mockReset().mockImplementation(async (sql: string) => (sql.includes("workspace_members") && !sql.includes("m.invitedBy") ? null : { id: "ws-1" }));
        mocks.query.mockReset().mockResolvedValue([]);
    });

    it("userCanAccessWorkspace allows workspaces owned by the caller's invitees", async () => {
        await expect(userCanAccessWorkspace("deepak", "ws-1")).resolves.toBe(true);
        const [sql, params] = mocks.queryOne.mock.calls.find(([q]: [string]) => q.includes("m.invitedBy"))!;
        expectInviteeRule(sql, params, "deepak");
    });

    it("verifyWorkspaceAccess uses the same rule", async () => {
        const app = Fastify();
        app.decorateRequest("auth", null);
        app.addHook("preHandler", async (req: any) => {
            req.auth = { userId: "deepak" };
        });
        app.addHook("preHandler", verifyWorkspaceAccess);
        app.get("/", async () => ({ success: true }));
        const res = await app.inject({ method: "GET", url: "/", headers: { "x-workspace-id": "ws-1" } });
        expect(res.statusCode).toBe(200);
        const [sql, params] = mocks.queryOne.mock.calls.find(([q]: [string]) => q.includes("m.invitedBy"))!;
        expectInviteeRule(sql, params, "deepak");
    });

    it("still denies when no row matches", async () => {
        mocks.queryOne.mockResolvedValue(null);
        await expect(userCanAccessWorkspace("stranger", "ws-1")).resolves.toBe(false);
    });

    describe("workspace routes", () => {
        const build = async () => {
            const app = Fastify();
            app.decorate("authenticate", async (req: any) => {
                req.auth = { userId: "deepak" };
            });
            await app.register(workspacesRoutes);
            return app;
        };

        it("GET /api/v1/workspaces lists invitees' workspaces", async () => {
            const app = await build();
            const res = await app.inject({ method: "GET", url: "/api/v1/workspaces" });
            expect(res.statusCode).toBe(200);
            const [sql, params] = mocks.query.mock.calls[0];
            expectInviteeRule(sql, params, "deepak");
        });

        it("GET /api/v1/workspaces/:id opens an invitee's workspace", async () => {
            const app = await build();
            const res = await app.inject({ method: "GET", url: "/api/v1/workspaces/ws-1" });
            expect(res.statusCode).toBe(200);
            const [sql, params] = mocks.queryOne.mock.calls[0];
            expectInviteeRule(sql, params, "deepak");
            expect(params[0]).toBe("ws-1");
        });
    });
});
