/**
 * Found by the end-to-end run on the dev stack: the buyer's automatic seat was only created on the first read of the seats page. When the
 * first seat was handed to an invited member before any read, the member's row came first and the buyer was never seated.
 * Both the "is a seat free" check for an invitation and the acceptance hook now seat the buyer first.
 * Skipped unless ORG_SEATS_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 99.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.ORG_SEATS_TEST_DATABASE_URL;

describe.skipIf(!URL_)("the buyer is seated before the first member", () => {
    let execute: any, query: any, closePool: any, svc: any;
    const org = randomUUID();
    const buyer = `buy-${randomUUID().slice(0, 8)}`;
    const mate = `mate-${randomUUID().slice(0, 8)}`;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        svc = await import("../services/seat-assignments.service.js");
        for (const u of [buyer, mate]) {
            await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, u, `${u}@seat.test`]);
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status, active_seats) VALUES (?, ?, ?, ?, 'member', 'active', ?)`, [randomUUID(), u, `${u}@seat.test`, u, u === buyer ? 2 : 0]);
        }
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, owner_user_id, kind, billing_owner_user_id) VALUES (?, 'Buyer Co', ?, NOW(3), 'free', 'active', ?, 'personal', ?)`, [org, `buyer-${org}`.slice(0, 60), buyer, buyer]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [randomUUID(), org, buyer]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'member', ?, NOW(3), NOW(3))`, [randomUUID(), org, mate, buyer]);
    });

    afterAll(async () => {
        if (!execute) return;
        await execute(`DELETE FROM org_seat_assignments WHERE organization_id = ?`, [org]);
        await execute(`DELETE FROM member WHERE organizationId = ?`, [org]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [org]);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (?, ?)`, [buyer, mate]);
        await execute(`DELETE FROM user WHERE id IN (?, ?)`, [buyer, mate]);
        await closePool?.();
    });

    it("accepting an invitation that carries a seat seats the buyer first, then the member", async () => {
        // 2 seats bought, nobody has read the seats page yet, no assignment rows exist
        expect(await svc.seatHooksImpl.checkSeatAvailable(org)).toBe(true);
        await svc.seatHooksImpl.onMemberAccepted({ orgId: org, userId: mate, assignSeat: true });
        const rows = await query(`SELECT user_id, quantity FROM org_seat_assignments WHERE organization_id = ?`, [org]);
        const byUser = Object.fromEntries((rows as any[]).map((r) => [r.user_id, Number(r.quantity)]));
        expect(byUser[buyer]).toBe(1);
        expect(byUser[mate]).toBe(1);
        // both seats are now used, so another invitation with a seat is refused
        expect(await svc.seatHooksImpl.checkSeatAvailable(org)).toBe(false);
    });
});
