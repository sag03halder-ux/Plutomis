/**
 * The LinkedIn connect callback used to trust `user_id` / `workspace_id` from an unauthenticated body.
 *  - Browser path (`action: create_from_callback`): needs the session, and the session user must be the user named.
 *  - Unipile's own notification: when a webhook secret is configured the hosted link's notify_url carries it and it must match.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ handleUnipileWebhook: vi.fn() }));

vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: vi.fn(),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }),
    applyUnipileAuthDomain: (url: string) => url,
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: vi.fn(), userCanAccessWorkspace: vi.fn() }));
vi.mock("../lib/posthog-capture.js", () => ({ captureLinkedInConnected: vi.fn(), captureLinkedInDisconnected: vi.fn() }));
vi.mock("../services/unipile-webhook.service.js", () => ({ handleUnipileWebhook: mocks.handleUnipileWebhook }));

import linkedinAccountsRoutes from "../routes/linkedin-accounts/index.js";

const SECRET = "a-long-shared-secret";

describe("POST /api/v1/linkedin-accounts/callback", () => {
    let app: any;
    const saved = { s: process.env.UNIPILE_WEBHOOK_SECRET, r: process.env.UNIPILE_WEBHOOK_SECRET_REQUIRED };

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request: any, reply: any) => {
            const user = request.headers["x-test-user"];
            if (!user) return reply.code(401).send({ success: false, error: { code: "unauthorized" } });
            request.auth = { userId: user };
        });
        await app.register(linkedinAccountsRoutes);
        await app.ready();
    });
    afterAll(async () => {
        if (app) await app.close();
    });
    beforeEach(() => {
        mocks.handleUnipileWebhook.mockReset();
        mocks.handleUnipileWebhook.mockResolvedValue({});
        delete process.env.UNIPILE_WEBHOOK_SECRET;
        delete process.env.UNIPILE_WEBHOOK_SECRET_REQUIRED;
    });
    afterEach(() => {
        for (const [k, v] of [["UNIPILE_WEBHOOK_SECRET", saved.s], ["UNIPILE_WEBHOOK_SECRET_REQUIRED", saved.r]] as const) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    const browser = { action: "create_from_callback", account_id: "uni-1", user_id: "victim", workspace_id: "ws-1" };

    it("browser path: no session means 401 and no account is attached", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: browser });
        expect(res.statusCode).toBe(401);
        expect(mocks.handleUnipileWebhook).not.toHaveBeenCalled();
    });

    it("browser path: a signed-in user cannot claim another user's id", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: browser, headers: { "x-test-user": "attacker" } });
        expect(res.statusCode).toBe(403);
        expect(mocks.handleUnipileWebhook).not.toHaveBeenCalled();
    });

    it("browser path: the signed-in user named in the body can finish the connect", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: browser, headers: { "x-test-user": "victim" } });
        expect(res.statusCode).toBe(200);
        expect(mocks.handleUnipileWebhook).toHaveBeenCalledWith(null, browser, expect.anything());
    });

    const native = { account_id: "uni-1", name: "victim|ws-1", status: "CREATION_SUCCESS" };

    it("native notification: open while no secret is configured (deploying must not break connects)", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: native });
        expect(res.statusCode).toBe(200);
        expect(mocks.handleUnipileWebhook).toHaveBeenCalledTimes(1);
    });

    it("native notification: with a secret configured, a forged post is rejected and the right one passes", async () => {
        process.env.UNIPILE_WEBHOOK_SECRET = SECRET;
        const forged = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: native });
        expect(forged.statusCode).toBe(401);
        const wrong = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback?secret=nope", payload: native });
        expect(wrong.statusCode).toBe(401);
        expect(mocks.handleUnipileWebhook).not.toHaveBeenCalled();
        const ok = await app.inject({ method: "POST", url: `/api/v1/linkedin-accounts/callback?secret=${SECRET}`, payload: native });
        expect(ok.statusCode).toBe(200);
        expect(mocks.handleUnipileWebhook).toHaveBeenCalledWith(null, expect.objectContaining({ account_id: "uni-1", user_id: "victim", workspace_id: "ws-1" }), expect.anything());
    });

    it("native notification: required flag rejects it when no secret is set", async () => {
        process.env.UNIPILE_WEBHOOK_SECRET_REQUIRED = "true";
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: native });
        expect(res.statusCode).toBe(401);
        expect(mocks.handleUnipileWebhook).not.toHaveBeenCalled();
    });
});
