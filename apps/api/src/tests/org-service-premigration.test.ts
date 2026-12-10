/**
 * Deploy-order safety: the organization code must keep working on a database that does not have migration 97 yet
 * (no organizations.kind / billing_owner_user_id, no invitation.assign_seat) and without workspace_members.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn() }));
vi.mock("../lib/email.js", () => ({ sendEmail: vi.fn().mockResolvedValue({ success: true }) }));

import { createInvitation, getOrgContext, listPeople, OrgError } from "../services/org.service.js";
import { findInvitationByToken } from "../services/invitation.service.js";
import { resolveWorkspaceAccess } from "../lib/workspace-role.js";

const badField = () => Object.assign(new Error("Unknown column"), { errno: 1054, code: "ER_BAD_FIELD_ERROR" });
const noTable = () => Object.assign(new Error("no table"), { errno: 1146, code: "ER_NO_SUCH_TABLE" });

beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
});

describe("before migration 97", () => {
    it("getOrgContext falls back to the columns it has and treats the shared slug as the shared org", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("organizationId FROM member")) return { organizationId: "org-1" };
            if (sql.includes("o.kind")) throw badField();
            if (sql.includes("FROM organizations o JOIN member m")) return { id: "org-1", name: "Plutomis", slug: "shared", plan: "free", owner_user_id: null, role: "admin" };
            if (sql.includes("role = 'owner'")) return null;
            return null;
        });
        const ctx = await getOrgContext("u1");
        expect(ctx).toMatchObject({ orgId: "org-1", kind: "shared", role: "admin", billingOwnerUserId: null });
        expect(ctx!.permissions.can_manage_billing).toBe(true);
    });

    it("listPeople reads invitations without the assign_seat column", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("assign_seat")) throw badField();
            if (sql.includes("FROM member m LEFT JOIN user u")) return [];
            if (sql.includes("FROM invitation")) return [{ id: "i1", email: "a@b.test", role: "member", expiresAt: new Date(Date.now() + 1e6), inviterId: "x", resent_at: null, assigned_workspace_ids: "[]" }];
            return [];
        });
        const ctx = { orgId: "o", name: "n", slug: "x", kind: "personal", plan: "free", role: "owner", permissions: { can_manage_members: true } as any, ownerUserId: "x", billingOwnerUserId: "x" } as any;
        const out = await listPeople(ctx, "x");
        expect(out.invitations[0]).toMatchObject({ id: "i1", assign_seat: false, status: "pending" });
    });

    it("an invitation that asks for a seat says migration_missing instead of a 500", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.query.mockResolvedValue([]);
        mocks.execute.mockImplementation(async (sql: string) => {
            if (sql.includes("assign_seat")) throw badField();
            return { affectedRows: 1 };
        });
        const ctx = { orgId: "o", name: "n", slug: "x", kind: "personal", plan: "free", role: "owner", permissions: { can_manage_members: true, can_assign_seats: true } as any, ownerUserId: "x", billingOwnerUserId: "x" } as any;
        await expect(createInvitation(ctx, "x", { email: "a@b.test", role: "admin", workspace_ids: [], assign_seat: true })).rejects.toMatchObject({ status: 503, code: "migration_missing" });
        expect(OrgError).toBeDefined();
    });

    it("findInvitationByToken falls back when assign_seat is missing", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("assign_seat")) throw badField();
            return { id: "i1", organizationId: "o", email: "a@b.test", role: "member", status: "pending", expiresAt: new Date(), inviterId: "x", assigned_workspace_ids: "[]" };
        });
        expect((await findInvitationByToken("tok"))?.id).toBe("i1");
    });

    it("workspace access still resolves without organizations.kind (the org admin rule just does not apply)", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM workspace_members wm")) throw noTable();
            if (sql.includes("JSON_CONTAINS")) return null; // legacy rules: no access
            if (sql.includes("oo.kind")) throw badField();
            return null;
        });
        expect(await resolveWorkspaceAccess("u", "w")).toBeNull();
    });
});
