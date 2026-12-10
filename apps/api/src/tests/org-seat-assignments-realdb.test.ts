/**
 * Named seats on a real database: migration 98 (org_seat_assignments), the COLLATE rule on workspace/user joins, counts per person
 * and per organization for LinkedIn AND email accounts, assignment, orphaned accounts, reservations, the gates and the legacy
 * shared organization.
 *
 * Skipped unless ORG_SEATS_TEST_DATABASE_URL points at a throwaway MariaDB that has the schema applied plus migration 98
 * (see the PR description). It writes rows prefixed `rdb-`: never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.ORG_SEATS_TEST_DATABASE_URL;

describe.skipIf(!URL_)("named seats on a real database", () => {
    let execute: any, query: any, closePool: any;
    let svc: any;

    const ORG = "rdb-org-a", SHARED = "rdb-org-shared", W1 = "rdb-ws-1", W2 = "rdb-ws-2", WS = "rdb-ws-shared";
    const wipe = async () => {
        for (const t of ["linkedin_accounts", "email_accounts"]) await execute(`DELETE FROM ${t} WHERE id LIKE 'rdb-%'`);
        await execute(`DELETE FROM org_seat_assignments WHERE organization_id LIKE 'rdb-%'`);
        await execute(`DELETE FROM invitation WHERE id LIKE 'rdb-%'`);
        await execute(`DELETE FROM member WHERE id LIKE 'rdb-%'`);
        await execute(`DELETE FROM workspaces WHERE id LIKE 'rdb-%'`);
        await execute(`DELETE FROM organizations WHERE id LIKE 'rdb-%'`);
        await execute(`DELETE FROM user_profiles WHERE id LIKE 'rdb-%'`);
        await execute(`DELETE FROM \`user\` WHERE id LIKE 'rdb-%'`);
    };
    const li = (id: string, ws: string, user: string) =>
        // one LinkedIn person per row (migration 187 allows one row per person per workspace)
        execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name) VALUES (?, ?, ?, ?, ?, ?)`, [id, ws, id, `p-${id}`, user, `${user} li`]);
    const em = (id: string, ws: string, user: string) =>
        execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address) VALUES (?, ?, ?, 'n', 'smtp', ?)`, [id, ws, user, `${id}@x.com`]);
    const seat = (org: string, user: string) => execute(`INSERT INTO org_seat_assignments (id, organization_id, user_id, assigned_by) VALUES (UUID(), ?, ?, 'rdb-owner')`, [org, user]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        svc = await import("../services/seat-assignments.service.js");
        // invitation.assign_seat comes with migration 97 (API-1); the reservation test needs it here
        await execute(`ALTER TABLE invitation ADD COLUMN IF NOT EXISTS assign_seat TINYINT(1) NOT NULL DEFAULT 0`);
    });
    afterAll(async () => {
        await wipe();
        await closePool?.();
    });

    const seed = async (purchased = 3) => {
        await wipe();
        for (const [id, name] of [["rdb-owner", "Dana Owner"], ["rdb-admin", "Alex Admin"], ["rdb-emp", "Eli Emp"], ["rdb-emp2", "Una Emp"], ["rdb-sh", "Sam Shared"]]) {
            await execute(`INSERT INTO \`user\` (id, name, email) VALUES (?, ?, ?)`, [id, name, `${id}@example.com`]);
        }
        await execute(`INSERT INTO user_profiles (id, auth_user_id, active_seats, subscription_status) VALUES ('rdb-p-owner', 'rdb-owner', ?, 'active')`, [purchased]);
        await execute(`INSERT INTO user_profiles (id, auth_user_id, active_seats, subscription_status) VALUES ('rdb-p-sh', 'rdb-sh', 2, 'active')`);
        await execute(`INSERT INTO organizations (id, name, slug, createdAt, owner_user_id) VALUES (?, 'Acme', 'org-rdbaaaa', NOW(3), 'rdb-owner')`, [ORG]);
        await execute(`INSERT INTO organizations (id, name, slug, createdAt) VALUES (?, 'Shared', 'shared', NOW(3))`, [SHARED]);
        for (const [org, user, role] of [[ORG, "rdb-owner", "owner"], [ORG, "rdb-admin", "admin"], [ORG, "rdb-emp", "member"], [ORG, "rdb-emp2", "member"], [SHARED, "rdb-sh", "admin"]]) {
            await execute(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (CONCAT('rdb-m-', ?, '-', ?), ?, ?, ?, NOW(3))`, [org, user, org, user, role]);
        }
        await execute(`INSERT INTO workspaces (id, name, owner_user_id, organization_id) VALUES (?, 'Sales', 'rdb-owner', ?), (?, 'Support', 'rdb-owner', ?), (?, 'Shared ws', 'rdb-sh', ?)`, [W1, ORG, W2, ORG, WS, SHARED]);
    };

    it("migration 98 created the table with the unique key and COLLATE is needed on workspace joins", async () => {
        const [t] = await query(`SHOW CREATE TABLE org_seat_assignments`);
        assert.match(String(t["Create Table"]), /UNIQUE KEY `uq_org_seat_org_user` \(`organization_id`,`user_id`\)/);
        assert.match(String(t["Create Table"]), /utf8mb4_unicode_ci/);
        await seed();
        await li("rdb-l0", W1, "rdb-owner");
        // the trap this codebase warns about: without COLLATE the join fails on a stack where the two columns differ
        const [{ c1 }] = await query(`SELECT COUNT(*) AS c1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('workspaces','linkedin_accounts') AND COLUMN_NAME IN ('id','workspace_id') AND COLLATION_NAME = 'utf8mb4_general_ci'`);
        if (Number(c1) > 0) {
            await assert.rejects(() => query(`SELECT COUNT(*) FROM linkedin_accounts a JOIN workspaces w ON w.id = a.workspace_id`), /collation/i);
        }
        const s = await svc.getOrgSeats(ORG, "rdb-owner"); // works regardless: every join carries COLLATE
        assert.equal(s.my_seat.linkedin_used, 1);
    });

    it("owner auto-seat, counts per person and per kind across the org's workspaces, members and orphaned accounts", async () => {
        await seed(3);
        await li("rdb-l1", W1, "rdb-owner");
        await li("rdb-l2", W2, "rdb-emp"); // emp has no seat yet: orphaned
        await em("rdb-e1", W2, "rdb-emp");
        await li("rdb-l9", WS, "rdb-sh"); // another org: never counted here
        const admin = await svc.getOrgSeats(ORG, "rdb-admin");
        assert.deepEqual([admin.purchased, admin.assigned, admin.reserved, admin.available], [3, 1, 0, 2]);
        assert.equal(admin.can_assign, true);
        const emp = admin.members.find((m: any) => m.user_id === "rdb-emp");
        assert.deepEqual([emp.has_seat, emp.linkedin_accounts, emp.email_accounts], [false, 1, 1]);
        assert.deepEqual(admin.orphaned_accounts.map((a: any) => [a.kind, a.workspace_name]).sort(), [["email", "Support"], ["linkedin", "Support"]]);
        const me = await svc.getOrgSeats(ORG, "rdb-emp");
        assert.equal(me.members, undefined);
        assert.deepEqual(me.my_seat, { has_seat: false, seats: 0, linkedin_used: 1, email_used: 1, linkedin_limit: 0, email_limit: 0 });
        // assigning removes them from the orphaned list
        assert.equal((await svc.assignSeat(ORG, "rdb-emp", "rdb-admin")).ok, true);
        assert.equal((await svc.getOrgSeats(ORG, "rdb-admin")).orphaned_accounts.length, 0);
    });

    it("assign is idempotent under the unique key, refuses past purchased minus reserved, unassign keeps accounts", async () => {
        await seed(3);
        assert.equal((await svc.assignSeat(ORG, "rdb-emp", "rdb-admin")).already, false);
        assert.equal((await svc.assignSeat(ORG, "rdb-emp", "rdb-admin")).already, true);
        const [{ n }] = await query(`SELECT COUNT(*) AS n FROM org_seat_assignments WHERE organization_id = ?`, [ORG]);
        assert.equal(Number(n), 2); // owner (auto) + emp
        await execute(`INSERT INTO invitation (id, organizationId, email, expiresAt, inviterId, status, assign_seat) VALUES ('rdb-i1', ?, 'new@x.com', DATE_ADD(NOW(3), INTERVAL 7 DAY), 'rdb-owner', 'pending', 1)`, [ORG]);
        assert.equal(await svc.reservedSeats(ORG), 1);
        const full = await svc.assignSeat(ORG, "rdb-emp2", "rdb-admin");
        assert.equal(full.ok, false);
        assert.equal(full.code, "no_seats_available");
        await execute(`UPDATE invitation SET expiresAt = DATE_SUB(NOW(3), INTERVAL 1 DAY) WHERE id = 'rdb-i1'`); // expired: seat released
        assert.equal(await svc.reservedSeats(ORG), 0);
        assert.equal((await svc.assignSeat(ORG, "rdb-emp2", "rdb-admin")).ok, true);
        await li("rdb-l3", W1, "rdb-emp2");
        const u = await svc.unassignSeat(ORG, "rdb-emp2");
        assert.deepEqual([u.ok, u.orphaned], [true, 1]);
        const [{ k }] = await query(`SELECT COUNT(*) AS k FROM linkedin_accounts WHERE id = 'rdb-l3'`);
        assert.equal(Number(k), 1);
        assert.equal((await svc.assignSeat(ORG, "rdb-nobody", "rdb-admin")).code, "not_found");
    });

    it("the gates: seat required, 1 LinkedIn + 1 email per seat, per-kind safety net, member removal frees the seat", async () => {
        await seed(2);
        const emp: any = await svc.checkConnectAllowed("rdb-emp", ORG, "linkedin");
        assert.equal(emp.code, "seat_required");
        await svc.assignSeat(ORG, "rdb-emp", "rdb-admin"); // owner + emp = 2 of 2
        assert.equal((await svc.checkConnectAllowed("rdb-emp", ORG, "linkedin")).ok, true);
        await li("rdb-l4", W1, "rdb-emp");
        const atLimit: any = await svc.checkConnectAllowed("rdb-emp", ORG, "linkedin");
        assert.equal(atLimit.code, "seat_limit_reached");
        assert.equal(atLimit.message, "Your seat includes 1 LinkedIn account and you have connected 1.");
        assert.equal((await svc.checkConnectAllowed("rdb-emp", ORG, "email")).ok, true);
        await em("rdb-e2", W1, "rdb-emp");
        assert.equal((await svc.checkConnectAllowed("rdb-emp", ORG, "email") as any).message, "Your seat includes 1 email account and you have connected 1.");
        // safety net: owner may connect 1 LinkedIn (2 seats x 1 = 2 total, emp already has 1)
        assert.equal((await svc.checkConnectAllowed("rdb-owner", ORG, "linkedin")).ok, true);
        await li("rdb-l5", W2, "rdb-owner");
        // member removed: seat released, accounts stay and show as orphaned
        await svc.seatHooksImpl.onMemberRemoved({ orgId: ORG, userId: "rdb-emp" });
        const s = await svc.getOrgSeats(ORG, "rdb-owner");
        assert.equal(s.assigned, 1);
        assert.equal(s.orphaned_accounts.length, 2);
        assert.equal(await svc.isOverLimits("rdb-owner", ORG, "linkedin"), false);
    });

    it("quantity: the owner releases their seat and gives all 3 to one person; allowance, sum limit, tombstone and removal on a real database", async () => {
        await seed(3);
        await svc.getOrgSeats(ORG, "rdb-owner"); // the first read seats the owner (nobody held a seat yet)
        assert.equal(await svc.seatQuantity(ORG, "rdb-owner"), 1);
        const rel = await svc.unassignSeat(ORG, "rdb-owner"); // the owner releases their own seat: a quantity 0 row, never re-seated
        assert.equal(rel.ok, true);
        assert.equal(await svc.seatQuantity(ORG, "rdb-owner"), 0);
        await svc.getOrgSeats(ORG, "rdb-admin");
        await svc.checkConnectAllowed("rdb-emp", ORG, "linkedin");
        assert.equal(await svc.seatQuantity(ORG, "rdb-owner"), 0);
        const [{ rows0 }] = await query(`SELECT COUNT(*) AS rows0 FROM org_seat_assignments WHERE organization_id = ? AND user_id = 'rdb-owner' AND quantity = 0`, [ORG]);
        assert.equal(Number(rows0), 1);
        // all 3 seats to one person
        const three = await svc.assignSeat(ORG, "rdb-emp", "rdb-owner", 3);
        assert.deepEqual([three.ok, three.quantity], [true, 3]);
        const over = await svc.assignSeat(ORG, "rdb-emp2", "rdb-owner", 1);
        assert.deepEqual([over.ok, over.code], [false, "no_seats_available"]);
        const s = await svc.getOrgSeats(ORG, "rdb-emp");
        assert.deepEqual([s.purchased, s.assigned, s.available], [3, 3, 0]);
        assert.deepEqual(s.my_seat, { has_seat: true, seats: 3, linkedin_used: 0, email_used: 0, linkedin_limit: 3, email_limit: 3 });
        // the allowance is 3 per kind: three connected, then refused with the quantity in the message
        for (let i = 1; i <= 3; i++) {
            assert.deepEqual(await svc.checkConnectAllowed("rdb-emp", ORG, "linkedin"), { ok: true });
            await li(`rdb-q-l${i}`, W1, "rdb-emp");
            assert.deepEqual(await svc.checkConnectAllowed("rdb-emp", ORG, "email"), { ok: true });
            await em(`rdb-q-e${i}`, W1, "rdb-emp");
        }
        const refused = await svc.checkConnectAllowed("rdb-emp", ORG, "linkedin");
        assert.deepEqual([refused.ok, refused.code, refused.message], [false, "seat_limit_reached", "Your 3 seats include 3 LinkedIn accounts and you have connected 3."]);
        // the people table
        const admin = await svc.getOrgSeats(ORG, "rdb-admin");
        assert.deepEqual(admin.members.map((m: any) => [m.user_id.replace("rdb-", ""), m.seats, m.has_seat]), [["owner", 0, false], ["admin", 0, false], ["emp", 3, true], ["emp2", 0, false]]);
        // lowering the quantity, then removing the person frees everything; their accounts stay
        assert.equal((await svc.assignSeat(ORG, "rdb-emp", "rdb-owner", 1)).ok, true);
        assert.equal((await svc.getOrgSeats(ORG, "rdb-admin")).assigned, 1);
        await svc.seatHooksImpl.onMemberRemoved({ orgId: ORG, userId: "rdb-emp" });
        assert.equal(await svc.seatQuantity(ORG, "rdb-emp"), 0);
        const [{ kept }] = await query(`SELECT COUNT(*) AS kept FROM linkedin_accounts WHERE id LIKE 'rdb-q-l%'`);
        assert.equal(Number(kept), 3);
        // a leftover row of a person who is no longer a member does not use up a seat
        await execute(`INSERT INTO org_seat_assignments (id, organization_id, user_id, quantity, assigned_by) VALUES (UUID(), ?, 'rdb-ghost', 2, 'rdb-owner')`, [ORG]);
        assert.equal((await svc.getOrgSeats(ORG, "rdb-owner")).assigned, 0);
    });

    it("the legacy shared org keeps per-person numbers and is never newly blocked", async () => {
        await seed(3);
        await li("rdb-l6", WS, "rdb-sh");
        const s = await svc.getOrgSeats(SHARED, "rdb-sh");
        assert.deepEqual([s.scope, s.purchased, s.my_seat.linkedin_used, s.can_assign], ["legacy_shared", 2, 1, false]);
        const [{ n }] = await query(`SELECT COUNT(*) AS n FROM org_seat_assignments WHERE organization_id = ?`, [SHARED]);
        assert.equal(Number(n), 0);
        assert.equal((await svc.checkConnectAllowed("rdb-sh", SHARED, "linkedin")).ok, true);
        assert.equal(await svc.monitorLimitForWorkspace(WS), null);
        assert.equal(await svc.monitorLimitForWorkspace(W1), 3);
    });
});
