/**
 * Found by the end-to-end run on the dev stack: after an ownership transfer the payer (now an admin) lost billing, while the new owner
 * could start a second subscription. Billing belongs to the billing owner; the owner can take it over once the payer's subscription is over.
 * Skipped unless ORG_SEATS_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 99.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.ORG_SEATS_TEST_DATABASE_URL;

describe.skipIf(!URL_)("billing owner after an ownership transfer", () => {
    let execute: any, queryOne: any, closePool: any, org: any, access: any;
    const orgId = randomUUID();
    const payer = `pay-${randomUUID().slice(0, 8)}`;
    const boss = `boss-${randomUUID().slice(0, 8)}`;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        org = await import("../services/org.service.js");
        access = await import("../lib/org-access.js");
        for (const u of [payer, boss]) {
            await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, u, `${u}@bill.test`]);
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status, active_seats) VALUES (?, ?, ?, ?, 'member', ?, ?)`, [randomUUID(), u, `${u}@bill.test`, u, u === payer ? "active" : "inactive", u === payer ? 3 : 0]);
        }
        // already transferred: boss owns the org, payer is an admin and still the billing owner
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, owner_user_id, kind, billing_owner_user_id) VALUES (?, 'Bill Co', ?, NOW(3), 'free', 'active', ?, 'personal', ?)`, [orgId, `bill-${orgId}`.slice(0, 60), boss, payer]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [randomUUID(), orgId, boss]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'admin', ?, NOW(3), NOW(3))`, [randomUUID(), orgId, payer, boss]);
    });

    afterAll(async () => {
        if (!execute) return;
        await execute(`DELETE FROM member WHERE organizationId = ?`, [orgId]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [orgId]);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (?, ?)`, [payer, boss]);
        await execute(`DELETE FROM user WHERE id IN (?, ?)`, [payer, boss]);
        await closePool?.();
    });

    it("only the payer can manage billing, even as an admin", async () => {
        expect(await access.isBillingEligible(payer)).toBe(true);
        expect(await access.isBillingEligible(boss)).toBe(false);
        expect((await org.getOrgContext(payer)).permissions.can_manage_billing).toBe(true);
        expect((await org.getOrgContext(boss)).permissions.can_manage_billing).toBe(false);
    });

    it("the owner cannot take billing while the payer's subscription is active", async () => {
        const ctx = await org.getOrgContext(boss);
        await expect(org.claimBilling(ctx, boss)).rejects.toMatchObject({ status: 409, code: "billing_in_use" });
        const admin = await org.getOrgContext(payer);
        await expect(org.claimBilling(admin, payer)).rejects.toMatchObject({ status: 403 }); // an admin cannot take billing
    });

    it("only the owner may take billing, and only once the subscription has ended", async () => {
        await execute(`UPDATE user_profiles SET subscription_status = 'canceled', active_seats = 0 WHERE auth_user_id = ?`, [payer]);
        const ctx = await org.getOrgContext(boss);
        const r = await org.claimBilling(ctx, boss);
        expect(r.changed).toBe(true);
        const row = await queryOne(`SELECT billing_owner_user_id AS b FROM organizations WHERE id = ?`, [orgId]);
        expect(row.b).toBe(boss);
        expect(await access.isBillingEligible(boss)).toBe(true);
        expect(await access.isBillingEligible(payer)).toBe(false);
    });
});
