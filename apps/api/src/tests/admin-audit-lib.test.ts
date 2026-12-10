import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute }));

import { redactForAudit, writeAdminAudit } from "../lib/admin-audit.js";

beforeEach(() => { mocks.execute.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 1 }); });

describe("redactForAudit", () => {
    it("blanks secret-looking fields at any depth, cuts long text and big lists, and limits depth", () => {
        const out: any = redactForAudit({ name: "N", password: "p", apiKey: "k", nested: { token: "t", ok: 1, deeper: { a: { b: { c: 1 } } } }, list: Array.from({ length: 50 }, (_, i) => i), long: "x".repeat(500), authorization: "Bearer z" });
        expect(out.password).toBe("[redacted]"); expect(out.apiKey).toBe("[redacted]"); expect(out.authorization).toBe("[redacted]"); expect(out.nested.token).toBe("[redacted]");
        expect(out.name).toBe("N"); expect(out.nested.ok).toBe(1);
        expect(out.list).toHaveLength(20);
        expect(out.long.length).toBe(203);
        expect(out.nested.deeper.a).toBe("[nested]");
    });
    it("passes plain values and nulls through", () => {
        expect(redactForAudit(null)).toBeNull(); expect(redactForAudit(5)).toBe(5); expect(redactForAudit(undefined)).toBeUndefined();
    });
});

describe("writeAdminAudit", () => {
    it("stores one row with the secret fields blanked and the details cut to 2000 characters", async () => {
        await writeAdminAudit({ actorId: "a1", actorEmail: "a@x.io", actorRole: "admin", action: "POST /api/v1/admin/x", targetType: "x", targetId: "1", statusCode: 200, details: { password: "p", big: "y".repeat(5000) }, ip: "1.1.1.1" });
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO admin_audit_log");
        expect(args[1]).toBe("a1");
        expect(args[8]).toContain("[redacted]");
        expect(args[8]).not.toContain('"p"');
        expect(args[8].length).toBeLessThanOrEqual(2000);
    });
    it("never throws, whatever the database does, and says so in the log", async () => {
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        const warn = vi.fn();
        await expect(writeAdminAudit({ action: "x" }, { warn })).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
    });
});
