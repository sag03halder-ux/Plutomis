import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { metricRoute, UNMATCHED_ROUTE } from "../lib/metric-route.js";

describe("metricRoute", () => {
    it("uses the route pattern, not the url with its ids", () => {
        expect(metricRoute({ routeOptions: { url: "/api/v1/campaigns/:id" } })).toBe("/api/v1/campaigns/:id");
    });
    it("gives every request that matched no route the same label", () => {
        // a request rejected before routing still carries its real url; that url must not become the label
        const withUrl = (extra: object) => ({ url: "/api/v1/campaigns/abc-123?x=1", ...extra }) as Parameters<typeof metricRoute>[0];
        expect(metricRoute(withUrl({ routeOptions: {} }))).toBe(UNMATCHED_ROUTE);
        expect(metricRoute(withUrl({ routeOptions: null }))).toBe(UNMATCHED_ROUTE);
        expect(metricRoute(withUrl({}))).toBe(UNMATCHED_ROUTE);
    });
    it("does not trust the url of a 404 even if Fastify fills one in", () => {
        expect(metricRoute({ is404: true, routeOptions: { url: "/.env" } })).toBe(UNMATCHED_ROUTE);
    });
});

describe("with a real Fastify app", () => {
    it("records a thousand different probe paths under one label and keeps real routes by pattern", async () => {
        const app = Fastify();
        const seen = new Set<string>();
        app.addHook("onResponse", async (request) => { seen.add(metricRoute(request)); });
        app.get("/api/v1/campaigns/:id", async () => ({ ok: true }));
        app.get("/api/auth/*", async () => ({ ok: true }));
        await app.ready();
        for (let i = 0; i < 1000; i++) await app.inject({ method: "GET", url: `/probe-${i}/.env?x=${i}` });
        await app.inject({ method: "GET", url: "/api/v1/campaigns/1" });
        await app.inject({ method: "GET", url: "/api/v1/campaigns/2" });
        await app.inject({ method: "GET", url: "/api/auth/sign-in/email" });
        expect([...seen].sort()).toEqual(["/api/auth/*", "/api/v1/campaigns/:id", UNMATCHED_ROUTE]);
        await app.close();
    });
});
