import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne }));

import { anyPlatformAdminFlagged, resetAdminAccessCache, resolveAdminIdentity } from "../services/admin-access.service.js";

const userRow = (over: Record<string, unknown> = {}) => ({ banned: 0, role: "super_admin", platform_admin: 0, ...over });
const route = (user: unknown, flagged: boolean) => mocks.queryOne.mockImplementation(async (sql: string) => (/FROM user u LEFT JOIN/.test(sql) ? user : flagged ? { yes: 1 } : null));

beforeEach(() => { mocks.queryOne.mockReset(); resetAdminAccessCache(); delete process.env.PLATFORM_ADMIN_EMAILS; });
afterEach(() => { vi.useRealTimers(); });

describe("resolveAdminIdentity", () => {
    it("is null for a user that does not exist", async () => {
        route(null, false);
        expect(await resolveAdminIdentity("u1", "a@x.io")).toBeNull();
    });
    it("defaults the role to employee, reports the ban, and lets a role-qualified admin in while nobody is flagged (bootstrap)", async () => {
        route(userRow({ role: null }), false);
        expect(await resolveAdminIdentity("u1", "a@x.io")).toMatchObject({ role: "employee", banned: false, access: { allowed: false, reason: "not_admin_role" } });
        route(userRow({ banned: 1 }), false);
        expect(await resolveAdminIdentity("u1", "a@x.io")).toMatchObject({ banned: true, access: { allowed: true, mode: "bootstrap" } });
    });
    it("once any operator is flagged, a super_admin without the flag is refused: the whitelabel customer case", async () => {
        route(userRow({ platform_admin: 0 }), true);
        expect(await resolveAdminIdentity("u1", "customer@shop.com")).toMatchObject({ access: { allowed: false, mode: "strict", reason: "not_platform_admin" } });
        resetAdminAccessCache();
        route(userRow({ platform_admin: 1 }), true);
        expect(await resolveAdminIdentity("u1", "ops@plutomis.com")).toMatchObject({ access: { allowed: true, mode: "strict" } });
    });
    it("PLATFORM_ADMIN_EMAILS alone makes access strict and lets the listed address in", async () => {
        process.env.PLATFORM_ADMIN_EMAILS = "Ops@Plutomis.com";
        route(userRow(), false);
        expect(await resolveAdminIdentity("u1", "ops@plutomis.com")).toMatchObject({ access: { allowed: true, mode: "strict" } });
        expect(await resolveAdminIdentity("u1", "customer@shop.com")).toMatchObject({ access: { allowed: false, mode: "strict" } });
    });
});

describe("anyPlatformAdminFlagged", () => {
    it("is cached for 30 seconds, then asked again, and a reset forgets it at once", async () => {
        vi.useFakeTimers();
        mocks.queryOne.mockResolvedValue({ yes: 1 });
        expect(await anyPlatformAdminFlagged()).toBe(true);
        expect(await anyPlatformAdminFlagged()).toBe(true);
        expect(mocks.queryOne).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(30_001);
        mocks.queryOne.mockResolvedValue(null);
        expect(await anyPlatformAdminFlagged()).toBe(false);
        expect(mocks.queryOne).toHaveBeenCalledTimes(2);
        mocks.queryOne.mockResolvedValue({ yes: 1 });
        resetAdminAccessCache();
        expect(await anyPlatformAdminFlagged()).toBe(true);
    });
});
