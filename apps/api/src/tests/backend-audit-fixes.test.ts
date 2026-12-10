/**
 * Backend audit fixes (fix/backend-audit). Fake database with two workspaces, no network:
 *  1. PUT /campaigns/:id: only a missing campaign is a 404; any other error is logged and answered as a 500 with a fixed message.
 *  2. POST /leads/connect, /leads/analyze-profile, /leads/calculate-score: another workspace's lead is "not found" and nothing is written,
 *     read, analysed or charged (the lead id alone used to be enough).
 *  3. A campaign can only send from an email account of its own workspace.
 *  4. The analytics counts are done in SQL (no SELECT * of every lead).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const LEAD_A = "11111111-1111-4111-8111-111111111111";
const LEAD_B = "22222222-2222-4222-8222-222222222222";

const LEADS = [
    { id: LEAD_A, workspace_id: WS_A, status: "pending" },
    { id: LEAD_B, workspace_id: WS_B, status: "pending" },
];

const mocks = vi.hoisted(() => ({
    execute: vi.fn(async (_sql: string, _params?: any[]) => ({ affectedRows: 1 })),
    sqlSeen: [] as string[],
    analyze: vi.fn(async () => ({ success: true, lead_id: "x", analysis: {} })),
    score: vi.fn(async () => ({ score: 1 })),
    campaignUpdate: vi.fn(),
    campaignGet: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    execute: mocks.execute,
    queryOne: vi.fn(async (sql: string, params: any[] = []) => {
        mocks.sqlSeen.push(sql);
        if (sql.includes("FROM workspaces w")) return params[0] === WS_A ? { id: WS_A } : null;
        if (sql.includes("FROM email_accounts")) return params[0] === "em-a" && params[1] === WS_A ? { id: params[0] } : null;
        if (sql.includes("SELECT email_account_id FROM campaigns")) return params[0] === "c-stale" ? { email_account_id: "em-deleted" } : { email_account_id: null };
        if (sql.includes("FROM leads WHERE id = ? AND workspace_id = ?")) return LEADS.find((l) => l.id === params[0] && l.workspace_id === params[1]) ?? null;
        if (sql.includes("FROM leads WHERE id = ? AND workspace_id")) return LEADS.find((l) => l.id === params[0] && l.workspace_id === params[1]) ?? null;
        if (sql.includes("FROM leads WHERE id = ?")) return LEADS.find((l) => l.id === params[0]) ?? null; // an UNSCOPED lookup: any tenant's lead
        if (sql.includes("COUNT(*) AS total") && sql.includes("last_action_at")) return { total: 7, viewed: 3 };
        if (sql.includes("COUNT(*) AS total") && sql.includes("connection_sent")) return { total: 5, accepted: 2, pending: 1, connection_sent: 2 };
        if (sql.includes("FROM campaigns WHERE id = ?")) return { id: params[0], workspace_id: WS_A };
        return null;
    }),
    query: vi.fn(async (sql: string) => {
        mocks.sqlSeen.push(sql);
        if (/SELECT \* FROM leads/i.test(sql)) throw new Error("SELECT * FROM leads must not be used for counts");
        return [];
    }),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: WS_A }; } }));
vi.mock("../services/analyze-lead-profile.service.js", () => ({ analyzeLeadProfile: mocks.analyze }));
vi.mock("../services/calculate-lead-score.service.js", () => ({ calculateLeadScore: mocks.score }));
vi.mock("../lib/posthog-capture.js", () => ({ captureLeadCreated: vi.fn(), captureLeadScored: vi.fn(), captureCampaignCreated: vi.fn() }));
vi.mock("../services/campaign.service.js", () => ({
    CampaignService: class {
        updateCampaign = mocks.campaignUpdate;
        getCampaignById = mocks.campaignGet;
        getCampaigns = vi.fn();
        createCampaign = vi.fn();
        deleteCampaign = vi.fn();
    },
}));
vi.mock("../services/ml/index.js", () => ({ getAnalyticsData: vi.fn() }));

async function build(routes: string[]) {
    const app = Fastify();
    const logged: any[] = [];
    app.decorateRequest("auth", null);
    app.decorateRequest("workspace", null);
    app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
    app.decorate("db", {});
    app.addHook("onRequest", async (request: any) => {
        const real = request.log;
        request.log = new Proxy(real, { get: (t, p: any) => (p === "error" ? (...a: any[]) => logged.push(a) : t[p]) });
    });
    for (const r of routes) await app.register((await import(r)).default);
    await app.ready();
    return { app, logged };
}

describe("PUT /api/v1/campaigns/:id: honest status codes", () => {
    let app: any;
    let logged: any[];
    beforeAll(async () => { ({ app, logged } = await build(["../routes/campaigns/index.js"])); }, 120000);
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => { mocks.campaignUpdate.mockReset(); logged.length = 0; });
    const put = (payload: any = { name: "x" }) => app.inject({ method: "PUT", url: "/api/v1/campaigns/c1?workspace_id=" + WS_A, payload });

    it("a missing campaign is a 404 with a fixed message", async () => {
        const { HttpError } = await import("../lib/errors.js");
        mocks.campaignUpdate.mockRejectedValue(new HttpError(404, "Campaign not found or workspace access denied for ID: c1"));
        const res = await put();
        expect(res.statusCode).toBe(404);
        expect(res.json().error).toEqual({ code: "not_found", message: "Campaign not found" });
    });
    it("any other error is a 500, is logged, and the raw text is not sent to the browser", async () => {
        mocks.campaignUpdate.mockRejectedValue(new Error("ER_BAD_FIELD_ERROR: Unknown column 'secret_col' in 'field list'"));
        const res = await put();
        expect(res.statusCode).toBe(500);
        expect(res.json().error).toEqual({ code: "internal_error", message: "Failed to update campaign" });
        expect(JSON.stringify(res.json())).not.toMatch(/secret_col|ER_BAD_FIELD/);
        expect(logged.length).toBe(1);
        expect(String(logged[0][1])).toMatch(/update failed/);
    });
    it("a validation error stays a 400 and is not logged as a failure", async () => {
        const { CampaignValidationError } = await import("../lib/campaign-config.js");
        mocks.campaignUpdate.mockRejectedValue(new CampaignValidationError([{ field: "name", code: "x", message: "Name too long" } as any]));
        const res = await put();
        expect(res.statusCode).toBe(400);
        expect(logged.length).toBe(0);
    });
});

describe("another workspace's lead is never touched through the lead id", () => {
    let app: any;
    beforeAll(async () => { ({ app } = await build(["../routes/leads-extended/index.js", "../routes/leads/index.js"])); }, 120000);
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => { mocks.execute.mockClear(); mocks.analyze.mockClear(); mocks.score.mockClear(); });
    const post = (url: string, payload: any) => app.inject({ method: "POST", url, payload, headers: { "x-workspace-id": WS_A } });

    it("POST /leads/connect: own lead works, a foreign lead is 404 and the UPDATE never matches it", async () => {
        const own = await post("/api/v1/leads/connect", { lead_id: LEAD_A, profile_id: "p", account_id: "a" });
        expect(own.statusCode).toBe(200);
        const foreign = await post("/api/v1/leads/connect", { lead_id: LEAD_B, profile_id: "p", account_id: "a" });
        expect(foreign.statusCode).toBe(404);
        expect(JSON.stringify(foreign.json())).not.toContain(WS_B);
        for (const [sql, params] of mocks.execute.mock.calls) {
            expect(String(sql)).toMatch(/workspace_id = \?/);
            expect(params).toContain(WS_A);
        }
    });
    it("POST /leads/analyze-profile: a foreign lead is 404 and nothing is analysed (or charged)", async () => {
        const own = await post("/api/v1/leads/analyze-profile", { lead_id: LEAD_A });
        expect(own.statusCode).toBe(200);
        expect(mocks.analyze).toHaveBeenCalledTimes(1);
        mocks.analyze.mockClear();
        const foreign = await post("/api/v1/leads/analyze-profile", { lead_id: LEAD_B });
        expect(foreign.statusCode).toBe(404);
        expect(mocks.analyze).not.toHaveBeenCalled();
    });
    it("POST /leads/calculate-score: a foreign lead is 404 and nothing is scored or written", async () => {
        const own = await post("/api/v1/leads/calculate-score", { lead_id: LEAD_A });
        expect(own.statusCode).toBe(200);
        mocks.score.mockClear();
        const foreign = await post("/api/v1/leads/calculate-score", { lead_id: LEAD_B });
        expect(foreign.statusCode).toBe(404);
        expect(mocks.score).not.toHaveBeenCalled();
    });
});

describe("a campaign sends only from an email account of its own workspace", () => {
    it("accepts an own account, refuses a foreign or missing one, lets an unchanged stored id through on update", async () => {
        // campaign.service.js is mocked for the route tests above, so load the real module
        const real: any = await vi.importActual("../services/campaign.service.js");
        const check = real.assertOwnEmailAccount;
        await expect(check(WS_A, { emailAccountId: "em-a" })).resolves.toBeUndefined();
        await expect(check(WS_A, { name: "no email field" })).resolves.toBeUndefined();
        await expect(check(WS_A, { emailAccountId: null })).resolves.toBeUndefined();
        await expect(check(WS_A, { emailAccountId: "em-b-foreign" })).rejects.toMatchObject({ name: "CampaignValidationError" });
        await expect(check(WS_A, { email_account_id: "em-b-foreign" })).rejects.toMatchObject({ name: "CampaignValidationError" });
        await expect(check(WS_A, { emailAccountId: "em-deleted" }, "c-other")).rejects.toMatchObject({ name: "CampaignValidationError" });
        await expect(check(WS_A, { emailAccountId: "em-deleted" }, "c-stale")).resolves.toBeUndefined();
    });
});

describe("analytics counts are SQL counts", () => {
    let app: any;
    beforeAll(async () => { ({ app } = await build(["../routes/analytics/index.js"])); }, 120000);
    afterAll(async () => { if (app) await app.close(); });
    it("profile-views and update-counts answer the same numbers without loading lead rows", async () => {
        const pv = await app.inject({ method: "POST", url: "/api/v1/analytics/profile-views", payload: { workspace_id: WS_A }, headers: { "x-workspace-id": WS_A } });
        expect(pv.statusCode).toBe(200);
        expect(pv.json().data).toMatchObject({ views: 3, unique_profiles: 7 });
        const uc = await app.inject({ method: "POST", url: "/api/v1/analytics/update-counts", payload: { campaign_id: "cmp-1" }, headers: { "x-workspace-id": WS_A } });
        expect(uc.statusCode).toBe(200);
        expect(uc.json().counts).toEqual({ total: 5, accepted: 2, pending: 1, connection_sent: 2 });
    });
});
