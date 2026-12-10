/** GET /api/v1/campaigns/:id/funnel (routes/ml) used to count a status that is never set and invent a forecast. It now returns the real funnel. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: "owner" };
    },
}));

import mlRoutes from "../routes/ml/index.js";
import * as mlService from "../services/ml/index.js";

const row = () => {
    const r: Record<string, number> = { ignored_total: 0 };
    [40, 30, 25, 10, 6, 2].forEach((v, i) => Object.assign(r, { [`r${i}`]: v, [`imp${i}`]: 0, [`inf${i}`]: 0, [`e${i}`]: 0, [`w${i}`]: v, [`ig${i}`]: 0, [`m${i}`]: 0 }));
    return r;
};

async function app() {
    const f: any = Fastify();
    f.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
    f.decorate("db", {});
    await f.register(mlRoutes);
    return f;
}

beforeEach(() => {
    mocks.execute.mockReset();
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.query.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM campaigns WHERE id = ? AND workspace_id = ?")) return params[0] === "camp-1" && params[1] === "ws-1" ? [{ id: "camp-1", lead_sheet_id: null }] : [];
        if (sql.includes("SELECT g.lvl")) return [{ lvl: 5, c: 2 }, { lvl: 0, c: 38 }];
        if (sql.includes("SUM(")) return [row()];
        return [];
    });
});

describe("retired ML funnel endpoint", () => {
    it("returns the real funnel numbers, marks itself deprecated and has no invented forecast", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: "/api/v1/campaigns/camp-1/funnel", headers: { "x-workspace-id": "ws-1" } });
        expect(res.statusCode).toBe(200);
        const d = res.json().data;
        expect(d.deprecated).toBe(true);
        expect(d.replacement).toBe("POST /api/v1/funnel");
        expect(d.funnel_stages.map((s: any) => [s.stage, s.count])).toEqual([["added", 40], ["profile_viewed", 30], ["request_sent", 25], ["accepted", 10], ["first_message", 6], ["replied", 2]]);
        expect(d.not_tracked_yet).toEqual(["qualified", "meeting_booked", "meeting_held", "deal_won"]);
        for (const fake of ["predicted_final", "suggestions", "bottleneck", "snapshot"]) expect(d).not.toHaveProperty(fake);
        expect(mlService).not.toHaveProperty("getCampaignFunnelPrediction");
    });
    it("a campaign of another workspace or none is a 404", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: "/api/v1/campaigns/other/funnel", headers: { "x-workspace-id": "ws-1" } });
        expect(res.statusCode).toBe(404);
    });
});
