/**
 * Found on the dev stack: a person removed from an organization could still open the workspaces of people they had invited,
 * because the legacy "workspaces owned by people I invited" rule matched member.invitedBy without checking the inviter still belongs
 * to the org. Skipped unless ORG_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 97 (see orgs-realdb.test.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.ORG_TEST_DATABASE_URL;

describe.skipIf(!URL_)("legacy invitee rule after the inviter leaves", () => {
    let execute: any, queryOne: any, closePool: any, LEGACY_ACCESS_SQL: string;
    const org = randomUUID();
    const inviter = `inv-${randomUUID().slice(0, 8)}`;
    const invitee = `ee-${randomUUID().slice(0, 8)}`;
    const ws = randomUUID();

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ LEGACY_ACCESS_SQL } = (await import("../lib/workspace-role.js")) as any);
        for (const u of [inviter, invitee]) {
            await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, u, `${u}@rm.test`]);
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status) VALUES (?, ?, ?, ?, 'member', 'inactive')`, [randomUUID(), u, `${u}@rm.test`, u]);
        }
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, owner_user_id, kind, billing_owner_user_id) VALUES (?, 'Rm Co', ?, NOW(3), 'free', 'active', ?, 'personal', ?)`, [org, `rm-${org}`.slice(0, 60), inviter, inviter]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'admin', NULL, NOW(3), NOW(3))`, [randomUUID(), org, inviter]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'admin', ?, NOW(3), NOW(3))`, [randomUUID(), org, invitee, inviter]);
        await execute(`INSERT INTO workspaces (id, name, owner_user_id, organization_id, is_default, created_at, updated_at) VALUES (?, 'Invitee Sales', ?, ?, 1, NOW(3), NOW(3))`, [ws, invitee, org]);
    });

    afterAll(async () => {
        if (!execute) return;
        await execute(`DELETE FROM workspaces WHERE id = ?`, [ws]);
        await execute(`DELETE FROM member WHERE organizationId = ?`, [org]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [org]);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (?, ?)`, [inviter, invitee]);
        await execute(`DELETE FROM user WHERE id IN (?, ?)`, [inviter, invitee]);
        await closePool?.();
    });

    const canOpen = async (user: string) => !!(await queryOne(LEGACY_ACCESS_SQL, [ws, user, user, ws, user]));

    it("the inviter can open their invitee's workspace while they are in the org, and not after they left", async () => {
        expect(await canOpen(inviter)).toBe(true);
        await execute(`DELETE FROM member WHERE organizationId = ? AND userId = ?`, [org, inviter]);
        expect(await canOpen(inviter)).toBe(false);
        expect(await canOpen(invitee)).toBe(true);
    });
});
