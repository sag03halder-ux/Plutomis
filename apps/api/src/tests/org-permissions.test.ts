/**
 * The organization role matrix (lib/org-permissions.ts), who may invite whom, who may change whom, and the isBillingEligible wrapper.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));

import { canInviteRole, memberActionProblem, orgKindOf, orgPermissions } from "../lib/org-permissions.js";
import { isBillingEligible } from "../lib/org-access.js";

describe("orgPermissions", () => {
    it("owner may do everything in a personal org", () => {
        expect(orgPermissions("owner", "personal")).toEqual({
            can_manage_members: true,
            can_manage_workspaces: true,
            can_create_workspace: true,
            can_manage_billing: true,
            can_manage_branding: true,
            can_transfer_ownership: true,
            can_assign_seats: true,
        });
    });

    it("admin manages people, workspaces, branding and seats, but not billing or ownership", () => {
        expect(orgPermissions("admin", "personal")).toEqual({
            can_manage_members: true,
            can_manage_workspaces: true,
            can_create_workspace: true,
            can_manage_billing: false,
            can_manage_branding: true,
            can_transfer_ownership: false,
            can_assign_seats: true,
        });
    });

    it("member and unknown roles may do nothing", () => {
        const none = Object.values(orgPermissions("member", "personal"));
        expect(none.every((v) => v === false)).toBe(true);
        expect(Object.values(orgPermissions(null)).every((v) => v === false)).toBe(true);
        expect(Object.values(orgPermissions("viewer")).every((v) => v === false)).toBe(true);
    });

    it("white label orgs follow the same matrix as personal ones", () => {
        expect(orgPermissions("admin", "whitelabel").can_manage_billing).toBe(false);
        expect(orgPermissions("owner", "whitelabel").can_manage_billing).toBe(true);
    });

    it("keeps the legacy rule only in the shared org: its admins still bill, nobody can transfer ownership there", () => {
        expect(orgPermissions("admin", "shared").can_manage_billing).toBe(true);
        expect(orgPermissions("member", "shared").can_manage_billing).toBe(false);
        expect(orgPermissions("owner", "shared").can_transfer_ownership).toBe(false);
        // the legacy billing rule grants nothing else
        expect(orgPermissions("admin", "shared").can_transfer_ownership).toBe(false);
    });
});

describe("orgKindOf", () => {
    it("trusts the kind column and falls back to the slug before migration 97", () => {
        expect(orgKindOf("acme", "whitelabel")).toBe("whitelabel");
        expect(orgKindOf("shared", "personal")).toBe("personal");
        expect(orgKindOf("shared", undefined)).toBe("shared");
        expect(orgKindOf(null, undefined)).toBe("shared");
        expect(orgKindOf("org-123", undefined)).toBe("personal");
    });
});

describe("canInviteRole", () => {
    it("owner invites admins and members, admin only members, member nobody", () => {
        expect(canInviteRole("owner", "admin")).toBe(true);
        expect(canInviteRole("owner", "member")).toBe(true);
        expect(canInviteRole("admin", "member")).toBe(true);
        expect(canInviteRole("admin", "admin")).toBe(false);
        expect(canInviteRole("member", "member")).toBe(false);
        expect(canInviteRole("owner", "owner")).toBe(false);
        expect(canInviteRole(null, "member")).toBe(false);
    });
});

describe("memberActionProblem", () => {
    const base = { callerId: "c", targetId: "t" } as const;

    it("the owner is never changed or removed by someone else", () => {
        for (const action of ["change_role", "set_workspaces", "remove"] as const) {
            expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "owner", targetId: "other", action, newRole: "member" })?.code).toBe("owner_protected");
            expect(memberActionProblem({ ...base, callerRole: "admin", targetRole: "owner", action, newRole: "member" })?.code).toBe("owner_protected");
        }
    });

    it("the owner cannot leave", () => {
        expect(memberActionProblem({ callerId: "o", targetId: "o", callerRole: "owner", targetRole: "owner", action: "remove" })?.code).toBe("owner_cannot_leave");
    });

    it("an admin or member may leave", () => {
        expect(memberActionProblem({ callerId: "a", targetId: "a", callerRole: "admin", targetRole: "admin", action: "remove" })).toBeNull();
        expect(memberActionProblem({ callerId: "m", targetId: "m", callerRole: "member", targetRole: "member", action: "remove" })).toBeNull();
    });

    it("a member cannot manage anyone else", () => {
        expect(memberActionProblem({ ...base, callerRole: "member", targetRole: "member", action: "remove" })?.code).toBe("forbidden");
        expect(memberActionProblem({ ...base, callerRole: "member", targetRole: "member", action: "set_workspaces" })?.code).toBe("forbidden");
    });

    it("only the owner changes roles; the owner role itself goes through a transfer", () => {
        expect(memberActionProblem({ ...base, callerRole: "admin", targetRole: "member", action: "change_role", newRole: "admin" })?.code).toBe("role_change_owner_only");
        expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "member", action: "change_role", newRole: "admin" })).toBeNull();
        expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "admin", action: "change_role", newRole: "member" })).toBeNull();
        expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "member", action: "change_role", newRole: "owner" })?.code).toBe("use_transfer_ownership");
        expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "member", action: "change_role", newRole: "viewer" })?.code).toBe("invalid_role");
    });

    it("an admin removes and re-assigns members, not other admins", () => {
        expect(memberActionProblem({ ...base, callerRole: "admin", targetRole: "member", action: "remove" })).toBeNull();
        expect(memberActionProblem({ ...base, callerRole: "admin", targetRole: "member", action: "set_workspaces" })).toBeNull();
        expect(memberActionProblem({ ...base, callerRole: "admin", targetRole: "admin", action: "remove" })?.code).toBe("admin_protected");
        expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "admin", action: "remove" })).toBeNull();
    });

    it("admins and the owner see every workspace, so there is nothing to assign", () => {
        expect(memberActionProblem({ ...base, callerRole: "owner", targetRole: "admin", action: "set_workspaces" })?.code).toBe("implicit_access");
    });
});

describe("isBillingEligible (wrapper over the permission matrix)", () => {
    beforeEach(() => {
        mocks.queryOne.mockReset();
        mocks.query.mockReset();
    });

    /** resolveActiveOrgId reads the member table; billing reads member + organizations. */
    function stub(role: string | null, slug: string | null, kind?: string) {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("SELECT m.role, o.slug")) return role ? { role, slug, ...(kind !== undefined ? { kind } : {}) } : null;
            if (sql.includes("organizationId FROM member")) return { organizationId: "org-1" };
            return null;
        });
    }

    it("a personal org: only the owner bills", async () => {
        stub("owner", "org-abc", "personal");
        expect(await isBillingEligible("u")).toBe(true);
        stub("admin", "org-abc", "personal");
        expect(await isBillingEligible("u")).toBe(false);
        stub("member", "org-abc", "personal");
        expect(await isBillingEligible("u")).toBe(false);
    });

    it("the legacy shared org: its admins keep billing, its members do not", async () => {
        stub("admin", "shared", "shared");
        expect(await isBillingEligible("u")).toBe(true);
        stub("member", "shared", "shared");
        expect(await isBillingEligible("u")).toBe(false);
        stub("admin", null, undefined);
        expect(await isBillingEligible("u")).toBe(true);
    });

    it("without migration 97 it still decides by slug", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("o.kind")) throw Object.assign(new Error("Unknown column 'o.kind'"), { errno: 1054, code: "ER_BAD_FIELD_ERROR" });
            if (sql.includes("SELECT m.role, o.slug")) return { role: "admin", slug: "shared" };
            if (sql.includes("organizationId FROM member")) return { organizationId: "org-1" };
            return null;
        });
        expect(await isBillingEligible("u")).toBe(true);
    });

    it("no org or no membership: not eligible", async () => {
        mocks.queryOne.mockResolvedValue(null);
        expect(await isBillingEligible("u")).toBe(false);
        stub(null, "x", "personal");
        expect(await isBillingEligible("u")).toBe(false);
    });
});
