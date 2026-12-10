/**
 * isSuperAdmin and canManageOrg need platform operator status, not just the super_admin role (docs/nov-security-gaps.md, D3).
 * Same rule as the admin portal (lib/platform-admin.ts adminAccess): the platform_admin flag or PLATFORM_ADMIN_EMAILS, and bootstrap
 * mode (nobody flagged or listed) keeps the role alone working so a fresh install is not locked out.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
    profile: null as null | { role: string; platform_admin: number },
    email: "customer@shop.com",
    anyFlagged: false,
    member: null as null | string,
    emailLookups: 0,
}));
vi.mock("@plutomis/db", () => ({
    queryOne: vi.fn(async (raw: string) => {
        const sql = raw.replace(/\s+/g, " ");
        if (sql.includes("SELECT 1 AS yes FROM user_profiles WHERE platform_admin = 1")) return s.anyFlagged ? { yes: 1 } : null;
        if (sql.includes("FROM user_profiles WHERE auth_user_id")) return s.profile;
        if (sql.includes("FROM `user` WHERE id")) {
            s.emailLookups++;
            return { email: s.email };
        }
        if (sql.includes("FROM member WHERE organizationId")) return s.member ? { role: s.member, organizationId: "org-x" } : null;
        return null;
    }),
    query: vi.fn(async () => []),
    execute: vi.fn(),
}));

import { resetAdminAccessCache } from "../services/admin-access.service.js";
import { canManageOrg, isSuperAdmin } from "../lib/org-access.js";

beforeEach(() => {
    s.profile = { role: "super_admin", platform_admin: 0 };
    s.email = "customer@shop.com";
    s.anyFlagged = false;
    s.member = null;
    s.emailLookups = 0;
    delete process.env.PLATFORM_ADMIN_EMAILS;
    resetAdminAccessCache();
});

describe("isSuperAdmin", () => {
    it("is false without a user id or profile, and for any role other than super_admin (even a flagged admin)", async () => {
        expect(await isSuperAdmin(undefined)).toBe(false);
        s.profile = null;
        expect(await isSuperAdmin("u1")).toBe(false);
        s.profile = { role: "admin", platform_admin: 1 };
        s.anyFlagged = true;
        expect(await isSuperAdmin("u1")).toBe(false);
        s.profile = { role: "member", platform_admin: 0 };
        expect(await isSuperAdmin("u1")).toBe(false);
    });
    it("a flagged platform operator with the role is a super admin", async () => {
        s.profile = { role: "super_admin", platform_admin: 1 };
        s.anyFlagged = true;
        expect(await isSuperAdmin("op")).toBe(true);
        expect(s.emailLookups).toBe(0);
    });
    it("the role alone is refused once any operator is flagged: the old white label customer", async () => {
        s.anyFlagged = true;
        expect(await isSuperAdmin("buyer")).toBe(false);
    });
    it("bootstrap mode (nobody flagged, no allowlist) still trusts the role so a fresh install is not locked out", async () => {
        expect(await isSuperAdmin("owner")).toBe(true);
    });
    it("PLATFORM_ADMIN_EMAILS alone makes it strict: the listed address passes, any other does not", async () => {
        process.env.PLATFORM_ADMIN_EMAILS = "Ops@Plutomis.com";
        s.email = "customer@shop.com";
        expect(await isSuperAdmin("buyer")).toBe(false);
        s.email = "ops@plutomis.com";
        expect(await isSuperAdmin("ops")).toBe(true);
    });
});

describe("canManageOrg uses the same rule", () => {
    it("an operator manages any org; a bare super_admin does not unless they are an owner or admin of it", async () => {
        s.anyFlagged = true;
        expect(await canManageOrg("org-x", "buyer")).toBe(false);
        s.member = "admin";
        expect(await canManageOrg("org-x", "buyer")).toBe(true);
        s.member = null;
        s.profile = { role: "super_admin", platform_admin: 1 };
        expect(await canManageOrg("org-x", "op")).toBe(true);
    });
    it("an address on PLATFORM_ADMIN_EMAILS now counts here too (it used to count only for the admin portal)", async () => {
        process.env.PLATFORM_ADMIN_EMAILS = "ops@plutomis.com";
        s.email = "ops@plutomis.com";
        expect(await canManageOrg("org-x", "ops")).toBe(true);
        s.email = "customer@shop.com";
        expect(await canManageOrg("org-x", "buyer")).toBe(false);
    });
});
