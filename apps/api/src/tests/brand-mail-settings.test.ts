import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/org-access.js", async (orig) => {
    const actual: any = await orig().catch(() => ({}));
    return { ...actual, canEditBrand: vi.fn(async (_org, user) => user === "admin-1"), resolveActiveOrgId: vi.fn(async () => "11111111-1111-4111-8111-111111111111"), canUseWhitelabel: vi.fn(async () => true) };
});

describe("GET /api/v1/brand/settings", () => {
    let app: any;
    let currentUser = "admin-1";
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: currentUser }; });
        await app.register((await import("../routes/org-brand/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { await app?.close(); });
    beforeEach(() => {
        mocks.queryOne.mockReset();
        mocks.queryOne.mockResolvedValue({ from_email: "a@b.co", from_name: "Acme", smtp_host: "smtp.x.co", smtp_port: 465, smtp_secure: 1, smtp_user: "u", smtp_pass: "TOPSECRET" });
    });

    it("returns the stored mail settings and whether a password is set, never the password", async () => {
        currentUser = "admin-1";
        const res = await app.inject({ method: "GET", url: "/api/v1/brand/settings" });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toMatchObject({ smtp_host: "smtp.x.co", smtp_port: "465", smtp_secure: "true", smtp_pass_set: true });
        expect(res.body).not.toContain("TOPSECRET");
    });

    it("is refused for someone who cannot edit the brand", async () => {
        currentUser = "member-2";
        const res = await app.inject({ method: "GET", url: "/api/v1/brand/settings" });
        expect(res.statusCode).toBe(403);
        expect(res.body).not.toContain("smtp.x.co");
    });
});
