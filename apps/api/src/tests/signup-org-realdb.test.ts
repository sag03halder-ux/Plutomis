/**
 * Real-database check of the post-signup hook (docs/org-subscriptions.md R1): with SHARED_DEFAULT_ORG_ID unset every signup becomes
 * its own organization (owner, billing owner, Plutomis branding, default workspace, workspace_members owner row); with it set the
 * legacy path still joins the shared org as admin. Skipped unless ORG_TEST_DATABASE_URL points at a throwaway MariaDB with
 * migrations through 97 (see orgs-realdb.test.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.ORG_TEST_DATABASE_URL;

vi.mock("@better-auth/expo", () => ({ expo: () => ({ id: "expo" }) }));
vi.stubEnv("POSTHOG_ENABLED", "false");
vi.stubEnv("POSTHOG_PROJECT_API_KEY", "");

describe.skipIf(!URL_)("signup hook on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, hook: any;
    const users: string[] = [];
    const sharedOrg = randomUUID();
    const uid = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;
    const signup = async (id: string, name: string) => {
        users.push(id);
        await hook({ id, email: `${id}@signup.test`, name, emailVerified: false });
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        const { auth } = await import("../auth/better-auth.js");
        hook = (auth as any).options.databaseHooks.user.create.after;
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, app_name, kind) VALUES (?, 'Plutomis', ?, NOW(3), 'free', 'active', 'Plutomis', 'shared')`, [sharedOrg, `shared-${sharedOrg.slice(0, 8)}`]);
    });

    afterAll(async () => {
        if (!execute) return;
        const ph = users.map(() => "?").join(",");
        const orgs = ((await query(`SELECT organizationId FROM member WHERE userId IN (${ph})`, users)) as any[]).map((r) => r.organizationId).filter((o) => o !== sharedOrg);
        const ws = ((await query(`SELECT id FROM workspaces WHERE owner_user_id IN (${ph})`, users)) as any[]).map((r) => r.id);
        if (ws.length) {
            await execute(`DELETE FROM workspace_members WHERE workspace_id IN (${ws.map(() => "?").join(",")})`, ws);
            await execute(`DELETE FROM workspaces WHERE id IN (${ws.map(() => "?").join(",")})`, ws);
        }
        await execute(`DELETE FROM member WHERE userId IN (${ph})`, users);
        if (orgs.length) await execute(`DELETE FROM organizations WHERE id IN (${orgs.map(() => "?").join(",")})`, orgs);
        await execute(`DELETE FROM organizations WHERE id = ?`, [sharedOrg]);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (${ph})`, users);
        await closePool?.();
    });

    it("with SHARED_DEFAULT_ORG_ID unset: a personal org, owner = billing owner, default workspace, owner row, Plutomis branding", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        const id = uid("solo");
        await signup(id, "Solo Founder");
        const member = await queryOne(`SELECT organizationId, role, invitedBy FROM member WHERE userId = ?`, [id]);
        expect(member).toMatchObject({ role: "owner", invitedBy: null });
        const org = await queryOne(`SELECT name, slug, kind, plan, status, app_name, owner_user_id, billing_owner_user_id FROM organizations WHERE id = ?`, [member.organizationId]);
        expect(org).toMatchObject({ name: "Solo Founder's Organization", kind: "personal", plan: "free", status: "active", app_name: "Plutomis", owner_user_id: id, billing_owner_user_id: id });
        expect(org.slug).toBe(`org-${id}`);
        const ws = await queryOne(`SELECT id, name, organization_id, is_default FROM workspaces WHERE owner_user_id = ?`, [id]);
        expect(ws).toMatchObject({ name: "Solo Founder's Workspace", organization_id: member.organizationId, is_default: 1 });
        expect(await queryOne(`SELECT role, source FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, [ws.id, id])).toEqual({ role: "owner", source: "org" });
        expect(await queryOne(`SELECT role, subscription_status FROM user_profiles WHERE auth_user_id = ?`, [id])).toEqual({ role: "member", subscription_status: "inactive" });
    });

    it("two signups are two separate organizations", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        const a = uid("two-a");
        const b = uid("two-b");
        await signup(a, "Alpha");
        await signup(b, "Beta");
        const oa = (await queryOne(`SELECT organizationId FROM member WHERE userId = ?`, [a])).organizationId;
        const ob = (await queryOne(`SELECT organizationId FROM member WHERE userId = ?`, [b])).organizationId;
        expect(oa).not.toBe(ob);
        expect(((await query(`SELECT userId FROM member WHERE organizationId = ?`, [oa])) as any[]).map((r) => r.userId)).toEqual([a]);
    });

    it("with SHARED_DEFAULT_ORG_ID set: the legacy path joins the shared org as admin, with a workspace row", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", sharedOrg);
        const id = uid("legacy");
        await signup(id, "Legacy Person");
        expect(await queryOne(`SELECT organizationId, role, invitedBy FROM member WHERE userId = ?`, [id])).toEqual({ organizationId: sharedOrg, role: "admin", invitedBy: null });
        const ws = await queryOne(`SELECT id, organization_id FROM workspaces WHERE owner_user_id = ?`, [id]);
        expect(ws.organization_id).toBe(sharedOrg);
        expect((await queryOne(`SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, [ws.id, id])).role).toBe("owner");
    });

    it("SHARED_DEFAULT_ORG_ID pointing at a missing org falls back to a personal org", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", randomUUID());
        const id = uid("fallback");
        await signup(id, "Fallback");
        const m = await queryOne(`SELECT organizationId, role FROM member WHERE userId = ?`, [id]);
        expect(m.role).toBe("owner");
        expect((await queryOne(`SELECT kind FROM organizations WHERE id = ?`, [m.organizationId])).kind).toBe("personal");
    });
});
