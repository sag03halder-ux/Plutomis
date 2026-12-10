/**
 * Wiring of the seat gate (services/seat-assignments.service.ts checkConnectAllowed): LinkedIn `POST /api/v1/linkedin-accounts/auth-link`
 * and email `POST /api/v1/email-accounts` refuse with the 409 body before anything is sent to Unipile or an SMTP server, the legacy
 * path is untouched, and saving an address that is already connected is not a new account. The gate's own rules are in
 * org-seat-assignments.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const g = vi.hoisted(() => ({
    verdict: { ok: true } as any,
    orgId: "org-a" as string | null,
    seen: [] as { user: string; org: string | null; kind: string }[],
    fetchCalls: 0,
    connectCalls: 0,
    existingEmail: false,
}));

vi.mock("../services/seat-assignments.service.js", () => ({
    checkConnectAllowed: vi.fn(async (user: string, org: string | null, kind: string) => {
        g.seen.push({ user, org, kind });
        return g.verdict;
    }),
    resolveWorkspaceOrgId: vi.fn(async () => g.orgId),
    isOverLimits: vi.fn(async () => false),
}));
vi.mock("@plutomis/db", () => ({
    execute: vi.fn(),
    query: vi.fn(async () => []),
    queryOne: vi.fn(async (sql: string) => (sql.includes("FROM email_accounts") && g.existingEmail ? { id: "existing" } : undefined)),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {}, userCanAccessWorkspace: async () => true }));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: () => {} }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.invalid" }), unipileFetch: vi.fn(), applyUnipileAuthDomain: (x: any) => x }));
vi.mock("../lib/webhook-secret.js", () => ({ isWebhookSecretValid: () => true, withWebhookSecret: (u: string) => u }));
vi.mock("../lib/posthog-capture.js", () => ({ captureLinkedInConnected: vi.fn(), captureLinkedInDisconnected: vi.fn(), captureEmailAccountConnected: vi.fn() }));
vi.mock("../services/connect-smtp-account.service.js", () => ({ connectSmtpAccount: vi.fn(async () => { g.connectCalls++; return { success: true, data: { id: "acc-1" } }; }) }));
vi.mock("../services/list-email-accounts.service.js", () => ({ listEmailAccounts: vi.fn() }));
vi.mock("../services/delete-email-account.service.js", () => ({ deleteEmailAccount: vi.fn() }));
vi.mock("../services/update-email-account-settings.service.js", () => ({ updateEmailAccountSettings: vi.fn() }));
vi.mock("../services/test-email-connection.service.js", () => ({ testEmailConnection: vi.fn() }));

import linkedinAccountsRoutes from "../routes/linkedin-accounts/index.js";
import emailAccountsRoutes from "../routes/email-accounts/index.js";

let app: any;
beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async () => {});
    app.decorate("db", {});
    app.addHook("onRequest", async (req: any) => {
        req.auth = { userId: "emp" };
    });
    await app.register(linkedinAccountsRoutes);
    await app.register(emailAccountsRoutes);
    await app.ready();
});
afterAll(async () => app?.close());

beforeEach(() => {
    g.verdict = { ok: true };
    g.orgId = "org-a";
    g.seen = [];
    g.fetchCalls = 0;
    g.connectCalls = 0;
    g.existingEmail = false;
    vi.stubGlobal("fetch", vi.fn(async () => {
        g.fetchCalls++;
        return new Response(JSON.stringify({ url: "https://hosted.invalid/link" }), { status: 200 });
    }));
});

const linkedin = () => app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/auth-link", payload: { workspace_id: WS } });
const emailBody = { workspace_id: WS, email: "a@b.com", smtp_host: "smtp.b.com", smtp_user: "a", smtp_pass: "p" };
const email = () => app.inject({ method: "POST", url: "/api/v1/email-accounts", payload: emailBody });
const refuse = (code: string, message: string) => ({ ok: false, status: 409, code, message });

describe("LinkedIn auth-link gate", () => {
    it.each([
        ["seat_required", "You do not have a seat. Ask an admin to assign you a seat."],
        ["seat_limit_reached", "Your seat includes 1 LinkedIn account and you have connected 1."],
        ["no_seats_available", "This organization has no seats yet. Ask Dana Owner to subscribe."],
    ])("refuses with 409 %s and sends nothing to Unipile", async (code, message) => {
        g.verdict = refuse(code, message);
        const r = await linkedin();
        expect(r.statusCode).toBe(409);
        expect(r.json()).toEqual({ success: false, error: { code, message } });
        expect(g.fetchCalls).toBe(0);
        expect(g.seen).toEqual([{ user: "emp", org: "org-a", kind: "linkedin" }]);
    });
    it("starts the hosted link when the gate allows", async () => {
        const r = await linkedin();
        expect(r.statusCode).not.toBe(409);
        expect(g.fetchCalls).toBe(1);
    });
    it("asks about the organization of the workspace, and a workspace without an organization is never blocked by the gate itself", async () => {
        g.orgId = null;
        await linkedin();
        expect(g.seen[0].org).toBeNull();
        expect(g.fetchCalls).toBe(1);
    });
});

describe("email account gate", () => {
    it("refuses a NEW email account with the 409 body and never calls the SMTP connector", async () => {
        g.verdict = refuse("seat_limit_reached", "Your seat includes 1 email account and you have connected 1.");
        const r = await email();
        expect(r.statusCode).toBe(409);
        expect(r.json().error).toEqual({ code: "seat_limit_reached", message: "Your seat includes 1 email account and you have connected 1." });
        expect(g.connectCalls).toBe(0);
        expect(g.seen).toEqual([{ user: "emp", org: "org-a", kind: "email" }]);
    });
    it("connects when the gate allows", async () => {
        const r = await email();
        expect(r.statusCode).toBe(201);
        expect(g.connectCalls).toBe(1);
    });
    it("saving an address that is already connected in the workspace is an update: the gate is not asked, the seat limit cannot block it", async () => {
        g.existingEmail = true;
        g.verdict = refuse("seat_limit_reached", "x");
        const r = await email();
        expect(r.statusCode).toBe(201);
        expect(g.seen).toEqual([]);
        expect(g.connectCalls).toBe(1);
    });
});
