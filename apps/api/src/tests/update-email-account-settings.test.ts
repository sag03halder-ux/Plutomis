import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn(), query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute, query: mocks.query, getPool: vi.fn(() => ({})) }));

import { updateEmailAccountSettings } from "../services/update-email-account-settings.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ROW = {
    id: "acc-1", workspace_id: "ws-1", name: "Old name", email_address: "a@x.co", smtp_pass: "SECRET",
    warmup_enabled: 0, warmup_status: "not_started", warmup_started_at: null, status: "active", daily_limit: 50,
};

describe("updateEmailAccountSettings", () => {
    beforeEach(() => {
        mocks.queryOne.mockReset();
        mocks.execute.mockReset();
        mocks.queryOne.mockResolvedValue(ROW);
    });

    it("refuses an account from another workspace", async () => {
        const res = await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: "ws-2", daily_limit: 10 }, log);
        expect(res).toMatchObject({ success: false });
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("refuses when no workspace is given (the check used to be skipped then) and never reads the row by id alone", async () => {
        const res = await updateEmailAccountSettings({}, { id: "acc-1", smtp_host: "evil.test" }, log);
        expect(res).toMatchObject({ success: false });
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });

    it("scopes the read and the write to the workspace", async () => {
        await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: "ws-1", daily_limit: 20 }, log);
        expect(String(mocks.queryOne.mock.calls[0][0])).toContain("WHERE id = ? AND workspace_id = ?");
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(String(sql)).toContain("WHERE id = ? AND workspace_id = ?");
        expect(params.slice(-2)).toEqual(["acc-1", "ws-1"]);
    });

    it("writes the warmup flag and the display name (neither was saved before)", async () => {
        await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: "ws-1", warmup_enabled: true, from_name: " Sales Team " }, log);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("warmup_enabled = ?");
        expect(sql).toContain("name = ?");
        expect(params).toContain(1);
        expect(params).toContain("Sales Team");
    });

    it("saves an email change sent under the route's `email` key", async () => {
        await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: "ws-1", email: "new@x.co" }, log);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("email_address = ?");
        expect(params).toContain("new@x.co");
    });

    it("never returns the SMTP password", async () => {
        const res: any = await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: "ws-1", daily_limit: 20 }, log);
        expect(res.success).toBe(true);
        expect(JSON.stringify(res)).not.toContain("SECRET");
        expect(res.data.id).toBe("acc-1");
    });
});
