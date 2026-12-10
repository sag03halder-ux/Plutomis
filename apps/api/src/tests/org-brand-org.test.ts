/**
 * Branding belongs to the ORGANIZATION (org-subscriptions R9): host first, then the signed-in user's organization; never a workspace.
 * And no client can reach another organization's brand, mail or domain settings by passing its id, even with a global super_admin role
 * (the white label purchase used to hand that role to customers): only platform operators keep the cross-org bypass.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const OTHER = "11111111-1111-4111-8111-111111111111";
const MINE = "22222222-2222-4222-8222-222222222222";

const s = vi.hoisted(() => ({
    caller: "user-1",
    session: { user: { id: "user-1" } } as any,
    profiles: {} as Record<string, { role: string; platform_admin: number }>,
    anyFlagged: true,
    members: [] as { org: string; user: string; role: string }[],
    orgs: {} as Record<string, any>,
    byHost: {} as Record<string, any>,
    seenSql: [] as string[],
}));

vi.mock("@plutomis/db", () => ({
    execute: vi.fn(),
    query: vi.fn(async () => []),
    queryOne: vi.fn(async (raw: string, p: any[] = []) => {
        const sql = raw.replace(/\s+/g, " ");
        s.seenSql.push(sql);
        if (/workspaces/i.test(sql)) throw new Error("branding must never read workspaces: " + sql.slice(0, 60));
        if (sql.includes("SELECT 1 AS yes FROM user_profiles WHERE platform_admin = 1")) return s.anyFlagged ? { yes: 1 } : undefined;
        if (sql.includes("FROM user_profiles WHERE auth_user_id")) return s.profiles[p[0]];
        if (sql.includes("FROM member WHERE organizationId = ? AND userId = ?")) {
            const m = s.members.find((x) => x.org === p[0] && x.user === p[1]);
            return m ? { role: m.role, organizationId: m.org } : undefined;
        }
        if (sql.includes("WHERE custom_domain = ? AND domain_ssl_status = 'active'")) return s.byHost[p[0]];
        if (sql.includes("JOIN member m ON m.organizationId = o.id")) {
            const m = s.members.find((x) => x.user === p[0]);
            return m ? s.orgs[m.org] : undefined;
        }
        if (sql.includes("FROM organizations WHERE id")) return s.orgs[p[0]];
        return undefined;
    }),
}));
vi.mock("better-auth/node", () => ({ fromNodeHeaders: (h: any) => h }));
vi.mock("../auth/better-auth.js", () => ({ auth: { api: { getSession: async () => s.session } } }));

import { resetAdminAccessCache } from "../services/admin-access.service.js";
import { canManageOrg } from "../lib/org-access.js";
import orgBrandRoutes from "../routes/org-brand/index.js";

let app: any;
beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async () => {});
    app.addHook("preHandler", async (req: any) => {
        req.auth = { userId: s.caller };
    });
    await app.register(orgBrandRoutes);
    await app.ready();
});
afterAll(async () => app?.close());

beforeEach(() => {
    resetAdminAccessCache();
    s.caller = "user-1";
    s.session = { user: { id: "user-1" } };
    s.anyFlagged = true;
    s.seenSql = [];
    s.profiles = { "user-1": { role: "member", platform_admin: 0 } };
    s.orgs = {
        [MINE]: { id: MINE, name: "Mine", app_name: "Mine Brand", slug: "org-mine" },
        [OTHER]: { id: OTHER, name: "Other", app_name: "Other Brand", slug: "org-other" },
    };
    s.members = [{ org: MINE, user: "user-1", role: "owner" }];
    s.byHost = { "app.acme.example": { id: "acme", name: "Acme", app_name: "Acme Brand", custom_domain: "app.acme.example" } };
});

describe("GET /api/v1/brand", () => {
    it("a verified custom domain wins by host", async () => {
        const r = await app.inject({ method: "GET", url: "/api/v1/brand", headers: { "x-forwarded-host": "app.acme.example" } });
        expect(r.headers["x-brand-resolution"]).toBe("host");
        expect(r.json().data.app_name).toBe("Acme Brand");
    });
    it("otherwise the signed-in user's organization, whatever workspace is open (x-workspace-id is ignored, no workspace is read)", async () => {
        const r = await app.inject({ method: "GET", url: "/api/v1/brand", headers: { host: "app.plutomis.com", "x-workspace-id": "ws-in-some-other-org" } });
        expect(r.headers["x-brand-resolution"]).toBe("session");
        expect(r.json().data.app_name).toBe("Mine Brand");
        expect(s.seenSql.some((q) => /workspaces/i.test(q))).toBe(false);
    });
    it("an org member sees the org brand on a workspace whose organization differs or is NULL (the workspace is never consulted)", async () => {
        for (const ws of ["ws-other-org", "ws-null-org"]) {
            const r = await app.inject({ method: "GET", url: "/api/v1/brand", headers: { host: "app.plutomis.com", "x-workspace-id": ws } });
            expect(r.json().data.app_name).toBe("Mine Brand");
        }
    });
    it("no session and no host match: the fallback brand", async () => {
        s.session = null;
        const r = await app.inject({ method: "GET", url: "/api/v1/brand", headers: { host: "app.plutomis.com" } });
        expect(r.headers["x-brand-resolution"]).toBe("fallback");
    });
});

describe("no client can reach another organization's settings by passing its id", () => {
    const calls = (org: string) => [
        ["PUT brand", { method: "PUT", url: "/api/v1/brand", payload: { organization_id: org, app_name: "Hijacked" } }],
        ["GET settings", { method: "GET", url: `/api/v1/brand/settings?organization_id=${org}` }],
        ["POST verify-domain", { method: "POST", url: "/api/v1/brand/verify-domain", payload: { organization_id: org, custom_domain: "evil.example.com" } }],
        ["GET instructions", { method: "GET", url: `/api/v1/brand/custom-domain-instructions?organization_id=${org}` }],
    ] as const;

    it("a plain member of another org gets 403 on every handler", async () => {
        for (const [name, req] of calls(OTHER)) {
            const r = await app.inject(req as any);
            expect(r.statusCode, name).toBe(403);
        }
    });
    it("an admin of ANOTHER org is refused too", async () => {
        s.members.push({ org: "33333333-3333-4333-8333-333333333333", user: "user-1", role: "admin" });
        for (const [name, req] of calls(OTHER)) expect((await app.inject(req as any)).statusCode, name).toBe(403);
    });
    it("a global super_admin who is NOT a platform operator (the old white label grant) is refused when an operator exists", async () => {
        s.profiles["user-1"] = { role: "super_admin", platform_admin: 0 };
        s.anyFlagged = true;
        for (const [name, req] of calls(OTHER)) expect((await app.inject(req as any)).statusCode, name).toBe(403);
    });
    it("a platform operator keeps the bypass (the unknown org then answers 404, not 403)", async () => {
        s.profiles["user-1"] = { role: "super_admin", platform_admin: 1 };
        const r = await app.inject({ method: "GET", url: `/api/v1/brand/settings?organization_id=${OTHER}` });
        expect(r.statusCode).toBe(200);
    });
    it("bootstrap mode (nobody flagged yet) keeps the old rule so a fresh install is not locked out", async () => {
        s.profiles["user-1"] = { role: "super_admin", platform_admin: 0 };
        s.anyFlagged = false;
        expect(await canManageOrg(OTHER, "user-1")).toBe(true);
    });
    it("a member can still manage their OWN org", async () => {
        const r = await app.inject({ method: "GET", url: `/api/v1/brand/settings?organization_id=${MINE}` });
        expect(r.statusCode).toBe(200);
    });
});
