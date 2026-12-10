/** createNotification wrote ISO strings ("...Z") into datetime columns, which the database rejects: no notification made through it was ever stored. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn(), query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute, query: mocks.query, queryOne: vi.fn() }));

import { createNotification } from "../services/create-notification.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
beforeEach(() => { mocks.execute.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 1 }); mocks.query.mockReset(); });

describe("createNotification", () => {
    it("stores every date as a Date, never as an ISO string", async () => {
        const r = await createNotification(null, { user_id: "u1", type: "billing_move", title: "t", body: "b", action_url: "/billing", expires_at: "2026-12-01T00:00:00.000Z" }, log);
        expect(r.success).toBe(true);
        const params = mocks.execute.mock.calls[0][1] as unknown[];
        expect(params.filter((p) => typeof p === "string" && /^\d{4}-\d\d-\d\dT/.test(p))).toEqual([]);
        expect(params.filter((p) => p instanceof Date)).toHaveLength(3);
        expect((params[12] as Date).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    });
    it("leaves the expiry empty when there is none", async () => {
        await createNotification(null, { user_id: "u1", type: "x", title: "t", body: "b" }, log);
        expect((mocks.execute.mock.calls[0][1] as unknown[])[12]).toBeNull();
    });
    it("reports a failed insert instead of throwing", async () => {
        mocks.execute.mockRejectedValue(new Error("db down"));
        expect(await createNotification(null, { user_id: "u1", type: "x", title: "t", body: "b" }, log)).toMatchObject({ success: false, error: "db down" });
    });
    it("refuses a notification with no title", async () => {
        expect(await createNotification(null, { user_id: "u1", type: "x", title: "", body: "b" }, log)).toMatchObject({ success: false });
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
