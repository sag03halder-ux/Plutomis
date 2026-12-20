/**
 * GET /api/v1/dashboard/attention with the database mocked: roles, the SQL scope each role gets, a failed source being named
 * (never shown as "nothing needs you"), a missing table counting as empty, and the short cache.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: vi.fn(), getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: request.headers["x-test-ws"] ?? "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));

import dashboardRoutes from "../routes/dashboard/index.js";
import { attentionCache } from "../services/dashboard/attention.service.js";

async function app() {
    const f: any = Fastify();
    f.decorate("authenticate", async (request: any) => {
        request.auth = { userId: request.headers["x-test-user"] ?? "u-1" };
    });
    await f.register(dashboardRoutes);
    return f;
}
const get = (f: any, headers: Record<string, string> = {}) => f.inject({ method: "GET", url: "/api/v1/dashboard/attention", headers });
const seen: { sql: string; params: any[] }[] = [];

beforeEach(() => {
    attentionCache.clear();
    seen.length = 0;
    mocks.query.mockReset().mockImplementation(async (sql: string, params: any[] = []) => {
        seen.push({ sql, params });
        return [];
    });
    mocks.queryOne.mockReset().mockImplementation(async (sql: string, params: any[] = []) => {
        seen.push({ sql, params });
        // the proactive Pluto's own alert queries (aliased tables) are tested in proactive-realdb.test.ts: here they find nothing
        if (/FROM (leads|bookings) [lb] /.test(sql) || sql.includes("FROM lead_stage_events")) return { n: 0, oldest: null };
        if (sql.includes("FROM bot_drafts")) return { n: 3, oldest: new Date("2026-10-30T10:00:00Z") };
        if (sql.includes("FROM leads")) return { n: 2, oldest: new Date("2026-10-31T10:00:00Z") };
        return { n: 0, oldest: null };
    });
});

describe("GET /api/v1/dashboard/attention", () => {
    it("returns ranked items with deep links", async () => {
        const res = await get(await app());
        expect(res.statusCode).toBe(200);
        const data = res.json().data;
        expect(data.actionable).toBe(true);
        expect(data.items.map((i: any) => i.kind)).toEqual(["replies_waiting", "drafts_pending"]);
        expect(data.items[0].action.href).toBe("/crm/people?view=outreach&status=replied");
        expect(data.items[1]).toMatchObject({ title: "3 drafted replies wait for review", count: 3, action: { href: "/bot/review" } });
        expect(res.headers["cache-control"]).toBe("private, max-age=10");
    });

    it("gives a viewer an empty, non actionable list without touching the database", async () => {
        const res = await get(await app(), { "x-test-role": "viewer" });
        expect(res.json().data).toMatchObject({ items: [], total: 0, actionable: false });
        expect(mocks.query).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });

    it("scopes every query to the verified workspace, and a member's meetings and accounts to themselves", async () => {
        await get(await app(), { "x-test-role": "member", "x-test-ws": "ws-9", "x-test-user": "u-me" });
        for (const q of seen) expect(q.params[0], q.sql).toBe("ws-9");
        // needs-attention, needs-outcome (the shared query, also asked by the Alerts card) and the alert's own count: all host scoped
        const bookings = seen.filter((q) => /^SELECT COUNT\(\*\) AS n, MIN\((b\.)?(starts_at|ends_at)\) AS \w+ FROM bookings/.test(q.sql));
        expect(bookings.length).toBe(3);
        for (const b of bookings) {
            expect(b.sql).toContain("host_user_id = ?");
            expect(b.params).toContain("u-me");
        }
        const accounts = seen.find((q) => q.sql.includes("status, 'active') <> 'active'"))!;
        expect(accounts.sql).toContain("user_id = ?");
        expect(accounts.params).toEqual(["ws-9", "u-me"]);
    });

    it("lets an admin see every host's meetings and every account", async () => {
        await get(await app(), { "x-test-role": "admin" });
        for (const b of seen.filter((q) => q.sql.includes("FROM bookings"))) expect(b.sql).not.toContain("host_user_id");
        expect(seen.find((q) => q.sql.includes("status, 'active') <> 'active'"))!.sql).not.toContain("user_id = ?");
    });

    it("names a source that failed instead of hiding it, and does not cache the partial answer", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM bot_drafts")) throw new Error("db down");
            return { n: 0, oldest: null };
        });
        const f = await app();
        const first = (await get(f)).json().data;
        expect(first.failed).toEqual(["drafts_pending"]);
        expect(first.items).toEqual([]);
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM bot_drafts") ? { n: 1, oldest: null } : { n: 0, oldest: null }));
        const second = (await get(f)).json().data;
        expect(second.failed).toEqual([]);
        expect(second.items).toHaveLength(1);
    });

    it("treats a table that does not exist yet as empty", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM bot_") || sql.includes("FROM bookings")) throw Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE" });
            return { n: 0, oldest: null };
        });
        const data = (await get(await app())).json().data;
        expect(data.failed).toEqual([]);
        expect(data.items).toEqual([]);
    });

    it("serves the second request from the cache, per person", async () => {
        const f = await app();
        await get(f);
        const calls = mocks.queryOne.mock.calls.length;
        await get(f);
        expect(mocks.queryOne.mock.calls.length).toBe(calls);
        await get(f, { "x-test-user": "u-2" });
        expect(mocks.queryOne.mock.calls.length).toBeGreaterThan(calls);
    });

    it("lists a campaign that cannot send with a link to it, and rolls up past five", async () => {
        const campaigns = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, name: `Camp ${i}`, linkedin_account_ids: "[]", linkedin_account_id: null, flow_settings: null, follow_up_messages: null, working_hours: null }));
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM campaigns WHERE workspace_id = ? AND status = 'active'") ? campaigns : []));
        const data = (await get(await app())).json().data;
        const send = data.items.filter((i: any) => i.kind === "campaign_cannot_send");
        expect(send).toHaveLength(6);
        expect(send[0]).toMatchObject({ severity: "danger", action: { label: "Fix campaign" } });
        expect(send[0].action.href).toMatch(/^\/campaigndetails\?id=c\d$/);
        expect(send[5].title).toBe("2 more campaigns cannot send");
        expect(data.items[0].kind).toBe("campaign_cannot_send");
    });
});
