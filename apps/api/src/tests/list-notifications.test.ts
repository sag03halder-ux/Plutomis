/** `read` is a reserved word in MariaDB: unquoted, listing notifications was a syntax error (HTTP 500) for everyone. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne }));

import { listNotifications } from "../services/list-notifications.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
beforeEach(() => { mocks.query.mockReset(); mocks.queryOne.mockReset(); mocks.queryOne.mockResolvedValue({ cnt: 3 }); mocks.query.mockResolvedValue([{ id: "n1" }]); });

/** Every `read` in the SQL, quoted or not. A bare one is the bug. */
const bareRead = (sql: string) => sql.replace(/`read`/g, "").match(/\bread\b/g) ?? [];

describe("listNotifications", () => {
    it("quotes the read column wherever it is used, with and without the unread filter", async () => {
        await listNotifications(null, { user_id: "u1" }, log);
        await listNotifications(null, { user_id: "u1", unread_only: true }, log);
        const sqls = [...mocks.queryOne.mock.calls, ...mocks.query.mock.calls].map(([q]) => String(q));
        expect(sqls.some((q) => q.includes("`read` = 0"))).toBe(true);
        for (const q of sqls) expect(bareRead(q)).toEqual([]);
    });
    it("answers with the notifications, the unread count and the total", async () => {
        const r: any = await listNotifications(null, { user_id: "u1", limit: 10 }, log);
        expect(r).toMatchObject({ success: true, notifications: [{ id: "n1" }], unread_count: 3, total: 3, limit: 10, offset: 0 });
    });
    it("only ever asks for the caller's own notifications", async () => {
        await listNotifications(null, { user_id: "u1" }, log);
        expect(String(mocks.query.mock.calls[0][0])).toContain("user_id = ?");
        expect(mocks.query.mock.calls[0][1][0]).toBe("u1");
    });
});
