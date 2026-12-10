/**
 * Connect links (migration 199), the routes: the two public routes work without a session, the three member routes need one and the workspace,
 * and the service's refusals come back with their status and code. The service itself is tested on a real database in
 * linkedin-connect-invite-realdb.test.ts; the pure helpers at the end.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const svc = vi.hoisted(() => ({
    createInvite: vi.fn(), listInvites: vi.fn(), revokeInvite: vi.fn(), publicLookup: vi.fn(), startFromInvite: vi.fn(),
    markInviteConnected: vi.fn(), markInviteRefused: vi.fn(), handleUnipileWebhook: vi.fn(),
    canAccess: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }), applyUnipileAuthDomain: (u: string) => u }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: vi.fn(), userCanAccessWorkspace: svc.canAccess }));
vi.mock("../lib/posthog-capture.js", () => ({ captureLinkedInConnected: vi.fn(), captureLinkedInDisconnected: vi.fn() }));
vi.mock("../services/unipile-webhook.service.js", () => ({ handleUnipileWebhook: svc.handleUnipileWebhook }));
vi.mock("../services/linkedin-connect-invites.service.js", async () => {
    const real = await vi.importActual<any>("../services/linkedin-connect-invites.service.js");
    return { ...real, createInvite: svc.createInvite, listInvites: svc.listInvites, revokeInvite: svc.revokeInvite, publicLookup: svc.publicLookup, startFromInvite: svc.startFromInvite, markInviteConnected: svc.markInviteConnected, markInviteRefused: svc.markInviteRefused };
});

import linkedinAccountsRoutes from "../routes/linkedin-accounts/index.js";
import { InviteError, effectiveStatus, inviteIdFromLinkName, isTokenShape, refusalMessage, hashToken } from "../services/linkedin-connect-invites.service.js";

const TOKEN = "A".repeat(32);

describe("connect link routes", () => {
    let app: any;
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
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        for (const f of Object.values(svc)) f.mockReset();
        svc.canAccess.mockResolvedValue(true);
        delete process.env.UNIPILE_WEBHOOK_SECRET;
        delete process.env.UNIPILE_WEBHOOK_SECRET_REQUIRED;
    });

    // 2026-12-03, first live link: Unipile's notice came through POST /linkedin-accounts/callback (Path A), the account was connected,
    // but the link stayed "opened" because only the other webhook route marked it
    const invited = { account_id: "uni-new", name: "u-1|ws-1|invite:3f2b6c1e-8a1d-4c2e-9b7a-1234567890ab", status: "CREATION_SUCCESS" };
    it("Unipile's notice on the callback route marks the link connected after the account is connected", async () => {
        svc.handleUnipileWebhook.mockResolvedValue({});
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: invited });
        expect(res.statusCode).toBe(200);
        expect(svc.handleUnipileWebhook).toHaveBeenCalledWith(null, { action: "create_from_callback", account_id: "uni-new", user_id: "u-1", workspace_id: "ws-1" }, expect.anything());
        expect(svc.markInviteConnected).toHaveBeenCalledWith(invited.name, "uni-new", expect.anything());
    });
    it("a refused connection on the callback route marks the link refused", async () => {
        const { LinkedInIdentityClaimedError } = await import("../lib/linkedin-identity-claims.js");
        svc.handleUnipileWebhook.mockRejectedValue(new (LinkedInIdentityClaimedError as any)());
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: invited });
        expect(res.statusCode).toBe(200);
        expect(svc.markInviteRefused).toHaveBeenCalledWith(invited.name, "linkedin_identity_claimed", expect.anything());
        expect(svc.markInviteConnected).not.toHaveBeenCalled();
    });

    it("member routes need a session", async () => {
        for (const [method, url, payload] of [
            ["POST", "/api/v1/linkedin-accounts/connect-invites", { workspace_id: "ws-1" }],
            ["GET", "/api/v1/linkedin-accounts/connect-invites?workspace_id=ws-1", undefined],
            ["POST", "/api/v1/linkedin-accounts/connect-invites/i-1/revoke", { workspace_id: "ws-1" }],
        ] as const) {
            const res = await app.inject({ method, url, payload });
            expect(res.statusCode, url).toBe(401);
        }
        expect(svc.createInvite).not.toHaveBeenCalled();
    });

    it("a member makes a link for the workspace they are in", async () => {
        svc.createInvite.mockResolvedValue({ id: "i-1", url: "https://app.test/connect-linkedin/x", status: "pending" });
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-invites", headers: { "x-test-user": "u-1" }, payload: { workspace_id: "ws-1", label: "Priya", expires_in_hours: 24 } });
        expect(res.statusCode).toBe(200);
        expect(res.json().invite.url).toContain("/connect-linkedin/");
        expect(svc.createInvite).toHaveBeenCalledWith({ userId: "u-1", workspaceId: "ws-1", label: "Priya", expiresInHours: 24 });
    });

    it("someone outside the workspace cannot make, list or revoke its links", async () => {
        svc.canAccess.mockResolvedValue(false);
        const h = { "x-test-user": "u-2" };
        expect((await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-invites", headers: h, payload: { workspace_id: "ws-1" } })).statusCode).toBe(403);
        expect((await app.inject({ method: "GET", url: "/api/v1/linkedin-accounts/connect-invites?workspace_id=ws-1", headers: h })).statusCode).toBe(403);
        expect((await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-invites/i-1/revoke", headers: h, payload: { workspace_id: "ws-1" } })).statusCode).toBe(403);
        expect(svc.createInvite).not.toHaveBeenCalled();
        expect(svc.revokeInvite).not.toHaveBeenCalled();
    });

    it("an expiry other than 1, 3 or 7 days is refused", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-invites", headers: { "x-test-user": "u-1" }, payload: { workspace_id: "ws-1", expires_in_hours: 9999 } });
        expect(res.statusCode).toBe(400);
    });

    it("the seat refusal comes back with its status, code and message", async () => {
        svc.createInvite.mockRejectedValue(new InviteError(409, "seat_limit_reached", "All your seats are in use."));
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-invites", headers: { "x-test-user": "u-1" }, payload: { workspace_id: "ws-1" } });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toEqual({ code: "seat_limit_reached", message: "All your seats are in use." });
    });

    it("the public routes work without a session", async () => {
        svc.publicLookup.mockResolvedValue({ status: "pending", workspace_name: "Acme", invited_by: "Sam" });
        svc.startFromInvite.mockResolvedValue({ url: "https://unipile.test/hosted/abc" });
        const look = await app.inject({ method: "GET", url: `/api/v1/linkedin-connect/${TOKEN}` });
        expect(look.statusCode).toBe(200);
        expect(look.json()).toMatchObject({ success: true, status: "pending", workspace_name: "Acme" });
        expect(look.headers["cache-control"]).toBe("no-store");
        const start = await app.inject({ method: "POST", url: `/api/v1/linkedin-connect/${TOKEN}/start` });
        expect(start.statusCode).toBe(200);
        expect(start.json().url).toBe("https://unipile.test/hosted/abc");
    });

    it("public refusals keep their status and code (used link 410, unknown 404)", async () => {
        svc.startFromInvite.mockRejectedValue(new InviteError(410, "used", "This link has already been used."));
        const used = await app.inject({ method: "POST", url: `/api/v1/linkedin-connect/${TOKEN}/start` });
        expect(used.statusCode).toBe(410);
        expect(used.json().error.code).toBe("used");
        svc.publicLookup.mockRejectedValue(new InviteError(404, "not_found", "This link is not valid"));
        expect((await app.inject({ method: "GET", url: `/api/v1/linkedin-connect/${TOKEN}` })).statusCode).toBe(404);
    });
});

describe("connect link helpers", () => {
    it("reads the invite id only from a third 'invite:' segment of the Unipile link name", () => {
        const id = "3f2b6c1e-8a1d-4c2e-9b7a-1234567890ab";
        expect(inviteIdFromLinkName(`user-1|ws-1|invite:${id}`)).toBe(id);
        expect(inviteIdFromLinkName("user-1|ws-1")).toBeNull();
        expect(inviteIdFromLinkName("user-1|ws-1|invite:not-a-uuid")).toBeNull();
        expect(inviteIdFromLinkName(undefined)).toBeNull();
    });
    it("a pending or opened link past its expiry reads as expired; used, refused and revoked stay as they are", () => {
        const past = new Date(Date.now() - 1000), future = new Date(Date.now() + 3600_000);
        expect(effectiveStatus({ status: "pending", expires_at: past })).toBe("expired");
        expect(effectiveStatus({ status: "opened", expires_at: past })).toBe("expired");
        expect(effectiveStatus({ status: "pending", expires_at: future })).toBe("pending");
        expect(effectiveStatus({ status: "connected", expires_at: past })).toBe("connected");
        expect(effectiveStatus({ status: "revoked", expires_at: future })).toBe("revoked");
    });
    it("only well-formed tokens reach the database; the stored value is a SHA-256", () => {
        expect(isTokenShape(TOKEN)).toBe(true);
        expect(isTokenShape("short")).toBe(false);
        expect(isTokenShape("../../etc/passwd" + "x".repeat(20))).toBe(false);
        expect(hashToken(TOKEN)).toMatch(/^[0-9a-f]{64}$/);
    });
    it("refusal codes become the messages the connect flow already uses", () => {
        expect(refusalMessage("linkedin_identity_claimed")).toMatch(/different Plutomis account/);
        expect(refusalMessage("linkedin_in_other_workspace")).toMatch(/another of your workspaces/);
        expect(refusalMessage(null)).toBeNull();
    });
});
