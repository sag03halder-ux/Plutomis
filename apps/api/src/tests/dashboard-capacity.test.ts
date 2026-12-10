import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: vi.fn(), execute: vi.fn(), getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: request.headers["x-test-ws"] ?? "ws-1", role: request.headers["x-test-role"] ?? "member" };
    },
}));

import dashboardRoutes from "../routes/dashboard/index.js";
import { capacityChannels, nextUtcMidnight } from "../services/dashboard/capacity.service.js";
import { todayUtc } from "../lib/daily-metrics.js";

const today = () => todayUtc() as string;

describe("capacityChannels", () => {
    it("counts today only, against the budget the senders enforce (weekly limit divided by 7)", () => {
        const metrics = JSON.stringify({ [today()]: { connections_sent: 9, messages_sent: 4 }, "2020-01-01": { connections_sent: 99 } });
        const ch = capacityChannels({ daily_metrics: metrics, weekly_connection_limit: 140, weekly_message_limit: 70, weekly_inmail_limit: 70 });
        expect(ch).toEqual([
            { key: "invites", label: "Invites", sent: 9, limit: 20 },
            { key: "messages", label: "Messages", sent: 4, limit: 10 },
        ]);
    });
    it("shows InMails only once one was sent, and reads missing metrics as zero", () => {
        expect(capacityChannels({ daily_metrics: null, weekly_connection_limit: 100, weekly_message_limit: 100 }).map((c) => c.sent)).toEqual([0, 0]);
        const withInmail = capacityChannels({ daily_metrics: { [today()]: { inmails_sent: 2 } }, weekly_inmail_limit: 70 });
        expect(withInmail.map((c) => c.key)).toEqual(["invites", "messages", "inmails"]);
        expect(withInmail[2]).toMatchObject({ sent: 2, limit: 10 });
    });
    it("clamps a stored limit outside the allowed range instead of trusting it", () => {
        const [invites] = capacityChannels({ daily_metrics: null, weekly_connection_limit: 0 });
        expect(invites!.limit).toBe(1); // 10 per week minimum, 1 per day
    });
});

describe("nextUtcMidnight", () => {
    it("is the following 00:00 UTC", () => {
        expect(nextUtcMidnight(Date.UTC(2026, 10, 1, 23, 59, 59))).toBe("2026-11-02T00:00:00.000Z");
        expect(nextUtcMidnight(Date.UTC(2026, 11, 31, 0, 0, 0))).toBe("2027-01-01T00:00:00.000Z");
    });
});

describe("GET /api/v1/dashboard/capacity", () => {
    beforeEach(() => mocks.query.mockReset());
    async function get(headers: Record<string, string> = {}) {
        const f: any = Fastify();
        f.decorate("authenticate", async (request: any) => {
            request.auth = { userId: "u-1" };
        });
        await f.register(dashboardRoutes);
        return f.inject({ method: "GET", url: "/api/v1/dashboard/capacity", headers });
    }
    it("asks for the verified workspace's accounts only and shapes the answer", async () => {
        mocks.query.mockResolvedValue([{ id: "a1", account_name: "Ann", status: "disconnected", profile_picture_url: "", daily_metrics: null, weekly_connection_limit: 100, weekly_message_limit: 100 }]);
        const res = await get({ "x-test-ws": "ws-7" });
        expect(mocks.query.mock.calls[0]![1]).toEqual(["ws-7"]);
        expect(mocks.query.mock.calls[0]![0]).toContain("workspace_id = ?");
        const data = res.json().data;
        expect(data.day).toBe(today());
        expect(data.accounts[0]).toMatchObject({ id: "a1", name: "Ann", status: "disconnected", sending: false, picture_url: null });
        expect(data.accounts[0].channels[0]).toEqual({ key: "invites", label: "Invites", sent: 0, limit: 14 });
    });
    it("is open to every role, including a viewer (read only information, like the accounts page)", async () => {
        mocks.query.mockResolvedValue([]);
        expect((await get({ "x-test-role": "viewer" })).json().data.accounts).toEqual([]);
    });
});
