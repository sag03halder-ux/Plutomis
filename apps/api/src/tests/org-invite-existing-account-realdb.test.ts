/**
 * Found by the end-to-end run on the dev stack: every sign-up now gets a personal org, so someone who had signed up before being invited
 * to a team was refused ("already belongs to another organization"). An unused personal org is released instead; one with real data is not.
 * Skipped unless ORG_SEATS_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 99.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.ORG_SEATS_TEST_DATABASE_URL;

describe.skipIf(!URL_)("inviting someone who already has a personal org", () => {
    let execute: any, queryOne: any, closePool: any, org: any;
    const team = randomUUID();
    const boss = `boss-${randomUUID().slice(0, 8)}`;
    const fresh = `fresh-${randomUUID().slice(0, 8)}`;
    const busy = `busy-${randomUUID().slice(0, 8)}`;
    const freshOrg = randomUUID(), busyOrg = randomUUID(), freshWs = randomUUID(), busyWs = randomUUID();

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        org = await import("../services/org.service.js");
        for (const u of [boss, fresh, busy]) {
            await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, u, `${u}@inv.test`]);
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status, active_seats) VALUES (?, ?, ?, ?, 'member', 'inactive', 0)`, [randomUUID(), u, `${u}@inv.test`, u]);
        }
        const mk = async (id: string, owner: string, ws?: string) => {
            await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, owner_user_id, kind, billing_owner_user_id) VALUES (?, 'O', ?, NOW(3), 'free', 'active', ?, 'personal', ?)`, [id, `o-${id}`.slice(0, 60), owner, owner]);
            await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [randomUUID(), id, owner]);
            if (ws) await execute(`INSERT INTO workspaces (id, name, owner_user_id, organization_id, is_default) VALUES (?, 'W', ?, ?, 1)`, [ws, owner, id]);
        };
        await mk(team, boss);
        await mk(freshOrg, fresh, freshWs);
        await mk(busyOrg, busy, busyWs);
        // the busy person already runs a campaign
        await execute(`INSERT INTO campaigns (id, workspace_id, user_id, name, status) VALUES (?, ?, ?, 'Live', 'paused')`, [randomUUID(), busyWs, busy]).catch(async () => {
            await execute(`INSERT INTO leads (id, workspace_id, user_id) VALUES (?, ?, ?)`, [randomUUID(), busyWs, busy]);
        });
    });

    afterAll(async () => {
        if (!execute) return;
        for (const w of [freshWs, busyWs]) { await execute(`DELETE FROM campaigns WHERE workspace_id = ?`, [w]).catch(() => undefined); await execute(`DELETE FROM leads WHERE workspace_id = ?`, [w]).catch(() => undefined); }
        for (const o of [team, freshOrg, busyOrg]) { await execute(`DELETE FROM workspaces WHERE organization_id = ?`, [o]); await execute(`DELETE FROM member WHERE organizationId = ?`, [o]); await execute(`DELETE FROM organizations WHERE id = ?`, [o]); }
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (?, ?, ?)`, [boss, fresh, busy]);
        await execute(`DELETE FROM user WHERE id IN (?, ?, ?)`, [boss, fresh, busy]);
        await closePool?.();
    });

    it("an unused personal org does not block the invitation and is released on joining", async () => {
        expect(await org.userInAnotherOrg(fresh, team)).toBe(false);
        await org.releaseUnusedPersonalOrgs(fresh, team);
        expect(await queryOne(`SELECT id FROM organizations WHERE id = ?`, [freshOrg])).toBeFalsy();
        expect(await queryOne(`SELECT id FROM workspaces WHERE id = ?`, [freshWs])).toBeFalsy();
        expect(await queryOne(`SELECT id FROM member WHERE organizationId = ? AND userId = ?`, [freshOrg, fresh])).toBeFalsy();
    });

    it("a personal org with real data still blocks it and is left alone", async () => {
        expect(await org.userInAnotherOrg(busy, team)).toBe(true);
        await org.releaseUnusedPersonalOrgs(busy, team);
        expect(await queryOne(`SELECT id FROM organizations WHERE id = ?`, [busyOrg])).toBeTruthy();
    });

    it("an org that has bought seats is never released", async () => {
        await execute(`UPDATE user_profiles SET active_seats = 2, subscription_status = 'active' WHERE auth_user_id = ?`, [busy]);
        expect(await org.userInAnotherOrg(busy, team)).toBe(true);
    });
});
