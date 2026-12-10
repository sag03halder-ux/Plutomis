import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query }));

let app: any; let redisPing: () => Promise<string>; let counts: () => Promise<unknown>;
beforeAll(async () => {
    app = Fastify();
    app.decorate("redis", { ping: () => redisPing() });
    app.decorate("queues", { a: { getJobCounts: () => counts() } });
    await app.register((await import("../routes/health/index.js")).default);
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => { mocks.query.mockReset(); mocks.query.mockResolvedValue([{ 1: 1 }]); redisPing = async () => "PONG"; counts = async () => ({ waiting: 0 }); });

describe("GET /api/v1/health/ready", () => {
    it("is 200 when the database, Redis and the queues all answer", async () => {
        const res = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
        expect(res.statusCode).toBe(200);
        expect(Object.keys(res.json().checks).sort()).toEqual(["database", "queues", "redis"]);
    });
    it("is 503 and names what is down when any of them fails", async () => {
        redisPing = async () => { throw new Error("ECONNREFUSED"); };
        let res = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
        expect(res.statusCode).toBe(503);
        expect(res.json().checks.redis).toMatchObject({ ok: false, error: "ECONNREFUSED" });
        expect(res.json().checks.database.ok).toBe(true);
        redisPing = async () => "PONG"; mocks.query.mockRejectedValue(new Error("db down"));
        res = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
        expect(res.json().checks.database.ok).toBe(false);
        mocks.query.mockResolvedValue([]); counts = async () => { throw new Error("redis timeout"); };
        expect((await app.inject({ method: "GET", url: "/api/v1/health/ready" })).json().checks.queues.ok).toBe(false);
    });
});
