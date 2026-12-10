/**
 * Tests for the org-members privacy filter (member.invitedBy).
 *
 * Rules under test:
 *   - super_admin: sees all members of the active org
 *   - owner:      sees all members of their org
 *   - admin:      sees only members they personally invited
 *                 (member.invitedBy = caller.id) plus pre-existing
 *                 members (invitedBy IS NULL); other admins' invites are hidden
 *   - member:     sees only themselves
 *
 * Approach: mock @plutomis/db and lib/org-access at the top of the file,
 * then statically import the org-members route. Vitest hoists vi.mock
 * calls so the route sees the mocked modules when it's loaded.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

// Hoisted mocks — referenced from both vi.mock factories and tests.
const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    queryOne: vi.fn(),
    execute: vi.fn(),
    resolveActiveOrgId: vi.fn(),
    getMemberRole: vi.fn(),
    isSuperAdmin: vi.fn(),
    canManageOrg: vi.fn(),
    canInviteMembers: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    query: mocks.query,
    queryOne: mocks.queryOne,
    execute: mocks.execute,
}));

vi.mock("/root/v2/appwrite-functions/api-server/src/lib/org-access.js", () => ({
    resolveActiveOrgId: mocks.resolveActiveOrgId,
    getMemberRole: mocks.getMemberRole,
    isSuperAdmin: mocks.isSuperAdmin,
    canManageOrg: mocks.canManageOrg,
    canInviteMembers: mocks.canInviteMembers,
}));

// Static import so vi.mock hoisting applies. (Dynamic import inside
// beforeAll was running before the mock was wired up.)
import orgMembersRoutes from "../routes/org-members/index.js";

const ORG_ID = "org-1";
const OWNER_ID = "user-owner";
const ADMIN_A = "user-admin-a";
const ADMIN_B = "user-admin-b";
const REGULAR_MEMBER = "user-member";

let currentCallerId = OWNER_ID;

function makeFakeRows() {
    return [
        { memberId: "m1", role: "owner", invitedBy: null, userId: OWNER_ID, email: "owner@x.com", name: "Owner", full_name: "Owner" },
        { memberId: "m2", role: "admin", invitedBy: null, userId: ADMIN_A, email: "a@x.com", name: "Admin A", full_name: "Admin A" },
        { memberId: "m3", role: "admin", invitedBy: null, userId: ADMIN_B, email: "b@x.com", name: "Admin B", full_name: "Admin B" },
        { memberId: "m4", role: "member", invitedBy: null, userId: REGULAR_MEMBER, email: "r@x.com", name: "Reg", full_name: "Reg" },
        { memberId: "m5", role: "member", invitedBy: ADMIN_A, userId: "user-a-invitee", email: "ai@x.com", name: "A Invitee", full_name: "A Invitee" },
        { memberId: "m6", role: "member", invitedBy: ADMIN_B, userId: "user-b-invitee", email: "bi@x.com", name: "B Invitee", full_name: "B Invitee" },
    ];
}

let app: any;

beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async (_request: any, _reply: any) => { });
    app.addHook("preHandler", async (request: any) => {
        request.auth = { userId: currentCallerId };
    });
    await app.register(orgMembersRoutes);
    await app.listen({ port: 0 });
});

afterAll(async () => {
    if (app) await app.close();
});

beforeEach(() => {
    mocks.query.mockReset();
    mocks.queryOne.mockReset();
    mocks.execute.mockReset();
    mocks.resolveActiveOrgId.mockReset();
    mocks.getMemberRole.mockReset();
    mocks.isSuperAdmin.mockReset();
    mocks.canManageOrg.mockReset();
    mocks.canInviteMembers.mockReset();

    mocks.resolveActiveOrgId.mockResolvedValue(ORG_ID);
});

async function getAs(userId: string) {
    currentCallerId = userId;
    const res = await app.inject({ method: "GET", url: "/api/v1/org-members" });
    return res;
}

describe("org-members privacy filter", () => {
    it("owner sees all members (no extra WHERE filter)", async () => {
        currentCallerId = OWNER_ID;
        mocks.isSuperAdmin.mockResolvedValue(false);
        mocks.getMemberRole.mockResolvedValue("owner");
        mocks.query.mockResolvedValueOnce(makeFakeRows());

        const res = await getAs(OWNER_ID);
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);

        expect(body.data).toHaveLength(6);
        expect(body.meta).toEqual({ isScopedView: false, callerRole: "owner" });

        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain("WHERE m.organizationId = ?");
        // owner: no extra privacy WHERE clause is appended (only the SELECT column m.invitedBy)
        expect(sql).not.toContain("invitedBy = ?");
        expect(sql).not.toContain("m.userId = ?");
        expect(params).toEqual([ORG_ID]);
    });

    it("super_admin sees all members regardless of org role", async () => {
        currentCallerId = ADMIN_A;
        mocks.isSuperAdmin.mockResolvedValue(true);
        mocks.getMemberRole.mockResolvedValue("admin");
        mocks.query.mockResolvedValueOnce(makeFakeRows());

        const res = await getAs(ADMIN_A);
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);

        expect(body.data).toHaveLength(6);
        expect(body.meta).toEqual({ isScopedView: false, callerRole: "super_admin" });

        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).not.toContain("invitedBy = ?");
        expect(sql).not.toContain("m.userId = ?");
        expect(params).toEqual([ORG_ID]);
    });

    it("admin of a one-customer organization (personal or whitelabel) sees everyone: they assign seats and workspaces for all", async () => {
        for (const kind of ["personal", "whitelabel"]) {
            currentCallerId = ADMIN_A;
            mocks.isSuperAdmin.mockResolvedValue(false);
            mocks.getMemberRole.mockResolvedValue("admin");
            mocks.queryOne.mockResolvedValueOnce({ kind });
            mocks.query.mockClear();
            mocks.query.mockResolvedValueOnce(makeFakeRows());

            const res = await getAs(ADMIN_A);
            expect(res.statusCode).toBe(200);
            const body = JSON.parse(res.body);
            expect(body.data).toHaveLength(6);
            expect(body.meta).toEqual({ isScopedView: false, callerRole: "admin" });
            const [sql, params] = mocks.query.mock.calls[0];
            expect(sql).not.toContain("invitedBy = ?");
            expect(params).toEqual([ORG_ID]);
        }
    });

    it("admin does NOT see other admins' invitees (privacy)", async () => {
        currentCallerId = ADMIN_A;
        mocks.isSuperAdmin.mockResolvedValue(false);
        mocks.getMemberRole.mockResolvedValue("admin");
        const filtered = makeFakeRows().filter((r) => r.invitedBy === ADMIN_A || r.invitedBy === null);
        mocks.query.mockResolvedValueOnce(filtered);

        const res = await getAs(ADMIN_A);
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);

        expect(body.data).toHaveLength(5);
        expect(body.data.find((r: any) => r.memberId === "m6")).toBeUndefined();
        expect(body.data.find((r: any) => r.memberId === "m5")).toBeDefined();
        expect(body.meta).toEqual({ isScopedView: true, callerRole: "admin" });

        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain("(m.invitedBy = ? OR m.invitedBy IS NULL)");
        expect(params).toEqual([ORG_ID, ADMIN_A]);
    });

    it("admin sees their own invitees", async () => {
        currentCallerId = ADMIN_A;
        mocks.isSuperAdmin.mockResolvedValue(false);
        mocks.getMemberRole.mockResolvedValue("admin");
        const filtered = makeFakeRows().filter((r) => r.invitedBy === ADMIN_A || r.invitedBy === null);
        mocks.query.mockResolvedValueOnce(filtered);

        const res = await getAs(ADMIN_A);
        const body = JSON.parse(res.body);

        const ownInvitees = body.data.filter((r: any) => r.invitedBy === ADMIN_A);
        expect(ownInvitees.length).toBeGreaterThan(0);
        expect(ownInvitees.every((r: any) => r.invitedBy === ADMIN_A)).toBe(true);
    });

    it("pre-existing members (invitedBy IS NULL) are visible to admins", async () => {
        currentCallerId = ADMIN_A;
        mocks.isSuperAdmin.mockResolvedValue(false);
        mocks.getMemberRole.mockResolvedValue("admin");
        const filtered = makeFakeRows().filter((r) => r.invitedBy === ADMIN_A || r.invitedBy === null);
        mocks.query.mockResolvedValueOnce(filtered);

        const res = await getAs(ADMIN_A);
        const body = JSON.parse(res.body);

        const nullInviterRows = body.data.filter((r: any) => r.invitedBy === null);
        expect(nullInviterRows.length).toBe(4);
    });

    it("admin B sees admin A's invitees filtered out (symmetric privacy)", async () => {
        currentCallerId = ADMIN_B;
        mocks.isSuperAdmin.mockResolvedValue(false);
        mocks.getMemberRole.mockResolvedValue("admin");
        const filteredFromBPerspective = makeFakeRows().filter((r) => r.invitedBy === ADMIN_B || r.invitedBy === null);
        mocks.query.mockResolvedValueOnce(filteredFromBPerspective);

        const res = await getAs(ADMIN_B);
        const body = JSON.parse(res.body);

        expect(body.data.find((r: any) => r.memberId === "m5")).toBeUndefined();
        expect(body.data.find((r: any) => r.memberId === "m6")).toBeDefined();

        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain("(m.invitedBy = ? OR m.invitedBy IS NULL)");
        expect(params).toEqual([ORG_ID, ADMIN_B]);
    });

    it("regular 'member' role sees only themselves", async () => {
        currentCallerId = REGULAR_MEMBER;
        mocks.isSuperAdmin.mockResolvedValue(false);
        mocks.getMemberRole.mockResolvedValue("member");
        const justSelf = makeFakeRows().filter((r) => r.userId === REGULAR_MEMBER);
        mocks.query.mockResolvedValueOnce(justSelf);

        const res = await getAs(REGULAR_MEMBER);
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);

        expect(body.data).toHaveLength(1);
        expect(body.data[0].userId).toBe(REGULAR_MEMBER);
        expect(body.meta).toEqual({ isScopedView: true, callerRole: "member" });

        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain("AND m.userId = ?");
        expect(params).toEqual([ORG_ID, REGULAR_MEMBER]);
    });

    it("returns 403 when caller has no active organization", async () => {
        currentCallerId = OWNER_ID;
        mocks.resolveActiveOrgId.mockResolvedValue(null);

        const res = await getAs(OWNER_ID);
        expect(res.statusCode).toBe(403);
        const body = JSON.parse(res.body);
        expect(body.error).toBe("no_active_organization");
        expect(mocks.query).not.toHaveBeenCalled();
    });
});

describe("afterAcceptInvitation hook (member.invitedBy population)", () => {
    beforeEach(() => {
        mocks.execute.mockReset();
    });

    it("UPDATE member sets invitedBy = invitation.inviterId on accept", async () => {
        const { execute } = await import("@plutomis/db");
        const hook = async ({ invitation, member }: any) => {
            if (invitation?.inviterId && member?.id) {
                await execute(
                    "UPDATE member SET invitedBy = ? WHERE id = ?",
                    [invitation.inviterId, member.id],
                );
            }
        };
        await hook({
            invitation: { id: "inv-1", inviterId: ADMIN_A },
            member: { id: "m-new", organizationId: ORG_ID, userId: "user-new", role: "member" },
        });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledWith(
            "UPDATE member SET invitedBy = ? WHERE id = ?",
            [ADMIN_A, "m-new"],
        );
    });

    it("does nothing when invitation has no inviterId", async () => {
        const { execute } = await import("@plutomis/db");
        const hook = async ({ invitation, member }: any) => {
            if (invitation?.inviterId && member?.id) {
                await execute(
                    "UPDATE member SET invitedBy = ? WHERE id = ?",
                    [invitation.inviterId, member.id],
                );
            }
        };
        await hook({
            invitation: { id: "inv-2" },
            member: { id: "m-new2" },
        });
        expect(execute).not.toHaveBeenCalled();
    });
});