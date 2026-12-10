/**
 * Routes that take account / lead sheet / campaign ids in the body answer one 404 for another workspace's id and for an
 * id that does not exist (no 403, so an id cannot be probed), and nothing is written. Real guard, fake database with
 * two workspaces; covers linkedin-accounts, lead-sheets, campaigns and feed-automation-settings.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b";

const ACCOUNTS = [
    { id: "acc-a-id", account_id: "uni-a", workspace_id: WS_A, status: "active" },
    { id: "acc-b-id", account_id: "uni-b", workspace_id: WS_B, status: "active" },
];
const SHEETS = [
    { id: "ss-a", workspace_id: WS_A, name: "A sheet" },
    { id: "ss-b", workspace_id: WS_B, name: "B sheet" },
];
const CAMPAIGNS = [
    { id: "cc-a", workspace_id: WS_A, name: "A camp" },
    { id: "cc-b", workspace_id: WS_B, name: "B camp" },
];

const mocks = vi.hoisted(() => ({ execute: vi.fn(), campaign: { create: vi.fn(), update: vi.fn(), get: vi.fn(), list: vi.fn(), remove: vi.fn() } }));

vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    execute: mocks.execute,
    queryOne: vi.fn(async (sql: string, params: any[]) => {
        // the "was this account removed from the workspace" probes find nothing: an id nobody ever had stays a plain hidden 404
        if (/linkedin_account_removals|linkedin_account_aliases|assigned_account_id|linkedin_account_ids|WHERE workspace_id = \? AND linkedin_account_id = \?/.test(sql)) return null;
        if (sql.includes("FROM workspaces w")) return params[0] === WS_A ? { id: WS_A } : null;
        if (sql.includes("FROM linkedin_accounts")) return ACCOUNTS.find((a) => a.account_id === params[0] || a.id === params[0]) ?? null;
        if (sql.includes("FROM lead_sheets")) {
            // a freshly inserted sheet (uuid) is read back by the create handler
            if (String(params[0]).length === 36) return { id: params[0], workspace_id: WS_A, name: "new" };
            return SHEETS.find((r) => r.id === params[0] && r.workspace_id === WS_A) ?? null;
        }
        if (sql.includes("FROM campaigns")) return CAMPAIGNS.find((r) => r.id === params[0] && r.workspace_id === WS_A) ?? null;
        if (sql.includes("FROM feed_automation_settings")) return { id: "fs-a", workspace_id: WS_A };
        return null;
    }),
    query: vi.fn(async (sql: string, params: any[]) => {
        if (sql.includes("FROM linkedin_accounts WHERE id IN")) return ACCOUNTS.filter((a) => params.includes(a.id) || params.includes(a.account_id));
        if (sql.includes("FROM lead_sheets WHERE workspace_id = ? AND id IN")) return SHEETS.filter((r) => r.workspace_id === params[0] && params.slice(1).includes(r.id));
        if (sql.includes("FROM campaigns WHERE workspace_id = ? AND id IN")) return CAMPAIGNS.filter((r) => r.workspace_id === params[0] && params.slice(1).includes(r.id));
        return [];
    }),
}));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: vi.fn(),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }),
    applyUnipileAuthDomain: (url: string) => url,
}));
vi.mock("../lib/posthog-capture.js", () => ({
    captureLinkedInConnected: vi.fn(),
    captureLinkedInDisconnected: vi.fn(),
    captureLeadSheetImported: vi.fn(),
    captureCampaignCreated: vi.fn(),
    captureFeedAutomationUpdated: vi.fn(),
}));
vi.mock("../services/campaign.service.js", () => ({
    CampaignService: class {
        createCampaign = mocks.campaign.create;
        updateCampaign = mocks.campaign.update;
        getCampaignById = mocks.campaign.get;
        getCampaigns = mocks.campaign.list;
        deleteCampaign = mocks.campaign.remove;
    },
}));

const FOREIGN_ACC = "uni-b";
const MISSING_ACC = "uni-nobody";

describe("hidden foreign references: linkedin-accounts, lead-sheets, campaigns, feed-automation-settings", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("db", {});
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "user-1" }; });
        await app.register((await import("../routes/linkedin-accounts/index.js")).default);
        await app.register((await import("../routes/lead-sheets/index.js")).default);
        await app.register((await import("../routes/campaigns/index.js")).default);
        await app.register((await import("../routes/feed-automation-settings/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        mocks.execute.mockReset();
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        for (const m of Object.values(mocks.campaign)) m.mockReset();
        mocks.campaign.create.mockResolvedValue({ id: "new" });
        mocks.campaign.update.mockResolvedValue({ id: "cc-a" });
        mocks.campaign.get.mockResolvedValue({ id: "cc-a", workspace_id: WS_A });
    });

    const call = (method: string, url: string, payload: object) =>
        app.inject({ method, url, payload, headers: { "x-workspace-id": WS_A } });

    function expectNoWrites() {
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.campaign.create).not.toHaveBeenCalled();
        expect(mocks.campaign.update).not.toHaveBeenCalled();
    }

    const cases: Array<[string, string, string, (over: object) => object, object, object]> = [
        ["linkedin-accounts update-data", "POST", "/api/v1/linkedin-accounts/update-data", (o) => ({ weekly_connection_limit: 50, ...o }), { account_id: "uni-a" }, { account_id: FOREIGN_ACC }],
        ["lead-sheets create", "POST", "/api/v1/lead-sheets", (o) => ({ name: "n", ...o }), { linkedin_account_id: "acc-a-id" }, { linkedin_account_id: "acc-b-id" }],
        ["lead-sheets update", "PUT", "/api/v1/lead-sheets/ss-a", (o) => ({ name: "n", ...o }), { linkedin_account_id: "acc-a-id" }, { linkedin_account_id: "acc-b-id" }],
        ["campaigns create", "POST", "/api/v1/campaigns", (o) => ({ name: "n", ...o }), { lead_sheet_id: "ss-a" }, { lead_sheet_id: "ss-b" }],
        ["campaigns create (account)", "POST", "/api/v1/campaigns", (o) => ({ name: "n", ...o }), { linkedin_account_id: "acc-a-id" }, { linkedin_account_id: "acc-b-id" }],
        ["campaigns update", "PUT", "/api/v1/campaigns/cc-a", (o) => ({ name: "n", ...o }), { linkedin_account_ids: ["acc-a-id"] }, { linkedin_account_ids: ["acc-a-id", "acc-b-id"] }],
        ["feed-automation-settings create", "POST", "/api/v1/feed-automation-settings", (o) => ({ ...o }), { linkedin_account_id: "acc-a-id" }, { linkedin_account_id: "acc-b-id" }],
        ["feed-automation-settings update", "PUT", "/api/v1/feed-automation-settings/fs-a", (o) => ({ ...o }), { linkedin_account_id: "acc-a-id" }, { linkedin_account_id: "acc-b-id" }],
    ];

    it.each(cases)("%s: the workspace's own ids are accepted", async (_n, method, url, build, own) => {
        const res = await call(method, url, build(own));
        expect(res.statusCode).toBeLessThan(400);
    });

    it.each(cases)("%s: a foreign id answers 404 and nothing is written", async (_n, method, url, build, _own, foreign) => {
        const res = await call(method, url, build(foreign));
        expect(res.statusCode).toBe(404);
        expectNoWrites();
    });

    it.each(cases)("%s: a missing id answers the same 404 body as a foreign one", async (_n, method, url, build, _own, foreign) => {
        const missing = Object.fromEntries(Object.entries(foreign).map(([k, v]) => [k, Array.isArray(v) ? ["acc-a-id", "no-such-id"] : "no-such-id"]));
        const a = await call(method, url, build(foreign));
        const b = await call(method, url, build(missing));
        expect(b.statusCode).toBe(404);
        expect(b.json()).toEqual(a.json());
        expectNoWrites();
    });

    it("update-data: the foreign Unipile id and the missing one are indistinguishable", async () => {
        const foreign = await call("POST", "/api/v1/linkedin-accounts/update-data", { account_id: FOREIGN_ACC, weekly_connection_limit: 10 });
        const missing = await call("POST", "/api/v1/linkedin-accounts/update-data", { account_id: MISSING_ACC, weekly_connection_limit: 10 });
        expect(foreign.statusCode).toBe(404);
        expect(missing.statusCode).toBe(404);
        expect(foreign.body).toBe(missing.body);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
