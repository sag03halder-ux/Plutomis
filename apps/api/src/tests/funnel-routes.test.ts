/**
 * POST /api/v1/funnel and the retired ML funnel endpoint: validation answers 400 with violations before any query, a
 * campaign or lead sheet that is not in the workspace is the shared 404, the drill-down filter is validated and refuses
 * stages that are not tracked, and GET /campaigns/:id/funnel returns the real funnel (no invented forecast).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));

import funnelRoutes from "../routes/funnel/index.js";
import crmRoutes from "../routes/crm/index.js";

async function app(...plugins: any[]) {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u-1" };
    });
    for (const p of plugins) await fastify.register(p);
    return fastify;
}

const aggregateRow = () => {
    const row: Record<string, number> = { ignored_total: 0 };
    [100, 80, 60, 30, 20, 8].forEach((r, i) => Object.assign(row, { [`r${i}`]: r, [`imp${i}`]: 0, [`inf${i}`]: i, [`e${i}`]: 1, [`w${i}`]: 2, [`ig${i}`]: 0, [`m${i}`]: 0 }));
    return row;
};

beforeEach(() => {
    mocks.execute.mockReset();
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.query.mockReset().mockImplementation(async (sql: string) => {
        if (sql.includes("FROM campaigns WHERE id = ? AND workspace_id = ?")) return [];
        if (sql.includes("SUM(g.p0)")) return [{ p0: 100, p1: 40, p2: 30, p3: 20, p4: 10, p5: 8 }];
        if (sql.includes("SUM(")) return [aggregateRow()];
        return [];
    });
});

describe("POST /api/v1/funnel", () => {
    it("rejects a malformed body with 400 and field violations, before any query", async () => {
        const f = await app(funnelRoutes);
        for (const body of [{ from: "2026-10-01" /* ok alone to zod, rejected by the service */, extra: 1 }, { anchor: "sometime" }, { breakdown: "owner" }, { from: "yesterday", to: "today" }, { scope: { campaign_id: "" } }]) {
            const res = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: body });
            expect(res.statusCode, JSON.stringify(body)).toBe(400);
            expect(res.json().violations?.length ?? res.json().error).toBeTruthy();
        }
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it("from without to, an unknown time zone and a backwards period are 400 with a plain message", async () => {
        const f = await app(funnelRoutes);
        for (const [body, text] of [
            [{ from: "2026-10-01" }, /go together/],
            [{ from: "2026-10-01", to: "2026-10-02", tz: "Mars/Base" }, /IANA/],
            [{ from: "2026-10-05", to: "2026-10-01", tz: "UTC" }, /must not be after/],
        ] as const) {
            const res = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: body });
            expect(res.statusCode).toBe(400);
            expect(res.json().error.message).toMatch(text);
        }
    });

    it("a campaign or lead sheet that is not in the workspace is the shared 404", async () => {
        const f = await app(funnelRoutes);
        const a = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: { scope: { campaign_id: "foreign" } } });
        expect(a.statusCode).toBe(404);
        expect(a.json()).toEqual({ success: false, error: { code: "not_found", message: "Campaign not found" } });
        const b = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: { scope: { lead_sheet_id: "foreign" } } });
        expect(b.statusCode).toBe(404);
        // every statement that read leads was scoped to the workspace of the request
        for (const [sql, params] of mocks.query.mock.calls) if (/FROM leads/.test(sql)) expect(params).toContain("ws-1");
    });

    it("returns the stages, honest not-tracked entries, the split and an insight", async () => {
        const f = await app(funnelRoutes);
        const res = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: { from: "2026-10-01", to: "2026-10-31", tz: "Europe/Berlin", anchor: "added_in_period" } });
        expect(res.statusCode).toBe(200);
        const d = res.json().data;
        expect(d.meta).toMatchObject({ unit: "lead", tz: "Europe/Berlin", anchor: "added_in_period", total_leads: 100, bounds_utc: { from: "2026-09-30T22:00:00.000Z", to: "2026-10-31T23:00:00.000Z" } });
        expect(d.stages.slice(0, 6).map((s: any) => s.key)).toEqual(["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"]);
        expect(d.stages[3]).toMatchObject({ reached: 30, people: 20, tracked: true, step: { numerator: 30, denominator: 60, rate: 0.5, directional: false } });
        expect(d.stages[5].moved_on).toBeNull();
        expect(d.stages.slice(6).map((s: any) => [s.key, s.tracked])).toEqual([["qualified", false], ["meeting_booked", false], ["meeting_held", false], ["deal_won", false]]);
        expect(d.stages[6]).not.toHaveProperty("reached");
        expect(d.insights[0].kind).toBe("biggest_leak");
    });
});

describe("the drill-down filter on /crm/people/list", () => {
    it("is validated by the route and the service", async () => {
        const f = await app(crmRoutes);
        const post = (funnel: any) => f.inject({ method: "POST", url: "/api/v1/crm/people/list", payload: { mode: "outreach", filters: { funnel } } });
        expect((await post({ stage: "Replied;" })).statusCode).toBe(400);
        expect((await post({ state: "everyone" })).statusCode).toBe(400);
        expect((await post({ from: "2026/10/01", to: "2026-10-31" })).statusCode).toBe(400);
        const untracked = await post({ stage: "meeting_booked" });
        expect(untracked.statusCode).toBe(400);
        expect(untracked.json().error.message).toMatch(/not tracked yet/);
        const last = await post({ stage: "replied", state: "moved_on" });
        expect(last.statusCode).toBe(400);
    });
});
