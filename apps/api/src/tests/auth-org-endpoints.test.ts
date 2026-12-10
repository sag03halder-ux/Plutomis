/**
 * /api/auth/organization/*: Better Auth's own organization endpoints are refused (404) except the organization switcher (set-active),
 * whose reply is cut to id, name and slug. Every other /api/auth endpoint goes through unchanged.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ handler: vi.fn() }));
vi.mock("../auth/better-auth.js", () => ({ auth: { handler: mocks.handler } }));
vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));

import { organizationEndpointDecision, slimSetActiveBody } from "../routes/auth/index.js";

let app: any;
beforeAll(async () => {
    app = Fastify();
    app.decorate("authenticate", async () => undefined);
    app.decorate("posthog", { capture: vi.fn() });
    await app.register((await import("../routes/auth/index.js")).default);
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => {
    mocks.handler.mockReset();
    mocks.handler.mockImplementation(async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === "/api/auth/organization/set-active") {
            return new Response(JSON.stringify({ id: "org-1", name: "Acme", slug: "acme", smtpPass: "s3cret", customDomainVerificationToken: "tok", members: [{ email: "x@y.z" }] }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true, path }), { status: 200, headers: { "content-type": "application/json" } });
    });
});

const BLOCKED = [
    ["GET", "/api/auth/organization/get-full-organization?organizationId=shared"],
    ["GET", "/api/auth/organization/list-members"],
    ["GET", "/api/auth/organization/list-invitations"],
    ["GET", "/api/auth/organization/list"],
    ["POST", "/api/auth/organization/remove-member"],
    ["POST", "/api/auth/organization/update-member-role"],
    ["POST", "/api/auth/organization/invite-member"],
    ["POST", "/api/auth/organization/cancel-invitation"],
    ["POST", "/api/auth/organization/accept-invitation"],
    ["POST", "/api/auth/organization/update"],
    ["POST", "/api/auth/organization/delete"],
    ["POST", "/api/auth/organization/leave"],
    // spellings that reach the same endpoint
    ["GET", "/api/auth/Organization/list-members"],
    ["GET", "/api/auth/%6Frganization/list-members"],
    ["GET", "/api/auth/organization/list-members/"],
    ["GET", "/api/auth/organization//list-members"],
    ["GET", "/api/auth/organization/x/../list-members"],
    ["GET", "/api/auth/organization"],
] as const;

describe("Better Auth organization endpoints", () => {
    it("are refused with a 404 and never reach Better Auth", async () => {
        for (const [method, url] of BLOCKED) {
            const res = await app.inject({ method, url, payload: method === "POST" ? { memberIdOrEmail: "victim@x.io", organizationId: "shared", role: "member" } : undefined });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
        }
        expect(mocks.handler).not.toHaveBeenCalled();
    });

    it("set-active (the organization switcher) still works, and its reply no longer carries the organization row", async () => {
        const res = await app.inject({ method: "POST", url: "/api/auth/organization/set-active", payload: { organizationId: "org-1" } });
        expect(res.statusCode).toBe(200);
        expect(mocks.handler).toHaveBeenCalledTimes(1);
        expect(res.json()).toEqual({ id: "org-1", name: "Acme", slug: "acme" });
        expect(res.body).not.toContain("s3cret");
        expect(res.body).not.toContain("x@y.z");
    });

    it("the other auth endpoints are unchanged", async () => {
        for (const url of ["/api/auth/get-session", "/api/auth/sign-in/email", "/api/auth/list-accounts", "/api/auth/organizations-are-not-a-prefix"]) {
            mocks.handler.mockClear();
            const res = await app.inject({ method: url.includes("sign-in") ? "POST" : "GET", url, payload: url.includes("sign-in") ? { email: "a@b.c", password: "x" } : undefined });
            expect(res.statusCode, url).toBe(200);
            expect(mocks.handler, url).toHaveBeenCalledTimes(1);
        }
    });

    it("organizationEndpointDecision and slimSetActiveBody", () => {
        expect(organizationEndpointDecision("/api/auth/organization/set-active?x=1")).toBe("allow");
        expect(organizationEndpointDecision("/api/auth/organization/list-members")).toBe("block");
        expect(organizationEndpointDecision("/api/auth/session")).toBe("allow");
        expect(slimSetActiveBody(null)).toBe(null);
        expect(slimSetActiveBody("null")).toBe("null");
        expect(slimSetActiveBody('{"code":"FORBIDDEN"}')).toBe('{"code":"FORBIDDEN"}');
        expect(JSON.parse(slimSetActiveBody('{"id":"o","name":"N","slug":"s","smtpPass":"p"}')!)).toEqual({ id: "o", name: "N", slug: "s" });
    });
});
