/** GET /api/v1/me/mobile/summary: counts for the badge and the widgets, scoped to the caller and the verified workspace. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const db = vi.hoisted(() => ({ calls: [] as { sql: string; params: any[] }[], answers: [] as { match: string; row: any }[], failing: new Set<string>() }));
vi.mock("@plutomis/db", () => {
    const find = (sql: string, params: any[]) => {
        const s = sql.replace(/\s+/g, " ");
        db.calls.push({ sql: s, params });
        for (const f of db.failing) if (s.includes(f)) throw new Error("db down");
        return db.answers.find((a) => s.includes(a.match))?.row;
    };
    return {
        queryOne: async (sql: string, params: any[] = []) => find(sql, params) ?? null,
        query: async (sql: string, params: any[] = []) => { const r = find(sql, params); return Array.isArray(r) ? r : []; },
        execute: async () => ({ affectedRows: 0 }), getPool: () => ({}),
    };
});
const guard = vi.hoisted(() => ({ role: "member", denied: false }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any, reply: any) => {
        if (guard.denied) return reply.code(403).send({ success: false, error: { code: "forbidden", message: "no" } });
        request.workspace = { id: request.headers["x-workspace-id"], role: guard.role };
    },
}));
const attention = vi.hoisted(() => ({ total: 3, calls: [] as any[] }));
vi.mock("../services/dashboard/attention.service.js", () => ({ getAttention: async (ctx: any) => (attention.calls.push(ctx), { total: attention.total, items: [], failed: [], actionable: true }) }));

import meMobileRoutes from "../routes/me-mobile/index.js";

async function app() {
    const f: any = Fastify();
    f.decorate("authenticate", async (request: any, reply: any) => {
        if (!request.headers["x-test-user"]) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "x" } });
        request.auth = { userId: request.headers["x-test-user"] };
    });
    await f.register(meMobileRoutes);
    return f;
}
const get = (f: any, headers: any = { "x-test-user": "u1", "x-workspace-id": "ws-1" }) => f.inject({ method: "GET", url: "/api/v1/me/mobile/summary", headers });
const today = new Date().toISOString().slice(0, 10);

beforeEach(() => {
    db.calls = [];
    db.failing = new Set();
    guard.role = "member";
    guard.denied = false;
    attention.total = 3;
    attention.calls = [];
    db.answers = [
        { match: "FROM notifications", row: { n: 5 } },
        { match: "FROM bot_drafts", row: { n: 2 } },
        { match: "FROM copilot_plans", row: { n: 1 } },
        { match: "FROM meeting_note_actions", row: { n: 4 } },
        { match: "FROM campaign_metrics", row: [{ daily_metrics: JSON.stringify([{ date: today, replies: 2 }, { date: "2020-01-01", replies: 9 }]) }, { daily_metrics: JSON.stringify([{ date: today, replies: 3 }]) }, { daily_metrics: "{broken" }] },
        { match: "FROM bookings b", row: { id: "b1", starts_at: new Date("2026-11-02T11:00:00Z"), attendee_name: "Priya Shah", current_company: "Acme" } },
    ];
});

describe("summary", () => {
    it("needs sign in and a workspace the caller can open", async () => {
        const f = await app();
        expect((await get(f, {})).statusCode).toBe(401);
        guard.denied = true;
        expect((await get(f)).statusCode).toBe(403);
    });
    it("returns the counts and the next meeting (names and counts only)", async () => {
        const r = await get(await app());
        expect(r.statusCode).toBe(200);
        expect(r.json().data).toMatchObject({
            unread_notifications: 5, needs_you: 3, drafts_waiting: 2, plans_waiting: 1, actions_to_approve: 4, replies_today: 5,
            next_meeting: { id: "b1", starts_at: "2026-11-02T11:00:00.000Z", attendee_name: "Priya Shah", company: "Acme" },
        });
        expect(Object.keys(r.json().data).sort()).toEqual(["actions_to_approve", "drafts_waiting", "generated_at", "needs_you", "next_meeting", "plans_waiting", "replies_today", "unread_notifications"]);
        expect(r.headers["cache-control"]).toContain("private");
    });
    it("every query is scoped to the caller and the workspace", async () => {
        await get(await app());
        expect(attention.calls[0]).toMatchObject({ workspaceId: "ws-1", userId: "u1", role: "member" });
        const bySql = (m: string) => db.calls.find((c) => c.sql.includes(m))!;
        expect(bySql("FROM notifications").params.slice(0, 2)).toEqual(["u1", "ws-1"]);
        expect(bySql("FROM bot_drafts").params).toEqual(["ws-1"]);
        expect(bySql("FROM copilot_plans").params).toEqual(["ws-1", "u1"]);
        expect(bySql("FROM meeting_note_actions").params).toEqual(["ws-1", "u1"]);
        expect(bySql("FROM campaign_metrics").params).toEqual(["ws-1"]);
        expect(bySql("FROM bookings b").params.slice(0, 2)).toEqual(["ws-1", "u1"]);
    });
    it("no upcoming meeting is null; a viewer sees no work counts", async () => {
        db.answers = db.answers.filter((a) => a.match !== "FROM bookings b");
        guard.role = "viewer";
        const r = await get(await app());
        expect(r.json().data).toMatchObject({ next_meeting: null, needs_you: 0, drafts_waiting: 0, plans_waiting: 0, actions_to_approve: 0, unread_notifications: 5 });
        expect(attention.calls).toHaveLength(0);
    });
    it("one failing source is a zero for that number, not a failed badge", async () => {
        db.failing.add("FROM bot_drafts");
        const r = await get(await app());
        expect(r.statusCode).toBe(200);
        expect(r.json().data).toMatchObject({ drafts_waiting: 0, unread_notifications: 5 });
    });
});
