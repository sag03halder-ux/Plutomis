/**
 * GET /api/v1/users: owners list the org, a plain member only sees themselves (no other people's emails). An admin lists the org in a
 * personal or white-label org, but in the legacy shared org (every direct sign-up is an admin there) only themselves and the people
 * they invited.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), canManageOrg: vi.fn(), getMemberRole: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/org-access.js", () => ({ resolveActiveOrgId: vi.fn(async () => "org-1"), canManageOrg: mocks.canManageOrg, getMemberRole: mocks.getMemberRole }));
import { memberListScope } from "../routes/users/index.js";

/** organizations row for the kind lookup; any other queryOne (the member detail) answers `detail` */
function orgIs(kind: string | null, slug: string | null = "acme", detail: any = null) {
    mocks.queryOne.mockImplementation(async (sql: string) => (/FROM organizations/.test(sql) ? ({ slug, kind }) : detail));
}
const memberCall = () => mocks.queryOne.mock.calls.find((c: any[]) => /FROM member m/.test(c[0]));

describe("/api/v1/users privacy", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-me" }; });
        await app.register((await import("../routes/users/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.query.mockResolvedValue([]);
        mocks.queryOne.mockResolvedValue(null);
    });

    it("a plain member's list is limited to their own row", async () => {
        mocks.canManageOrg.mockResolvedValue(false);
        const res = await app.inject({ method: "GET", url: "/api/v1/users" });
        expect(res.statusCode).toBe(200);
        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain("AND m.userId = ?");
        expect(params).toEqual(["org-1", "u-me"]);
    });

    it("a plain member cannot fetch another member by id (404)", async () => {
        mocks.canManageOrg.mockResolvedValue(false);
        const res = await app.inject({ method: "GET", url: "/api/v1/users/member-row-2" });
        expect(res.statusCode).toBe(404);
        const [sql, params] = mocks.queryOne.mock.calls[0];
        expect(sql).toContain("AND m.userId = ?");
        expect(params).toEqual(["member-row-2", "org-1", "u-me"]);
    });

    it("an owner still lists the whole org, the shared org included", async () => {
        mocks.canManageOrg.mockResolvedValue(true);
        mocks.getMemberRole.mockResolvedValue("owner");
        orgIs("shared", "shared");
        await app.inject({ method: "GET", url: "/api/v1/users" });
        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).not.toContain("m.userId = ?");
        expect(params).toEqual(["org-1"]);
    });

    it("an admin of a personal or white-label org lists the whole org", async () => {
        mocks.canManageOrg.mockResolvedValue(true);
        mocks.getMemberRole.mockResolvedValue("admin");
        for (const kind of ["personal", "whitelabel"]) {
            mocks.query.mockClear();
            orgIs(kind);
            await app.inject({ method: "GET", url: "/api/v1/users" });
            const [sql, params] = mocks.query.mock.calls[0];
            expect(sql, kind).not.toContain("m.userId = ?");
            expect(params, kind).toEqual(["org-1"]);
        }
    });

    it("an admin of the shared org sees only themselves and the people they invited, in the list and by id", async () => {
        mocks.canManageOrg.mockResolvedValue(true);
        mocks.getMemberRole.mockResolvedValue("admin");
        orgIs("shared", "shared");
        const res = await app.inject({ method: "GET", url: "/api/v1/users" });
        expect(res.statusCode).toBe(200);
        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain("AND (m.invitedBy = ? OR m.userId = ?)");
        expect(params).toEqual(["org-1", "u-me", "u-me"]);

        const one = await app.inject({ method: "GET", url: "/api/v1/users/someone-elses-row" });
        expect(one.statusCode).toBe(404);
        expect(memberCall()?.[0]).toContain("AND (m.invitedBy = ? OR m.userId = ?)");
        expect(memberCall()?.[1]).toEqual(["someone-elses-row", "org-1", "u-me", "u-me"]);
    });

    it("an org whose kind cannot be read (old database, missing row) gets the shared org's privacy rule", async () => {
        mocks.canManageOrg.mockResolvedValue(true);
        mocks.getMemberRole.mockResolvedValue("admin");
        mocks.queryOne.mockResolvedValue(null);
        await app.inject({ method: "GET", url: "/api/v1/users" });
        expect(mocks.query.mock.calls[0][0]).toContain("AND (m.invitedBy = ? OR m.userId = ?)");
        // before migration 97 (no kind column) a slug of "shared" marks the shared org
        mocks.query.mockClear();
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (/SELECT slug, kind FROM organizations/.test(sql)) throw Object.assign(new Error("Unknown column"), { code: "ER_BAD_FIELD_ERROR" });
            if (/SELECT slug FROM organizations/.test(sql)) return { slug: "shared" };
            return null;
        });
        await app.inject({ method: "GET", url: "/api/v1/users" });
        expect(mocks.query.mock.calls[0][0]).toContain("AND (m.invitedBy = ? OR m.userId = ?)");
    });

    it("memberListScope: the rule in one table", () => {
        expect(memberListScope({ canManage: false, role: "admin", kind: "personal" })).toBe("self");
        expect(memberListScope({ canManage: true, role: "owner", kind: "shared" })).toBe("all");
        expect(memberListScope({ canManage: true, role: "admin", kind: "shared" })).toBe("invited");
        expect(memberListScope({ canManage: true, role: "admin", kind: "whitelabel" })).toBe("all");
        // a platform operator (canManageOrg true without an owner/admin row)
        expect(memberListScope({ canManage: true, role: null, kind: "shared" })).toBe("all");
    });
});
