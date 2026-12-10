import { describe, expect, it } from "vitest";
import { adminAccess, parseAllowlist } from "../lib/platform-admin.js";

const base = { role: "super_admin", email: "ops@plutomis.com", platformAdminFlag: false, allowlist: new Set<string>(), anyFlagged: false };

describe("parseAllowlist", () => {
    it("lowercases, trims and drops empty entries", () => {
        expect([...parseAllowlist(" Ops@Plutomis.com , ,b@x.io,")]).toEqual(["ops@plutomis.com", "b@x.io"]);
        expect(parseAllowlist(undefined).size).toBe(0);
    });
});

describe("adminAccess", () => {
    it("refuses anyone who is not admin or super_admin, in either mode", () => {
        for (const role of ["member", "employee", undefined, null, "owner"]) {
            expect(adminAccess({ ...base, role: role as any })).toMatchObject({ allowed: false, reason: "not_admin_role", mode: "bootstrap" });
            expect(adminAccess({ ...base, role: role as any, anyFlagged: true })).toMatchObject({ allowed: false, reason: "not_admin_role", mode: "strict" });
        }
    });
    it("bootstrap mode (nobody flagged, no allowlist): the role alone is enough, so deploying locks nobody out", () => {
        expect(adminAccess(base)).toEqual({ allowed: true, mode: "bootstrap" });
        expect(adminAccess({ ...base, role: "admin" })).toEqual({ allowed: true, mode: "bootstrap" });
    });
    it("strict mode: a super_admin role without the flag is refused (the paying whitelabel customer case)", () => {
        expect(adminAccess({ ...base, anyFlagged: true })).toEqual({ allowed: false, mode: "strict", reason: "not_platform_admin" });
        expect(adminAccess({ ...base, allowlist: new Set(["someone@else.com"]) })).toEqual({ allowed: false, mode: "strict", reason: "not_platform_admin" });
    });
    it("strict mode: the flag or an allowlisted address (any case) lets an admin in", () => {
        expect(adminAccess({ ...base, anyFlagged: true, platformAdminFlag: true })).toEqual({ allowed: true, mode: "strict" });
        expect(adminAccess({ ...base, email: "OPS@plutomis.com", allowlist: new Set(["ops@plutomis.com"]) })).toEqual({ allowed: true, mode: "strict" });
        expect(adminAccess({ ...base, email: null, allowlist: new Set(["ops@plutomis.com"]) })).toMatchObject({ allowed: false });
    });
    it("an allowlisted address still needs the admin role", () => {
        expect(adminAccess({ ...base, role: "member", allowlist: new Set(["ops@plutomis.com"]) })).toMatchObject({ allowed: false, reason: "not_admin_role" });
    });
});
