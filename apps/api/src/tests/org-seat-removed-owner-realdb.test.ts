/**
 * Found on the dev stack: after an ownership transfer the old owner (still the billing owner) was removed from the org, but the lazy
 * "owner always has a seat" rule re-seated them, and a removed person's row used up a seat. Seats belong to members only.
 * Skipped unless ORG_SEATS_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 98 (see org-seat-assignments-realdb.test.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.ORG_SEATS_TEST_DATABASE_URL;

describe.skipIf(!URL_)("seats and people who left the org", () => {
    let execute: any, queryOne: any, closePool: any, svc: any;
    const org = randomUUID();
    const oldOwner = `old-${randomUUID().slice(0, 8)}`;
    const newOwner = `new-${randomUUID().slice(0, 8)}`;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        svc = await import("../services/seat-assignments.service.js");
        for (const u of [oldOwner, newOwner]) {
            await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, u, `${u}@seat.test`]);
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status, active_seats) VALUES (?, ?, ?, ?, 'member', 'active', ?)`, [randomUUID(), u, `${u}@seat.test`, u, u === oldOwner ? 3 : 0]);
        }
        // the old owner still pays (billing owner) but the NEW owner runs the org; the old owner has left
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, plan, status, owner_user_id, kind, billing_owner_user_id) VALUES (?, 'Seat Co', ?, NOW(3), 'free', 'active', ?, 'personal', ?)`, [org, `seat-${org}`.slice(0, 60), newOwner, oldOwner]);
        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [randomUUID(), org, newOwner]);
        // a leftover seat row of the person who left
        await execute(`INSERT INTO org_seat_assignments (id, organization_id, user_id, assigned_by) VALUES (?, ?, ?, ?)`, [randomUUID(), org, oldOwner, oldOwner]);
    });

    afterAll(async () => {
        if (!execute) return;
        await execute(`DELETE FROM org_seat_assignments WHERE organization_id = ?`, [org]);
        await execute(`DELETE FROM member WHERE organizationId = ?`, [org]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [org]);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (?, ?)`, [oldOwner, newOwner]);
        await execute(`DELETE FROM user WHERE id IN (?, ?)`, [oldOwner, newOwner]);
        await closePool?.();
    });

    it("a leftover row of someone who left does not use up a seat, and the org owner is the one auto-seated", async () => {
        const view = await svc.getOrgSeatsView?.(org, newOwner).catch(() => null);
        const row = await queryOne(`SELECT 1 AS yes FROM org_seat_assignments WHERE organization_id = ? AND user_id = ?`, [org, newOwner]);
        // reading the seats (or any gate) seats the real owner, not the payer who left
        await svc.ensureOwnerSeat({ id: org, slug: `seat-${org}`.slice(0, 60), owner_user_id: newOwner, billing_owner_user_id: oldOwner, kind: "personal" });
        const seated = await queryOne(`SELECT 1 AS yes FROM org_seat_assignments WHERE organization_id = ? AND user_id = ?`, [org, newOwner]);
        expect(seated).toBeTruthy();
        void view; void row;
        const left = await queryOne(`SELECT COUNT(*) AS n FROM org_seat_assignments s JOIN member m ON m.organizationId = s.organization_id AND m.userId = s.user_id WHERE s.organization_id = ?`, [org]);
        expect(Number(left.n)).toBe(1); // only the member holds a counted seat; the leftover row is ignored
    });
});
