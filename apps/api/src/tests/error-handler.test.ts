import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("../services/ops-recorder.service.js", () => ({ captureError: mocks.capture }));

import rateLimit from "@fastify/rate-limit";
import { installErrorHandler, rateLimitErrorResponse } from "../plugins/error-handler.js";

let app: any;
beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null); app.decorateRequest("workspace", null);
    app.addHook("preHandler", async (request: any) => { if (request.headers["x-user"]) { request.auth = { userId: "u1" }; request.workspace = { id: "w1" }; } });
    installErrorHandler(app);
    app.get("/boom/:id", async () => { throw new Error("Lead 42 exploded"); });
    app.get("/bad-input", async () => { const e: any = new Error("name is required"); e.statusCode = 400; throw e; });
    app.get("/limited", async () => { const e: any = new Error("slow down"); e.statusCode = 429; throw e; });
    app.get("/limited-plain", async () => { const e: any = new Error(""); e.statusCode = 429; throw e; });
    app.get("/silent", async () => { throw new Error(""); });
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => mocks.capture.mockReset());

describe("the global error handler", () => {
    it("answers a server error with a string error, and groups it with the route pattern, the user, the workspace and the request id", async () => {
        const res = await app.inject({ method: "GET", url: "/boom/42?x=1", headers: { "x-user": "1" } });
        expect(res.statusCode).toBe(500);
        expect(res.json()).toEqual({ success: false, error: "Lead 42 exploded" });
        expect(typeof res.json().error).toBe("string");
        expect(mocks.capture).toHaveBeenCalledTimes(1);
        expect(mocks.capture.mock.calls[0][0]).toMatchObject({ source: "http", method: "GET", route: "/boom/:id", statusCode: 500, userId: "u1", workspaceId: "w1" });
        expect(mocks.capture.mock.calls[0][0].requestId).toBeTruthy();
    });
    it("does not group client errors, and passes their message and code through", async () => {
        const res = await app.inject({ method: "GET", url: "/bad-input" });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ success: false, error: "name is required" });
        expect(mocks.capture).not.toHaveBeenCalled();
    });
    it("answers a rate limit with a 429 and a message (it used to send nothing at all), and groups nothing", async () => {
        const res = await app.inject({ method: "GET", url: "/limited" });
        expect(res.statusCode).toBe(429);
        expect(res.json()).toEqual({ success: false, error: "slow down" });
        expect(mocks.capture).not.toHaveBeenCalled();
    });
    it("gives a rate limit without a message a sensible one", async () => {
        const res = await app.inject({ method: "GET", url: "/limited-plain" });
        expect(res.statusCode).toBe(429);
        expect(res.json().error).toMatch(/slow down/i);
    });
    it("gives a message even for an error that has none", async () => {
        expect((await app.inject({ method: "GET", url: "/silent" })).json().error).toBe("Internal server error");
    });
    it("a request without a signed-in user is grouped with no user", async () => {
        await app.inject({ method: "GET", url: "/boom/1" });
        expect(mocks.capture.mock.calls[0][0]).toMatchObject({ userId: null, workspaceId: null });
    });
});

describe("the real rate limiter with this error handling (this answered 500 'Internal server error' before the fix)", () => {
    it("answers the third request in a window of two with a 429, a message string and a Retry-After header, and groups no error", async () => {
        const limited = Fastify();
        limited.decorateRequest("auth", null); limited.decorateRequest("workspace", null);
        await limited.register(rateLimit, { global: true, max: 2, timeWindow: 60_000, errorResponseBuilder: rateLimitErrorResponse, });
        installErrorHandler(limited);
        limited.get("/x", async () => ({ ok: true }));
        await limited.ready();
        expect((await limited.inject({ method: "GET", url: "/x" })).statusCode).toBe(200);
        expect((await limited.inject({ method: "GET", url: "/x" })).statusCode).toBe(200);
        const res = await limited.inject({ method: "GET", url: "/x" });
        expect(res.statusCode).toBe(429);
        expect(res.json().success).toBe(false);
        expect(res.json().error).toMatch(/^Too many requests, please try again in /);
        expect(res.headers["retry-after"]).toBeTruthy();
        expect(mocks.capture).not.toHaveBeenCalled();
        await limited.close();
    });
    it("the error the builder makes carries status 429 and a readable message", () => {
        const e: any = rateLimitErrorResponse({}, { after: "1 minute" });
        expect(e).toBeInstanceOf(Error);
        expect(e.statusCode).toBe(429);
        expect(e.message).toBe("Too many requests, please try again in 1 minute.");
    });
});
