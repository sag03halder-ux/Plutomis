import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("@plutomis/db", () => ({ query: vi.fn(async () => []) }));

let app: any;
beforeEach(async () => {
    app = Fastify();
    app.decorate("db", null);
    await app.register((await import("../plugins/metrics.js")).default);
    await app.ready();
});
afterEach(async () => { await app?.close(); delete process.env.METRICS_TOKEN; });

// "public" = what the reverse proxy forwards: it always adds X-Forwarded-For. "internal" = a scraper inside the docker network: private source, no forwarding headers.
const PUBLIC = { "x-forwarded-for": "203.0.113.9" };

describe("GET /metrics", () => {
    it("always answers the internal scraper (Prometheus), with or without a token configured", async () => {
        const res = await app.inject({ method: "GET", url: "/metrics", remoteAddress: "172.18.0.5" });
        expect(res.statusCode).toBe(200);
        expect(res.body).toContain("plutomis_http_requests_total");
        process.env.METRICS_TOKEN = "scrape-me-123";
        expect((await app.inject({ method: "GET", url: "/metrics", remoteAddress: "172.18.0.5" })).statusCode).toBe(200);
    });
    it("is a 404 for the public when METRICS_TOKEN is not set", async () => {
        for (const opts of [{ headers: PUBLIC }, { remoteAddress: "203.0.113.9" }, { headers: PUBLIC, remoteAddress: "172.18.0.1" }]) {
            const res = await app.inject({ method: "GET", url: "/metrics", ...opts });
            expect(res.statusCode, JSON.stringify(opts)).toBe(404);
            expect(res.body).not.toContain("plutomis_http_requests_total");
        }
    });
    it("needs the bearer token for the public once METRICS_TOKEN is set, and refuses a missing, wrong or non-bearer one", async () => {
        process.env.METRICS_TOKEN = "scrape-me-123";
        for (const headers of [{ ...PUBLIC }, { ...PUBLIC, authorization: "Bearer wrong" }, { ...PUBLIC, authorization: "scrape-me-123" }, { ...PUBLIC, authorization: "Basic scrape-me-123" }]) {
            expect((await app.inject({ method: "GET", url: "/metrics", headers })).statusCode, JSON.stringify(headers)).toBe(401);
        }
        const ok = await app.inject({ method: "GET", url: "/metrics", headers: { ...PUBLIC, authorization: "Bearer scrape-me-123" } });
        expect(ok.statusCode).toBe(200);
    });
});
