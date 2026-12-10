/**
 * Real-database check of GET /api/v1/me (docs/org-subscriptions.md R7): an employee who was invited to an organization never gets a
 * workspace of their own created for them, while a person with no invitation and no workspace still gets the default one.
 * Skipped unless ORG_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 97 (see orgs-realdb.test.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// the GeoIP database package is not needed here (and is not installed in every checkout)
vi.mock("geoip-country", () => ({ default: { lookup: () => null } }));

const URL_ = process.env.ORG_TEST_DATABASE_URL;

describe.skipIf(!URL_)("/me and invited employees on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, app: any;
    const uid = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;
    const org = randomUUID();
    const inviter = uid("inviter");
    const employee = uid("employee");
    const direct = uid("direct");
    const ws = randomUUID();
    const users = [inviter, employee, direct];

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        const Fastify = (await import("fastify")).default;
        const meRoutes = (await import("../routes/me/index.js")).default;
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async () => {});
        app.addHook("preHandler", async (request: any) => {
            request.auth = { userId: request.headers["x-test-user"] };
        });
        await app.register(meRoutes);
        for (const u of users) {
            await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, `Person ${u}`, `${u}@me.test`]);
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status) VALUES (?, ?, ?, ?, 'member', 'inactive')`, [randomUUID(), u, `${u}@me.test`, `Person ${u}`]);
        }
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, app_name, owner_user_id, kind, billing_owner_user_id) VALUES (?, 'Me Co', ?, NOW(3), 'free', 'active', 'Plutomis', ?, 'personal', ?)`, [org, `org-${org}`, inviter, inviter]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [randomUUID(), org, inviter]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'member', ?, NOW(3), NOW(3))`, [randomUUID(), org, employee, inviter]);
        await execute(`INSERT INTO workspaces (id, name, owner_user_id, organization_id, is_default, created_at, updated_at) VALUES (?, 'Me Co Sales', ?, ?, 1, NOW(3), NOW(3))`, [ws, inviter, org]);
    });

    afterAll(async () => {
        if (!execute) return;
        const ph = users.map(() => "?").join(",");
        await execute(`DELETE FROM workspaces WHERE owner_user_id IN (${ph})`, users);
        await execute(`DELETE FROM member WHERE organizationId = ?`, [org]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [org]);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (${ph})`, users);
        await execute(`DELETE FROM user WHERE id IN (${ph})`, users);
        try { await execute(`DELETE FROM users WHERE id IN (${ph})`, users); } catch { /* legacy table may not exist */ }
        await closePool?.();
    });

    const me = (user: string) => app.inject({ method: "GET", url: "/api/v1/me", headers: { "x-test-user": user } });
    const owned = async (user: string) => ((await query(`SELECT id FROM workspaces WHERE owner_user_id = ?`, [user])) as any[]).length;

    it("an invited employee with no assigned workspace gets none created", async () => {
        const res = await me(employee);
        expect(res.statusCode).toBe(200);
        expect(await owned(employee)).toBe(0);
        // and a second call changes nothing
        await me(employee);
        expect(await owned(employee)).toBe(0);
    });

    it("a person with no organization (for example removed from an employer's org) gets a personal organization they own, with a workspace inside it", async () => {
        const res = await me(direct);
        expect(res.statusCode).toBe(200);
        expect(await owned(direct)).toBe(1);
        const m = (await query(`SELECT m.role, o.kind, o.plan, o.owner_user_id, o.billing_owner_user_id, w.organization_id AS ws_org, o.id AS org_id
                                  FROM member m JOIN organizations o ON o.id = m.organizationId JOIN workspaces w ON w.owner_user_id = m.userId
                                 WHERE m.userId = ?`, [direct])) as any[];
        expect(m).toHaveLength(1);
        expect(m[0]).toMatchObject({ role: "owner", kind: "personal", plan: "free", owner_user_id: direct, billing_owner_user_id: direct });
        expect(m[0].ws_org).toBe(m[0].org_id);
        // calling /me again creates nothing more
        await me(direct);
        expect(await owned(direct)).toBe(1);
        expect(((await query(`SELECT id FROM member WHERE userId = ?`, [direct])) as any[]).length).toBe(1);
        // clean up the org this call created (the file's afterAll only knows its own)
        await execute(`DELETE FROM member WHERE userId = ?`, [direct]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [m[0].org_id]);
        try { await execute(`DELETE FROM workspace_members WHERE user_id = ?`, [direct]); } catch { /* table may not exist */ }
    });

    it("the org owner who already has a workspace is untouched", async () => {
        expect((await me(inviter)).statusCode).toBe(200);
        expect(await owned(inviter)).toBe(1);
    });
});
