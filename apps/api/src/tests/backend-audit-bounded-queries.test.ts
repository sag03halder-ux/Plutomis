/**
 * Bounded queries (fix/backend-audit): the lead grade distribution counts leads in SQL, and the chat id matching reads only the
 * leads it needs and only the columns it uses (it used to load every lead of the workspace with SELECT *).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const WS = "aaaaaaaa-0000-4000-8000-00000000000a";
const ACC_ID = "11111111-1111-4111-8111-111111111111";
const ACC_UNIPILE = "uni-1";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), unipileFetch: vi.fn() }));

vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: mocks.unipileFetch, getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }), fetchLinkedInProfile: vi.fn(), sendLinkedInChatMessage: vi.fn() }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: WS }; } }));
vi.mock("../services/ml/index.js", () => ({ getCampaignHealthAlerts: vi.fn(), getChurnRiskAlerts: vi.fn(), getMLDashboardInsights: vi.fn(), getAnalyticsData: vi.fn() }));

async function build(route: string) {
    const app = Fastify();
    app.decorateRequest("auth", null);
    app.decorateRequest("workspace", null);
    app.decorate("db", {});
    app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
    await app.register((await import(route)).default);
    await app.ready();
    return app;
}

describe("actions: getLeadGradeDistribution", () => {
    let app: any;
    beforeAll(async () => { app = await build("../routes/actions/index.js"); }, 120000);
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => { for (const m of Object.values(mocks)) m.mockReset(); });

    it("counts the workspace's leads with COUNT(*), not by loading every lead row", async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM lead_scores")) return [{ total_score: 85, score_grade: "elite" }, { total_score: 10, score_grade: "cold" }];
            if (/FROM leads/i.test(sql)) throw new Error("the lead rows must not be loaded");
            return [];
        });
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => (/COUNT\(\*\) AS n FROM leads WHERE workspace_id = \?/.test(sql) && params[0] === WS ? { n: 12 } : null));
        const res = await app.inject({ method: "POST", url: "/api/v1/actions/getLeadGradeDistribution", payload: {}, headers: { "x-workspace-id": WS } });
        expect(res.statusCode).toBe(200);
        expect(res.json().total_leads).toBe(12);
        expect(mocks.queryOne).toHaveBeenCalledTimes(1);
    });
});

describe("chats: matching chats to leads reads few rows and few columns", () => {
    let app: any;
    beforeAll(async () => { app = await build("../routes/chats/index.js"); }, 120000);
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) =>
            sql.includes("FROM linkedin_accounts") && params[2] === WS ? { id: ACC_ID, account_id: ACC_UNIPILE, status: "active", workspace_id: WS } : null);
    });

    it("lead-chats by workspace: only the leads of the chats' attendees, no SELECT *, and the chat id is written with the workspace", async () => {
        mocks.unipileFetch.mockResolvedValue({ items: [{ id: "chat-1", attendee_provider_id: "prov-1" }, { id: "chat-2", attendee_provider_id: "prov-2" }, { id: "chat-3" }] });
        mocks.query.mockImplementation(async (sql: string, params: any[]) => {
            expect(sql).not.toMatch(/SELECT \*/i);
            expect(sql).toMatch(/workspace_id = \? AND profile_id IN \(\?,\?\)/);
            expect(params).toEqual([WS, "prov-1", "prov-2"]);
            return [{ id: "lead-1", profile_id: "prov-1", name: "One", chat_id: null }];
        });
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/lead-chats", payload: { workspace_id: WS, account_id: ACC_ID }, headers: { "x-workspace-id": WS } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ total_chats: 3, matched_chats: 1, data: [{ chat_id: "chat-1", lead_id: "lead-1", profile_id: "prov-1", name: "One" }] });
        expect(mocks.execute).toHaveBeenCalledWith(expect.stringMatching(/UPDATE leads SET chat_id = \? WHERE id = \? AND workspace_id = \?/), ["chat-1", "lead-1", WS]);
    });

    it("lead-chats by workspace: a chat list with no attendees runs no lead query at all", async () => {
        mocks.unipileFetch.mockResolvedValue({ items: [{ id: "chat-9" }] });
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/lead-chats", payload: { workspace_id: WS, account_id: ACC_ID }, headers: { "x-workspace-id": WS } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ total_chats: 1, matched_chats: 0 });
        expect(mocks.query).not.toHaveBeenCalled();
    });

    it("refresh-ids: reads three columns of THIS account's leads that already have a chat, filters in SQL, updates only changed chat ids", async () => {
        mocks.query.mockImplementation(async (sql: string, params: any[]) => {
            expect(sql).not.toMatch(/SELECT \*/i);
            expect(sql).toMatch(/SELECT id, profile_id, chat_id FROM leads WHERE workspace_id = \? AND assigned_account_id IN \(\?, \?\) AND chat_id IS NOT NULL AND chat_id <> '' AND profile_id IS NOT NULL/);
            expect(params).toEqual([WS, ACC_ID, ACC_UNIPILE]);
            return [{ id: "lead-1", profile_id: "prov-1", chat_id: "old" }, { id: "lead-2", profile_id: "prov-2", chat_id: "chat-2" }];
        });
        // the whole chat list is read through fetchAllChats (paged GET /api/v1/chats), not the newest 50 through unipileFetch
        const realFetch = globalThis.fetch;
        globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [{ id: "chat-1", attendee_provider_id: "prov-1" }, { id: "chat-2", attendee_provider_id: "prov-2" }], cursor: null }) })) as any;
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/refresh-ids", payload: { account_id: ACC_ID }, headers: { "x-workspace-id": WS } });
        globalThis.fetch = realFetch;
        expect(res.statusCode).toBe(200);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
        expect(mocks.execute).toHaveBeenCalledWith(expect.any(String), ["chat-1", "lead-1", WS]);
    });
});
