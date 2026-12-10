import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { REDACTED, installLogSafeNotFoundHandler, logSafeReqSerializer, logSafeRequestUrl, logSafeUrl } from "../lib/log-safe-url.js";
import { verifyUnipileWebhookSecret, withWebhookSecret } from "../lib/webhook-secret.js";

const SECRET = "s3cr3t-value-that-must-not-leak";

describe("logSafeUrl", () => {
    it("keeps a URL without a query as it is", () => {
        expect(logSafeUrl("/api/v1/health")).toBe("/api/v1/health");
        expect(logSafeUrl("/")).toBe("/");
    });
    it("keeps the path and the query keys, and redacts every query value", () => {
        expect(logSafeUrl(`/api/v1/linkedin-accounts/callback?secret=${SECRET}`)).toBe(`/api/v1/linkedin-accounts/callback?secret=${REDACTED}`);
        expect(logSafeUrl("/api/v1/calendar/google/callback?code=4/0Abc&state=xyz&scope=email")).toBe(`/api/v1/calendar/google/callback?code=${REDACTED}&state=${REDACTED}&scope=${REDACTED}`);
        expect(logSafeUrl("/b?token=abc&token=def")).toBe(`/b?token=${REDACTED}&token=${REDACTED}`);
    });
    it("redacts a bare query word (it could be the secret itself) and a key that does not look like a key", () => {
        expect(logSafeUrl(`/x?${SECRET}`)).toBe(`/x?${REDACTED}`);
        expect(logSafeUrl("/x?a b=1&ok=2")).toBe(`/x?${REDACTED}=${REDACTED}&ok=${REDACTED}`);
        expect(logSafeUrl(`/x?${"k".repeat(65)}=1`)).toBe(`/x?${REDACTED}=${REDACTED}`);
    });
    it("handles an empty query, empty pairs, a fragment and non-string input", () => {
        expect(logSafeUrl("/x?")).toBe("/x");
        expect(logSafeUrl("/x?&&a=1&")).toBe(`/x?a=${REDACTED}`);
        expect(logSafeUrl(`/x?a=1#frag=${SECRET}`)).toBe(`/x?a=${REDACTED}`);
        expect(logSafeUrl(undefined)).toBe("");
        expect(logSafeUrl(null)).toBe("");
    });
    it("redacts a path segment matched by a secret-named route param", () => {
        expect(logSafeUrl(`/api/v1/public/raise-deck/${SECRET}/file?dl=1`, "/api/v1/public/raise-deck/:token/file")).toBe(`/api/v1/public/raise-deck/${REDACTED}/file?dl=${REDACTED}`);
        expect(logSafeUrl(`/api/v1/booking/public/manage/${SECRET}`, "/api/v1/booking/public/manage/:token")).toBe(`/api/v1/booking/public/manage/${REDACTED}`);
    });
    it("keeps ordinary route params (ids) in the path", () => {
        expect(logSafeUrl("/api/v1/leads/123/notes", "/api/v1/leads/:id/notes")).toBe("/api/v1/leads/123/notes");
    });
    it("logs the route pattern when the path cannot be lined up with a secret-param pattern", () => {
        expect(logSafeUrl(`/api/v1/public/raise-deck/${SECRET}/`, "/api/v1/public/raise-deck/:token")).toBe("/api/v1/public/raise-deck/:token");
    });
    it("never lets the Unipile notify_url secret through", () => {
        const url = withWebhookSecret("/api/v1/linkedin-accounts/callback", { UNIPILE_WEBHOOK_SECRET: SECRET } as any);
        expect(url).toContain(encodeURIComponent(SECRET));
        expect(logSafeUrl(url)).not.toContain(SECRET);
    });
});

describe("logSafeRequestUrl and logSafeReqSerializer", () => {
    it("uses the matched route and survives a routeOptions getter that throws", () => {
        expect(logSafeRequestUrl({ url: `/api/v1/invitations/${SECRET}?x=1`, routeOptions: { url: "/api/v1/invitations/:token" } })).toBe(`/api/v1/invitations/${REDACTED}?x=${REDACTED}`);
        const throwing = { url: `/a?secret=${SECRET}`, get routeOptions() { throw new Error("no context"); } };
        expect(logSafeRequestUrl(throwing)).toBe(`/a?secret=${REDACTED}`);
    });
    it("keeps the same fields as Fastify's default serializer, for a Fastify request and a raw IncomingMessage", () => {
        const out = logSafeReqSerializer({ method: "POST", url: `/hook?secret=${SECRET}`, headers: { "accept-version": "1" }, hostname: "h", ip: "1.2.3.4", socket: { remotePort: 5 } });
        expect(out).toEqual({ method: "POST", url: `/hook?secret=${REDACTED}`, version: "1", hostname: "h", remoteAddress: "1.2.3.4", remotePort: 5 });
        expect(logSafeReqSerializer({ method: "GET", url: `/x?token=${SECRET}`, headers: {} }).url).toBe(`/x?token=${REDACTED}`);
    });
});

describe("verifyUnipileWebhookSecret", () => {
    it("logs the rejected URL without the secret", async () => {
        const warn = vi.fn();
        const reply: any = { code: vi.fn(() => reply), send: vi.fn(() => reply) };
        const prev = process.env.UNIPILE_WEBHOOK_SECRET;
        process.env.UNIPILE_WEBHOOK_SECRET = "the-right-one";
        try {
            await verifyUnipileWebhookSecret({ url: `/api/v1/webhooks/unipile?secret=${SECRET}`, headers: {}, query: { secret: SECRET }, log: { warn } }, reply);
        } finally {
            if (prev === undefined) delete process.env.UNIPILE_WEBHOOK_SECRET; else process.env.UNIPILE_WEBHOOK_SECRET = prev;
        }
        expect(reply.code).toHaveBeenCalledWith(401);
        expect(warn).toHaveBeenCalled();
        expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
    });
});

describe("a real Fastify server with the safe serializer and 404 handler", () => {
    async function serverWithCapturedLogs() {
        const lines: string[] = [];
        const app = Fastify({ logger: { level: "info", serializers: { req: logSafeReqSerializer }, stream: { write: (s: string) => { lines.push(s); } } } as any });
        installLogSafeNotFoundHandler(app);
        app.get("/api/v1/linkedin-accounts/callback", async () => ({ ok: true }));
        app.get("/api/v1/public/raise-deck/:token", async () => ({ ok: true }));
        await app.ready();
        return { app, lines };
    }

    it("logs method, path, query keys and status, never the query values or the path token", async () => {
        const { app, lines } = await serverWithCapturedLogs();
        const a = await app.inject({ method: "GET", url: `/api/v1/linkedin-accounts/callback?secret=${SECRET}&status=success` });
        const b = await app.inject({ method: "GET", url: `/api/v1/public/raise-deck/${SECRET}?dl=1` });
        expect(a.statusCode).toBe(200);
        expect(b.statusCode).toBe(200);
        const all = lines.join("");
        expect(all).not.toContain(SECRET);
        const incoming = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === "incoming request");
        expect(incoming.map((l) => l.req.url)).toEqual([
            `/api/v1/linkedin-accounts/callback?secret=${REDACTED}&status=${REDACTED}`,
            `/api/v1/public/raise-deck/${REDACTED}?dl=${REDACTED}`,
        ]);
        expect(incoming[0].req.method).toBe("GET");
        const completed = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === "request completed");
        expect(completed.length).toBe(2);
        expect(completed[0].res.statusCode).toBe(200);
        expect(typeof completed[0].responseTime).toBe("number");
        await app.close();
    });

    it("answers an unknown route like Fastify's built-in 404, and logs it without the query values", async () => {
        const { app, lines } = await serverWithCapturedLogs();
        const res = await app.inject({ method: "GET", url: `/nope?secret=${SECRET}` });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ message: `Route GET:/nope?secret=${SECRET} not found`, error: "Not Found", statusCode: 404 });
        expect(lines.join("")).not.toContain(SECRET);
        expect(lines.some((l) => JSON.parse(l).msg === `Route GET:/nope?secret=${REDACTED} not found`)).toBe(true);
        await app.close();
    });
});
