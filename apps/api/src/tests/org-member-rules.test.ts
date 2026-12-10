import { describe, expect, it } from "vitest";
import { memberChangeProblem } from "../lib/org-member-rules.js";

const base = { callerIsSuperAdmin: false, callerId: "admin-1" };

describe("memberChangeProblem", () => {
    it("lets an owner (and a super admin) do anything", () => {
        expect(memberChangeProblem({ ...base, callerRole: "owner", target: { userId: "u", invitedBy: null, role: "owner" }, newRole: "member" })).toBeNull();
        expect(memberChangeProblem({ ...base, callerIsSuperAdmin: true, callerRole: "member", target: { userId: "u", role: "owner" }, newRole: "owner" })).toBeNull();
    });

    it("stops an admin from making themselves or anyone else an owner", () => {
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "admin-1", role: "admin" }, newRole: "owner" })).toMatch(/owner/);
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "u2", invitedBy: "admin-1", role: "member" }, newRole: "owner" })).toMatch(/owner/);
    });

    it("stops an admin from changing or removing an owner", () => {
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "o", invitedBy: "admin-1", role: "owner" }, newRole: "member" })).toMatch(/owner/);
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "o", role: "owner" } })).toMatch(/owner/);
    });

    it("limits an admin to the members they invited (the same boundary the Members page shows)", () => {
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "u2", invitedBy: "someone-else", role: "member" }, newRole: "admin" })).toMatch(/invited/);
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "u2", invitedBy: "admin-1", role: "member" }, newRole: "admin" })).toBeNull();
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "u2", invitedBy: "admin-1", role: "member" } })).toBeNull();
    });

    it("lets an admin step down themselves", () => {
        expect(memberChangeProblem({ ...base, callerRole: "admin", target: { userId: "admin-1", invitedBy: null, role: "admin" }, newRole: "member" })).toBeNull();
    });

    it("refuses plain members and unknown roles", () => {
        expect(memberChangeProblem({ ...base, callerRole: "member", target: { userId: "u", role: "member" }, newRole: "admin" })).toMatch(/Only owners and admins/);
        expect(memberChangeProblem({ ...base, callerRole: null, target: { userId: "u", role: "member" } })).toMatch(/Only owners and admins/);
    });
});
