/** The realtime layer: signals only, filtered by audience, never throws; the SSE route over real HTTP. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (req: any) => {
        req.workspace = { id: String(req.headers["x-workspace-id"] || req.query.workspace_id || "ws-1"), role: "member" };
    },
}));

import { closeRealtime, connectionCount, dispatchLocal, initRealtime, MAX_STREAMS_PER_USER, publish, subscribe } from "../services/realtime.service.js";
import { notify } from "../services/notify.service.js";
import realtimeRoutes, { openRealtimeStream } from "../routes/realtime/index.js";

afterEach(async () => {
    await closeRealtime();
    initRealtime(null);
});

describe("realtime.service", () => {
    it("delivers to the workspace, honours the audience and never sends the audience list", async () => {
        initRealtime(null);
        const got: any[] = [];
        subscribe("ws-1", "u1", (t, d) => got.push(["u1", t, d]));
        subscribe("ws-1", "u2", (t, d) => got.push(["u2", t, d]));
        subscribe("ws-2", "u3", (t, d) => got.push(["u3", t, d]));
        await publish("ws-1", { type: "message.created", conversation_id: "c1" });
        await publish("ws-1", { type: "channel.changed", conversation_id: "c2", audience: ["u2"] });
        expect(got).toEqual([
            ["u1", "message.created", { conversation_id: "c1" }],
            ["u2", "message.created", { conversation_id: "c1" }],
            ["u2", "channel.changed", { conversation_id: "c2" }],
        ]);
    });

    it("publishes through Redis on rt:{workspace} and fans out what the one subscriber receives", async () => {
        const handlers: Record<string, (...a: any[]) => void> = {};
        const sub = { on: vi.fn((e, h) => { handlers[e] = h; }), subscribe: vi.fn(async () => 1), unsubscribe: vi.fn(async () => 1), quit: vi.fn(async () => {}) };
        const redis = { publish: vi.fn(async () => 1), duplicate: vi.fn(() => sub) };
        initRealtime(redis);
        const got: any[] = [];
        const off1 = subscribe("ws-1", "u1", (t, d) => got.push([t, d]));
        const off2 = subscribe("ws-1", "u2", () => {});
        expect(redis.duplicate).toHaveBeenCalledTimes(1); // one shared subscriber
        expect(sub.subscribe).toHaveBeenCalledTimes(1);
        expect(sub.subscribe).toHaveBeenCalledWith("rt:ws-1");
        await publish("ws-1", { type: "comment.changed", parent_type: "campaign", parent_id: "c1" });
        expect(redis.publish).toHaveBeenCalledWith("rt:ws-1", expect.stringContaining("comment.changed"));
        handlers.message("rt:ws-1", redis.publish.mock.calls[0]![1] as string);
        expect(got).toEqual([["comment.changed", { parent_type: "campaign", parent_id: "c1" }]]);
        handlers.message("rt:ws-1", "not json"); // ignored
        off1();
        expect(sub.unsubscribe).not.toHaveBeenCalled();
        off2();
        expect(sub.unsubscribe).toHaveBeenCalledWith("rt:ws-1");
    });

    it("never throws when Redis fails or the event is malformed", async () => {
        initRealtime({ publish: vi.fn(async () => { throw new Error("redis down"); }), duplicate: vi.fn() } as any);
        await expect(publish("ws-1", { type: "x" })).resolves.toBe(false);
        await expect(publish("", { type: "x" })).resolves.toBe(false);
        await expect(publish("ws-1", {} as any)).resolves.toBe(false);
        subscribe("ws-1", "u1", () => { throw new Error("socket gone"); });
        expect(() => dispatchLocal("ws-1", { type: "x" })).not.toThrow();
    });

    it("closes the oldest stream of a user beyond the cap", () => {
        initRealtime(null);
        const closed: number[] = [];
        for (let i = 0; i <= MAX_STREAMS_PER_USER; i++) subscribe("ws-1", "u1", () => {}, () => closed.push(i));
        expect(closed).toEqual([0]);
        expect(connectionCount("ws-1")).toBe(MAX_STREAMS_PER_USER);
    });

    it("notify() publishes notification.created to the recipient only", async () => {
        initRealtime(null);
        mocks.queryOne.mockReset().mockImplementation(async (sql: string) => (sql.includes("FROM workspace_members") ? { role: "member" } : null));
        mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
        const got: any[] = [];
        subscribe("ws-1", "u1", (t, d) => got.push(["u1", t, d]));
        subscribe("ws-1", "u2", (t, d) => got.push(["u2", t, d]));
        const res = await notify(null, { workspace_id: "ws-1", user_id: "u1", type: "mention", title: "t", body: "b" });
        expect(res.success).toBe(true);
        await new Promise((r) => setTimeout(r, 5));
        expect(got).toEqual([["u1", "notification.created", { notification_id: res.notification_id }]]);
    });
});

describe("GET /api/v1/realtime/stream", () => {
    let app: any;
    let base: string;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (req: any) => { req.auth = { userId: "u1" }; });
        await app.register(realtimeRoutes);
        // same handler with a fast heartbeat, to observe the ping without waiting 25 s
        await app.register(async (f: any) => {
            f.decorateRequest("workspace", null);
            f.addHook("preHandler", async (req: any) => { req.auth = { userId: "u1" }; req.workspace = { id: "ws-1" }; });
            f.get("/fast", async (req: any, reply: any) => { openRealtimeStream(req, reply, { heartbeatMs: 15 }); });
        });
        await app.listen({ port: 0, host: "127.0.0.1" });
        base = `http://127.0.0.1:${app.server.address().port}`;
    });
    afterAll(async () => { await app.close(); });
    beforeEach(() => initRealtime(null));

    async function readUntil(res: Response, pattern: RegExp, ms = 2000) {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let text = "";
        const deadline = Date.now() + ms;
        while (Date.now() < deadline && !pattern.test(text)) {
            const r = await Promise.race([reader.read(), new Promise<any>((ok) => setTimeout(() => ok({ timeout: true }), 100))]);
            if (r.timeout) continue;
            if (r.done) break;
            text += dec.decode(r.value);
        }
        return { text, reader };
    }

    it("is an event stream: ready first, then only the events for this user, with a heartbeat", async () => {
        const ctrl = new AbortController();
        const res = await fetch(`${base}/api/v1/realtime/stream?workspace_id=ws-1`, { signal: ctrl.signal });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/event-stream");
        expect(res.headers.get("cache-control")).toContain("no-cache");
        expect(res.headers.get("content-encoding")).toBeNull();
        await vi.waitFor(() => expect(connectionCount("ws-1")).toBe(1));
        await publish("ws-1", { type: "message.created", conversation_id: "c1", audience: ["someone-else"] });
        await publish("ws-1", { type: "channel.changed", conversation_id: "c2", audience: ["u1"] });
        await publish("ws-2", { type: "channel.changed", conversation_id: "other-workspace" });
        const { text } = await readUntil(res, /channel\.changed/);
        expect(text).toMatch(/^retry: 3000\nevent: ready\ndata: \{\}\n\n/);
        expect(text).toContain('event: channel.changed\ndata: {"conversation_id":"c2"}\n\n');
        expect(text).not.toContain("c1");
        expect(text).not.toContain("other-workspace");
        expect(text).not.toContain("audience");
        ctrl.abort();
        await vi.waitFor(() => expect(connectionCount("ws-1")).toBe(0)); // abort cleanup
    });

    it("sends heartbeat comments", async () => {
        const ctrl = new AbortController();
        const res = await fetch(`${base}/fast`, { signal: ctrl.signal });
        const { text } = await readUntil(res, /: ping/);
        expect(text).toContain(": ping\n\n");
        ctrl.abort();
        await vi.waitFor(() => expect(connectionCount("ws-1")).toBe(0));
    });
});
