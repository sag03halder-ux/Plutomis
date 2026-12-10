import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import { notify } from "../services/notify.service.js";
import { createNotification } from "../services/create-notification.service.js";
import { listNotifications } from "../services/list-notifications.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const input = { workspace_id: "ws-1", user_id: "u1", type: "mention", title: "Ann mentioned you", body: "in a lead note", entity_type: "lead" as const, entity_id: "lead-1" };

/** member of ws-1 via a table row; prefs row optional */
function world(prefs: Record<string, unknown> | null, member = true) {
    mocks.queryOne.mockReset().mockImplementation(async (sql: string) => {
        if (sql.includes("FROM workspace_members")) return member ? { role: "member" } : null;
        if (sql.includes("JSON_CONTAINS")) return null;
        if (sql.includes("user_notification_prefs")) return prefs;
        return null;
    });
}

beforeEach(() => {
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    mocks.query.mockReset().mockResolvedValue([]);
});

describe("notify", () => {
    it("writes an in-app row for a member, with the entity pointer in data", async () => {
        world(null);
        const res = await notify(null, { ...input, action_url: "/leads/lead-1" }, log);
        expect(res.success).toBe(true);
        expect(res.notification_id).toBeTruthy();
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO notifications");
        expect(params).toContain("u1");
        expect(params).toContain("ws-1");
        expect(params).toContain(JSON.stringify({ entity_type: "lead", entity_id: "lead-1" }));
        expect(params).toContain("in_app");
        expect(params).toContain("/leads/lead-1");
    });

    it("does not notify someone who cannot open the workspace", async () => {
        world(null, false);
        const res = await notify(null, input, log);
        expect(res).toEqual({ success: true, skipped: "not_a_member" });
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("respects in_app_enabled = 0", async () => {
        world({ in_app_enabled: 0 });
        expect(await notify(null, input, log)).toEqual({ success: true, skipped: "muted_in_app" });
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("respects the per-type switches that exist, and leaves other types alone", async () => {
        world({ in_app_enabled: 1, notify_lead_replied: 0 });
        expect(await notify(null, { ...input, type: "lead_replied" }, log)).toEqual({ success: true, skipped: "muted_type" });
        expect((await notify(null, { ...input, type: "mention" }, log)).success).toBe(true);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
    });

    it("defaults to delivering when the user has no prefs row", async () => {
        world(null);
        expect((await notify(null, { ...input, type: "lead_replied" }, log)).notification_id).toBeTruthy();
    });

    it("rejects malformed input without touching the database", async () => {
        world(null);
        for (const bad of [
            { ...input, title: "  " },
            { ...input, body: "" },
            { ...input, user_id: "" },
            { ...input, type: "x".repeat(51) },
            { ...input, entity_type: "bogus" as any },
            { ...input, entity_id: null },
        ]) {
            expect((await notify(null, bad, log)).skipped).toBe("invalid");
        }
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("never throws: a database failure comes back as success false", async () => {
        world(null);
        mocks.execute.mockRejectedValue(new Error("db down"));
        const res = await notify(null, input, log);
        expect(res.success).toBe(false);
        mocks.queryOne.mockReset().mockRejectedValue(new Error("db down"));
        expect((await notify(null, input, log)).success).toBe(false);
    });

    it("truncates an over-long title and body to the column sizes", async () => {
        world(null);
        await notify(null, { ...input, title: "t".repeat(400), body: "b".repeat(3000) }, log);
        const params = mocks.execute.mock.calls[0][1];
        expect(params.find((p: unknown) => typeof p === "string" && p.startsWith("ttt"))).toHaveLength(255);
        expect(params.find((p: unknown) => typeof p === "string" && p.startsWith("bbb"))).toHaveLength(2000);
    });
});

describe("bell endpoints (existing services)", () => {
    it("createNotification binds Date objects, not ISO strings (MariaDB rejects '...T...Z' for DATETIME)", async () => {
        await createNotification(null, { user_id: "u1", type: "t", title: "a", body: "b", expires_at: "2027-01-01T00:00:00Z" } as any, log);
        const params = mocks.execute.mock.calls[0][1] as unknown[];
        expect(params.filter((p) => p instanceof Date)).toHaveLength(3); // expires_at, created_at, updated_at
        expect(params.some((p) => typeof p === "string" && /T\d\d:\d\d:\d\d/.test(p))).toBe(false);
    });

    it("listNotifications quotes the reserved word `read` in every query", async () => {
        mocks.queryOne.mockReset().mockResolvedValue({ cnt: 0 });
        await listNotifications(null, { user_id: "u1", unread_only: true }, log);
        const sqls = [...mocks.queryOne.mock.calls, ...mocks.query.mock.calls].map((c) => c[0] as string);
        expect(sqls.length).toBeGreaterThan(0);
        for (const sql of sqls) expect(sql).not.toMatch(/[^`]\bread\b\s*=/);
        expect(sqls.some((s) => s.includes("`read` = 0"))).toBe(true);
    });
});
