/**
 * Real-database checks for the organization model (docs/org-subscriptions.md): the /orgs/current routes for all three roles,
 * invitations (create, resend, revoke, expiry, accept), member changes, ownership transfer, last-owner rules, workspace creation and
 * listing, the legacy shared org staying private, and the seat hooks (with a fake implementation).
 *
 * Skipped unless ORG_TEST_DATABASE_URL points at a throwaway MariaDB that has the schema and migrations through 97 applied
 * (for example mysql://root:root_password@127.0.0.1:3307/orgapi1 on the review stack). It writes rows with random ids and removes
 * them at the end: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.ORG_TEST_DATABASE_URL;

const mailMock = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock("../lib/email.js", () => ({ sendEmail: mailMock.sendEmail }));

describe.skipIf(!URL_)("organizations on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let app: any;
    let svc: any, hooksMod: any, wsRole: any, invSvc: any;
    const created = { users: [] as string[], orgs: [] as string[], workspaces: [] as string[], invitations: [] as string[] };

    const uid = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;
    const calls = { accepted: [] as any[], removed: [] as any[] };
    const seat = { holders: new Set<string>(), reserved: 0, available: true };

    // ---- fixture ids
    const A = { org: randomUUID(), owner: uid("a-owner"), admin: uid("a-admin"), member: uid("a-member"), member2: uid("a-member2"), ws1: randomUUID(), ws2: randomUUID() };
    const B = { org: randomUUID(), owner: uid("b-owner"), ws: randomUUID() };
    const S = { org: randomUUID(), admin1: uid("s-admin1"), admin2: uid("s-admin2"), member: uid("s-member"), ws1: randomUUID(), ws2: randomUUID() };
    const emailOf = (id: string) => `${id}@org.test`;

    async function mkUser(id: string, name = id) {
        await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [id, name, emailOf(id)]);
        await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status) VALUES (?, ?, ?, ?, 'member', 'inactive')`, [randomUUID(), id, emailOf(id), name]);
        created.users.push(id);
    }
    async function mkOrg(id: string, name: string, slug: string, kind: string, owner: string | null) {
        await execute(
            `INSERT INTO organizations (id, name, slug, createdAt, plan, status, app_name, owner_user_id, kind, billing_owner_user_id) VALUES (?, ?, ?, NOW(3), 'free', 'active', 'Plutomis', ?, ?, ?)`,
            [id, name, slug, owner, kind, kind === "shared" ? null : owner],
        );
        created.orgs.push(id);
    }
    const mkMember = (org: string, user: string, role: string, invitedBy: string | null = null) =>
        execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NOW(3), NOW(3))`, [randomUUID(), org, user, role, invitedBy]);
    async function mkWs(id: string, name: string, owner: string, org: string | null) {
        await execute(`INSERT INTO workspaces (id, name, owner_user_id, organization_id, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NOW(3), NOW(3))`, [id, name, owner, org]);
        created.workspaces.push(id);
    }
    const mkWsMember = (ws: string, user: string, role: string, source = "org") =>
        execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE role = VALUES(role), source = VALUES(source)`, [ws, user, role, source]);

    const api = (user: string, method: string, url: string, payload?: any) => app.inject({ method, url, headers: { "x-test-user": user }, payload });
    const json = (res: any) => JSON.parse(res.body);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        svc = await import("../services/org.service.js");
        hooksMod = await import("../services/seat-hooks.js");
        wsRole = await import("../lib/workspace-role.js");
        invSvc = await import("../services/invitation.service.js");
        const Fastify = (await import("fastify")).default;
        const orgsRoutes = (await import("../routes/orgs/index.js")).default;
        const workspacesRoutes = (await import("../routes/workspaces/index.js")).default;
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async () => {});
        app.addHook("preHandler", async (request: any) => {
            request.auth = { userId: request.headers["x-test-user"] };
        });
        await app.register(orgsRoutes);
        await app.register(workspacesRoutes);

        // Org A: a personal org with an owner, an admin and two members, two workspaces
        for (const u of [A.owner, A.admin, A.member, A.member2, B.owner, S.admin1, S.admin2, S.member]) await mkUser(u);
        await mkOrg(A.org, "Acme", `org-${A.org}`, "personal", A.owner);
        await mkMember(A.org, A.owner, "owner");
        await mkMember(A.org, A.admin, "admin", A.owner);
        await mkMember(A.org, A.member, "member", A.owner);
        await mkMember(A.org, A.member2, "member", A.admin);
        await mkWs(A.ws1, "Acme Sales", A.owner, A.org);
        await mkWs(A.ws2, "Acme Support", A.owner, A.org);
        await mkWsMember(A.ws1, A.owner, "owner");
        await mkWsMember(A.ws2, A.owner, "owner");
        await mkWsMember(A.ws1, A.member, "member");
        await mkWsMember(A.ws2, A.member2, "member");
        // Org B: another customer
        await mkOrg(B.org, "Other Co", `org-${B.org}`, "personal", B.owner);
        await mkMember(B.org, B.owner, "owner");
        await mkWs(B.ws, "Other Sales", B.owner, B.org);
        await mkWsMember(B.ws, B.owner, "owner");
        // The legacy shared org: unrelated customers, all admins; one invited member
        await mkOrg(S.org, "Plutomis", "shared", "shared", null);
        await mkMember(S.org, S.admin1, "admin");
        await mkMember(S.org, S.admin2, "admin");
        await mkMember(S.org, S.member, "member", S.admin1);
        await mkWs(S.ws1, "S1 workspace", S.admin1, S.org);
        await mkWs(S.ws2, "S2 workspace", S.admin2, S.org);
    });

    afterAll(async () => {
        if (!execute) return;
        const orgIds = created.orgs;
        const wsIds = created.workspaces;
        const ph = (l: string[]) => l.map(() => "?").join(",");
        const extraWs = ((await query(`SELECT id FROM workspaces WHERE organization_id IN (${ph(orgIds)})`, orgIds)) as any[]).map((r) => r.id);
        const allWs = [...new Set([...wsIds, ...extraWs])];
        if (allWs.length) {
            await execute(`DELETE FROM linkedin_accounts WHERE workspace_id IN (${ph(allWs)})`, allWs);
            await execute(`DELETE FROM workspace_members WHERE workspace_id IN (${ph(allWs)})`, allWs);
            await execute(`DELETE FROM workspaces WHERE id IN (${ph(allWs)})`, allWs);
        }
        await execute(`DELETE FROM invitation WHERE organizationId IN (${ph(orgIds)})`, orgIds);
        await execute(`DELETE FROM member WHERE organizationId IN (${ph(orgIds)})`, orgIds);
        await execute(`DELETE FROM brand_audit_log WHERE organization_id IN (${ph(orgIds)})`, orgIds);
        await execute(`DELETE FROM organizations WHERE id IN (${ph(orgIds)})`, orgIds);
        await execute(`DELETE FROM session WHERE userId IN (${ph(created.users)})`, created.users);
        await execute(`DELETE FROM user_profiles WHERE auth_user_id IN (${ph(created.users)})`, created.users);
        await execute(`DELETE FROM user WHERE id IN (${ph(created.users)})`, created.users);
        await closePool?.();
    });

    beforeEach(() => {
        mailMock.sendEmail.mockReset();
        mailMock.sendEmail.mockResolvedValue({ success: true, messageId: "m1" });
        calls.accepted.length = 0;
        calls.removed.length = 0;
        seat.holders = new Set([A.owner, A.member]);
        seat.reserved = 0;
        seat.available = true;
        hooksMod.resetSeatHooks();
        hooksMod.setSeatHooks({
            seatFor: async (_o: string, u: string) => seat.holders.has(u),
            reservedSeats: async () => seat.reserved,
            checkSeatAvailable: async () => seat.available,
            onMemberAccepted: async (i: any) => { calls.accepted.push(i); },
            onMemberRemoved: async (i: any) => { calls.removed.push(i); },
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("GET /orgs/current", () => {
        it("describes the org, the caller's role and permissions for each role", async () => {
            const owner = json(await api(A.owner, "GET", "/api/v1/orgs/current")).data;
            expect(owner).toMatchObject({ id: A.org, kind: "personal", plan: "free", role: "owner", is_billing_owner: true });
            expect(owner.owner.user_id).toBe(A.owner);
            expect(owner.billing_owner.email).toBe(emailOf(A.owner));
            expect(owner.permissions).toMatchObject({ can_manage_billing: true, can_assign_seats: true, can_transfer_ownership: true });

            const admin = json(await api(A.admin, "GET", "/api/v1/orgs/current")).data;
            expect(admin).toMatchObject({ role: "admin", is_billing_owner: false });
            expect(admin.permissions).toMatchObject({ can_manage_members: true, can_create_workspace: true, can_manage_billing: false, can_assign_seats: true });

            const member = json(await api(A.member, "GET", "/api/v1/orgs/current")).data;
            expect(member.permissions).toEqual({ can_manage_members: false, can_manage_workspaces: false, can_create_workspace: false, can_manage_billing: false, can_manage_branding: false, can_transfer_ownership: false, can_assign_seats: false });
        });

        it("403 no_active_organization for a person in no org", async () => {
            const loner = uid("loner");
            await mkUser(loner);
            const res = await api(loner, "GET", "/api/v1/orgs/current");
            expect(res.statusCode).toBe(403);
            expect(json(res).error.code).toBe("no_active_organization");
        });

        it("the legacy shared org reports kind shared; its admins keep billing and cannot transfer ownership", async () => {
            const data = json(await api(S.admin1, "GET", "/api/v1/orgs/current")).data;
            expect(data.kind).toBe("shared");
            expect(data.permissions.can_manage_billing).toBe(true);
            expect(data.permissions.can_transfer_ownership).toBe(false);
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("GET /orgs/current/members", () => {
        it("lists everyone with their workspaces, seat and seat reservations", async () => {
            seat.reserved = 2;
            const res = await api(A.owner, "GET", "/api/v1/orgs/current/members");
            const { members, invitations, reserved_seats } = json(res).data;
            expect(members.map((m: any) => m.user_id)).toEqual([A.owner, A.admin, A.member, A.member2]);
            const byId = Object.fromEntries(members.map((m: any) => [m.user_id, m]));
            expect(byId[A.owner]).toMatchObject({ role: "owner", has_all_workspaces: true, has_seat: true });
            expect(byId[A.admin]).toMatchObject({ role: "admin", has_all_workspaces: true, has_seat: false });
            expect(byId[A.member]).toMatchObject({ role: "member", has_all_workspaces: false, workspace_ids: [A.ws1], has_seat: true });
            expect(byId[A.member2].workspace_ids).toEqual([A.ws2]);
            expect(byId[A.admin].workspace_ids.sort()).toEqual([A.ws1, A.ws2].sort());
            expect(Array.isArray(invitations)).toBe(true);
            expect(reserved_seats).toBe(2);
        });

        it("a member can read the list but sees no invitations", async () => {
            const email = `pending-${uid("x")}@org.test`;
            expect((await api(A.owner, "POST", "/api/v1/orgs/current/invitations", { email, role: "member", workspace_ids: [A.ws1] })).statusCode).toBe(201);
            const asMember = json(await api(A.member, "GET", "/api/v1/orgs/current/members")).data;
            expect(asMember.members.length).toBe(4);
            expect(asMember.invitations).toEqual([]);
            const asAdmin = json(await api(A.admin, "GET", "/api/v1/orgs/current/members")).data;
            expect(asAdmin.invitations.some((i: any) => i.email === email)).toBe(true);
        });

        it("the shared org keeps its privacy rule: an admin sees the people they invited and themselves, a member only themselves", async () => {
            const admin1 = json(await api(S.admin1, "GET", "/api/v1/orgs/current/members")).data.members.map((m: any) => m.user_id).sort();
            expect(admin1).toEqual([S.admin1, S.member].sort());
            const admin2 = json(await api(S.admin2, "GET", "/api/v1/orgs/current/members")).data.members.map((m: any) => m.user_id);
            expect(admin2).toEqual([S.admin2]);
            const member = json(await api(S.member, "GET", "/api/v1/orgs/current/members")).data.members.map((m: any) => m.user_id);
            expect(member).toEqual([S.member]);
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("invitations", () => {
        const post = (user: string, body: any) => api(user, "POST", "/api/v1/orgs/current/invitations", body);
        const fresh = () => `inv-${uid("e")}@org.test`;

        it("owner invites a member to a workspace: row, email, workspaces", async () => {
            const email = fresh();
            const res = await post(A.owner, { email: email.toUpperCase(), role: "member", name: "New Person", workspace_ids: [A.ws1] });
            expect(res.statusCode).toBe(201);
            const data = json(res).data;
            expect(data).toMatchObject({ email, role: "member", workspace_ids: [A.ws1], assign_seat: false, email_sent: true });
            expect(data.invite_url).toContain("/invite");
            const row = await queryOne(`SELECT role, status, inviterId, assigned_workspace_ids, assign_seat, name FROM invitation WHERE id = ?`, [data.invitation_id]);
            expect(row).toMatchObject({ role: "member", status: "pending", inviterId: A.owner, name: "New Person", assign_seat: 0 });
            expect(JSON.parse(row.assigned_workspace_ids)).toEqual([A.ws1]);
            expect(mailMock.sendEmail).toHaveBeenCalledTimes(1);
        });

        it("an admin invites members but not admins; a member invites nobody", async () => {
            expect((await post(A.admin, { email: fresh(), role: "member", workspace_ids: [A.ws1] })).statusCode).toBe(201);
            const adminInvitesAdmin = await post(A.admin, { email: fresh(), role: "admin", workspace_ids: [] });
            expect(adminInvitesAdmin.statusCode).toBe(403);
            expect((await post(A.member, { email: fresh(), role: "member", workspace_ids: [A.ws1] })).statusCode).toBe(403);
            expect((await post(A.owner, { email: fresh(), role: "admin", workspace_ids: [] })).statusCode).toBe(201);
        });

        it("a member invitation needs at least one workspace of this org (same answer for unknown and foreign ones)", async () => {
            const none = await post(A.owner, { email: fresh(), role: "member", workspace_ids: [] });
            expect(none.statusCode).toBe(400);
            expect(json(none).error.code).toBe("workspace_required");
            const foreign = await post(A.owner, { email: fresh(), role: "member", workspace_ids: [B.ws] });
            const unknown = await post(A.owner, { email: fresh(), role: "member", workspace_ids: [randomUUID()] });
            expect(foreign.statusCode).toBe(403);
            expect(unknown.statusCode).toBe(403);
            expect(json(foreign)).toEqual(json(unknown));
            expect(json(foreign).error.code).toBe("workspace_forbidden");
        });

        it("rejects an email that is already a member (409 already_member)", async () => {
            const res = await post(A.owner, { email: emailOf(A.member), role: "member", workspace_ids: [A.ws1] });
            expect(res.statusCode).toBe(409);
            expect(json(res).error.code).toBe("already_member");
        });

        it("R8: an email that belongs to another org gets 409 already_in_another_org, a person only in the shared org may be invited", async () => {
            const other = await post(A.owner, { email: emailOf(B.owner), role: "member", workspace_ids: [A.ws1] });
            expect(other.statusCode).toBe(409);
            expect(json(other).error.code).toBe("already_in_another_org");
            const sharedOnly = await post(A.owner, { email: emailOf(S.admin2), role: "member", workspace_ids: [A.ws1] });
            expect(sharedOnly.statusCode).toBe(201);
            expect(await svc.userInAnotherOrg(B.owner, A.org)).toBe(true);
            expect(await svc.userInAnotherOrg(S.admin2, A.org)).toBe(false);
        });

        it("re-inviting the same email replaces the earlier link", async () => {
            const email = fresh();
            const first = json(await post(A.owner, { email, role: "member", workspace_ids: [A.ws1] })).data;
            const second = json(await post(A.owner, { email, role: "member", workspace_ids: [A.ws2] })).data;
            const rows = (await query(`SELECT id, status FROM invitation WHERE organizationId = ? AND email = ?`, [A.org, email])) as any[];
            expect(rows.find((r) => r.id === first.invitation_id).status).toBe("canceled");
            expect(rows.find((r) => r.id === second.invitation_id).status).toBe("pending");
        });

        it("assign_seat reserves a seat: 409 no_seats_available when none is free, nothing is written; 201 when one is", async () => {
            seat.available = false;
            const email = fresh();
            const full = await post(A.owner, { email, role: "member", workspace_ids: [A.ws1], assign_seat: true });
            expect(full.statusCode).toBe(409);
            expect(json(full).error.code).toBe("no_seats_available");
            expect(await queryOne(`SELECT id FROM invitation WHERE organizationId = ? AND email = ?`, [A.org, email])).toBeNull();
            seat.available = true;
            const ok = await post(A.owner, { email, role: "member", workspace_ids: [A.ws1], assign_seat: true });
            expect(ok.statusCode).toBe(201);
            expect(json(ok).data.assign_seat).toBe(true);
            const row = await queryOne(`SELECT assign_seat FROM invitation WHERE id = ?`, [json(ok).data.invitation_id]);
            expect(row.assign_seat).toBe(1);
            // and the list says so
            const list = json(await api(A.owner, "GET", "/api/v1/orgs/current/members")).data.invitations;
            expect(list.find((i: any) => i.email === email).assign_seat).toBe(true);
        });

        it("resend gives a fresh link and expiry; an expired invitation is listed as expired and can be resent", async () => {
            const email = fresh();
            const made = json(await post(A.owner, { email, role: "member", workspace_ids: [A.ws1] })).data;
            const before = await queryOne(`SELECT legacy_token FROM invitation WHERE id = ?`, [made.invitation_id]);
            await execute(`UPDATE invitation SET expiresAt = DATE_SUB(NOW(3), INTERVAL 1 DAY) WHERE id = ?`, [made.invitation_id]);
            const listed = json(await api(A.owner, "GET", "/api/v1/orgs/current/members")).data.invitations.find((i: any) => i.id === made.invitation_id);
            expect(listed.status).toBe("expired");
            mailMock.sendEmail.mockClear();
            const res = await api(A.admin, "POST", `/api/v1/orgs/current/invitations/${made.invitation_id}/resend`);
            expect(res.statusCode).toBe(200);
            const after = await queryOne(`SELECT legacy_token, expiresAt, resent_at FROM invitation WHERE id = ?`, [made.invitation_id]);
            expect(after.legacy_token).not.toBe(before.legacy_token);
            expect(new Date(after.expiresAt).getTime()).toBeGreaterThan(Date.now());
            expect(after.resent_at).not.toBeNull();
            expect(mailMock.sendEmail).toHaveBeenCalledTimes(1);
        });

        it("an admin cannot resend or revoke an admin invitation; the owner can; unknown and foreign ids answer the same 404", async () => {
            const adminInvite = json(await post(A.owner, { email: fresh(), role: "admin", workspace_ids: [] })).data;
            expect((await api(A.admin, "POST", `/api/v1/orgs/current/invitations/${adminInvite.invitation_id}/resend`)).statusCode).toBe(403);
            expect((await api(A.admin, "DELETE", `/api/v1/orgs/current/invitations/${adminInvite.invitation_id}`)).statusCode).toBe(403);
            expect((await api(A.member, "POST", `/api/v1/orgs/current/invitations/${adminInvite.invitation_id}/resend`)).statusCode).toBe(403);
            expect((await api(A.owner, "DELETE", `/api/v1/orgs/current/invitations/${adminInvite.invitation_id}`)).statusCode).toBe(200);
            // revoked: gone from the pending list, a second revoke is a 404
            expect((await api(A.owner, "DELETE", `/api/v1/orgs/current/invitations/${adminInvite.invitation_id}`)).statusCode).toBe(404);
            const bInvite = json(await api(B.owner, "POST", "/api/v1/orgs/current/invitations", { email: fresh(), role: "member", workspace_ids: [B.ws] })).data;
            const foreign = await api(A.owner, "DELETE", `/api/v1/orgs/current/invitations/${bInvite.invitation_id}`);
            const unknown = await api(A.owner, "DELETE", `/api/v1/orgs/current/invitations/${randomUUID()}`);
            expect(foreign.statusCode).toBe(404);
            expect(json(foreign)).toEqual(json(unknown));
        });

        it("accepting: a member gets workspace_members rows, never a workspace of their own; an admin needs no rows; the seat hook is told", async () => {
            const newMember = uid("joiner");
            await mkUser(newMember);
            const ctx = { invitationId: randomUUID(), organizationId: A.org, email: emailOf(newMember), role: "member", inviterId: A.owner, assignedWorkspaceIds: [A.ws1, B.ws, randomUUID()], assignSeat: true };
            await invSvc.attachInvitedMember({ id: newMember, email: emailOf(newMember), name: "Joiner" }, ctx);
            expect(await queryOne(`SELECT role, invitedBy FROM member WHERE organizationId = ? AND userId = ?`, [A.org, newMember])).toMatchObject({ role: "member", invitedBy: A.owner });
            // only the workspace that really belongs to the inviting org
            const rows = (await query(`SELECT workspace_id, role, source FROM workspace_members WHERE user_id = ?`, [newMember])) as any[];
            expect(rows).toEqual([{ workspace_id: A.ws1, role: "member", source: "org" }]);
            expect(((await query(`SELECT id FROM workspaces WHERE owner_user_id = ?`, [newMember])) as any[]).length).toBe(0);
            expect(calls.accepted).toEqual([{ orgId: A.org, userId: newMember, assignSeat: true }]);

            const newAdmin = uid("joiner-admin");
            await mkUser(newAdmin);
            await invSvc.attachInvitedMember({ id: newAdmin, email: emailOf(newAdmin) }, { ...ctx, email: emailOf(newAdmin), role: "admin", assignSeat: false });
            expect(((await query(`SELECT 1 FROM workspace_members WHERE user_id = ?`, [newAdmin])) as any[]).length).toBe(0);
            expect(calls.accepted[1]).toEqual({ orgId: A.org, userId: newAdmin, assignSeat: false });
            // the new member opens the workspace through workspace_members alone
            expect((await wsRole.resolveWorkspaceAccess(newMember, A.ws1))?.role).toBe("member");
            expect(await wsRole.resolveWorkspaceAccess(newMember, A.ws2)).toBeNull();
        });

        it("a failing seat hook never breaks the accept", async () => {
            hooksMod.setSeatHooks({ onMemberAccepted: async () => { throw new Error("seat service down"); } });
            const u = uid("joiner-hook");
            await mkUser(u);
            await expect(invSvc.attachInvitedMember({ id: u, email: emailOf(u) }, { invitationId: randomUUID(), organizationId: A.org, email: emailOf(u), role: "member", inviterId: A.owner, assignedWorkspaceIds: [A.ws1], assignSeat: true })).resolves.toBeUndefined();
            expect(await queryOne(`SELECT id FROM member WHERE organizationId = ? AND userId = ?`, [A.org, u])).not.toBeNull();
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("PATCH /orgs/current/members/:userId", () => {
        const patch = (caller: string, target: string, body: any) => api(caller, "PATCH", `/api/v1/orgs/current/members/${target}`, body);
        let spare: string;
        beforeEach(async () => {
            spare = uid("spare");
            await mkUser(spare);
            await mkMember(A.org, spare, "member", A.owner);
        });

        it("only the owner changes roles; the owner role is never set here", async () => {
            const asAdmin = await patch(A.admin, spare, { role: "admin" });
            expect(asAdmin.statusCode).toBe(403);
            expect(json(asAdmin).error.code).toBe("role_change_owner_only");
            const promote = await patch(A.owner, spare, { role: "admin" });
            expect(promote.statusCode).toBe(200);
            expect(json(promote).data).toMatchObject({ user_id: spare, role: "admin", has_all_workspaces: true });
            const toOwner = await patch(A.owner, spare, { role: "owner" });
            expect(toOwner.statusCode).toBe(400);
            expect(json(toOwner).error.code).toBe("use_transfer_ownership");
            expect((await patch(A.owner, spare, { role: "member" })).statusCode).toBe(200);
        });

        it("nobody changes the owner; an admin cannot touch another admin", async () => {
            const res = await patch(A.admin, A.owner, { workspace_ids: [A.ws1] });
            expect(res.statusCode).toBe(403);
            expect(json(res).error.code).toBe("owner_protected");
            expect(json(await patch(A.owner, A.owner, { role: "member" })).error.code).toBe("owner_protected");
            await execute(`UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?`, [A.org, spare]);
            const res2 = await patch(A.admin, spare, { workspace_ids: [A.ws1] });
            expect(json(res2).error.code).toBe("admin_protected");
            expect(json(await patch(A.owner, A.admin, { workspace_ids: [A.ws1] })).error.code).toBe("implicit_access");
        });

        it("sets a member's workspaces exactly: rows added and removed in workspace_members, legacy list kept in step", async () => {
            const res = await patch(A.admin, spare, { workspace_ids: [A.ws1, A.ws2] });
            expect(res.statusCode).toBe(200);
            expect(json(res).data.workspace_ids.sort()).toEqual([A.ws1, A.ws2].sort());
            let rows = (await query(`SELECT workspace_id FROM workspace_members WHERE user_id = ? ORDER BY workspace_id`, [spare])) as any[];
            expect(rows.map((r) => r.workspace_id).sort()).toEqual([A.ws1, A.ws2].sort());
            const prof = await queryOne(`SELECT assigned_workspace_ids FROM user_profiles WHERE auth_user_id = ?`, [spare]);
            expect(JSON.parse(prof.assigned_workspace_ids).sort()).toEqual([A.ws1, A.ws2].sort());
            const only2 = await patch(A.admin, spare, { workspace_ids: [A.ws2] });
            expect(json(only2).data.workspace_ids).toEqual([A.ws2]);
            rows = (await query(`SELECT workspace_id FROM workspace_members WHERE user_id = ?`, [spare])) as any[];
            expect(rows.map((r) => r.workspace_id)).toEqual([A.ws2]);
            expect((await wsRole.resolveWorkspaceAccess(spare, A.ws1))).toBeNull();
            // an empty list removes every workspace
            expect(json(await patch(A.admin, spare, { workspace_ids: [] })).data.workspace_ids).toEqual([]);
        });

        it("refuses workspaces of another org (same answer as an unknown id), and members cannot change anyone", async () => {
            const foreign = await patch(A.owner, spare, { workspace_ids: [B.ws] });
            const unknown = await patch(A.owner, spare, { workspace_ids: [randomUUID()] });
            expect(foreign.statusCode).toBe(403);
            expect(json(foreign)).toEqual(json(unknown));
            expect((await patch(A.member, spare, { workspace_ids: [A.ws1] })).statusCode).toBe(403);
            expect((await patch(A.owner, spare, {})).statusCode).toBe(400);
        });

        it("an unknown user and a user of another org answer the same 404", async () => {
            const unknown = await patch(A.owner, uid("nobody"), { role: "admin" });
            const foreign = await patch(A.owner, B.owner, { role: "admin" });
            expect(unknown.statusCode).toBe(404);
            expect(json(foreign)).toEqual(json(unknown));
            expect(json(unknown).error.code).toBe("not_found");
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("DELETE /orgs/current/members/:userId", () => {
        const del = (caller: string, target: string) => api(caller, "DELETE", `/api/v1/orgs/current/members/${target}`);

        it("the owner cannot leave or be removed", async () => {
            const res = await del(A.owner, A.owner);
            expect(res.statusCode).toBe(403);
            expect(json(res).error.code).toBe("owner_cannot_leave");
            const byAdmin = await del(A.admin, A.owner);
            expect(json(byAdmin).error.code).toBe("owner_protected");
            expect(await queryOne(`SELECT id FROM member WHERE organizationId = ? AND userId = ?`, [A.org, A.owner])).not.toBeNull();
        });

        it("an admin removes a member: access goes, the workspace and accounts they worked in stay with the org, the seat is freed", async () => {
            const leaver = uid("leaver");
            await mkUser(leaver);
            await mkMember(A.org, leaver, "member", A.admin);
            const wsOwned = randomUUID();
            await mkWs(wsOwned, "Leaver's workspace", leaver, A.org);
            await mkWsMember(wsOwned, leaver, "owner");
            await mkWsMember(A.ws1, leaver, "member");
            await execute(`UPDATE user_profiles SET assigned_workspace_ids = ? WHERE auth_user_id = ?`, [JSON.stringify([A.ws1, wsOwned]), leaver]);
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name) VALUES (?, ?, ?, 'p', ?, 'Leaver Account')`, [randomUUID(), wsOwned, uid("acc"), leaver]);
            await execute(`INSERT INTO session (id, expiresAt, token, userId, activeOrganizationId) VALUES (?, DATE_ADD(NOW(), INTERVAL 1 DAY), ?, ?, ?)`, [uid("sess"), uid("tok"), leaver, A.org]);

            const res = await del(A.admin, leaver);
            expect(res.statusCode).toBe(200);
            expect(await queryOne(`SELECT id FROM member WHERE organizationId = ? AND userId = ?`, [A.org, leaver])).toBeNull();
            expect(((await query(`SELECT 1 FROM workspace_members WHERE user_id = ?`, [leaver])) as any[]).length).toBe(0);
            expect(JSON.parse((await queryOne(`SELECT assigned_workspace_ids FROM user_profiles WHERE auth_user_id = ?`, [leaver])).assigned_workspace_ids)).toEqual([]);
            // the workspace they owned now belongs to the org owner, with the account still in it
            expect((await queryOne(`SELECT owner_user_id FROM workspaces WHERE id = ?`, [wsOwned])).owner_user_id).toBe(A.owner);
            expect((await queryOne(`SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, [wsOwned, A.owner])).role).toBe("owner");
            expect(await queryOne(`SELECT id FROM linkedin_accounts WHERE workspace_id = ? AND account_name = 'Leaver Account'`, [wsOwned])).not.toBeNull();
            // and they can no longer open it
            expect(await wsRole.resolveWorkspaceAccess(leaver, wsOwned)).toBeNull();
            expect(await wsRole.resolveWorkspaceAccess(leaver, A.ws1)).toBeNull();
            expect((await queryOne(`SELECT activeOrganizationId FROM session WHERE userId = ?`, [leaver])).activeOrganizationId).toBeNull();
            expect(json(await api(leaver, "GET", "/api/v1/orgs/current")).error.code).toBe("no_active_organization");
            expect(calls.removed).toEqual([{ orgId: A.org, userId: leaver }]);
        });

        it("an admin cannot remove another admin; the owner can; a member may leave on their own", async () => {
            const admin2 = uid("admin2");
            await mkUser(admin2);
            await mkMember(A.org, admin2, "admin", A.owner);
            const refused = await del(A.admin, admin2);
            expect(refused.statusCode).toBe(403);
            expect(json(refused).error.code).toBe("admin_protected");
            expect((await del(A.owner, admin2)).statusCode).toBe(200);
            const m = uid("selfleave");
            await mkUser(m);
            await mkMember(A.org, m, "member", A.owner);
            expect((await del(m, m)).statusCode).toBe(200);
            expect((await del(A.member, A.member2)).statusCode).toBe(403);
        });

        it("an unknown user and one of another org answer the same 404", async () => {
            const unknown = await del(A.owner, uid("nobody"));
            const foreign = await del(A.owner, B.owner);
            expect(unknown.statusCode).toBe(404);
            expect(json(foreign)).toEqual(json(unknown));
        });

        it("a failing seat hook never blocks a removal", async () => {
            hooksMod.setSeatHooks({ onMemberRemoved: async () => { throw new Error("boom"); } });
            const m = uid("hookleave");
            await mkUser(m);
            await mkMember(A.org, m, "member", A.owner);
            expect((await del(A.owner, m)).statusCode).toBe(200);
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("POST /orgs/current/transfer-ownership", () => {
        const transfer = (caller: string, body: any) => api(caller, "POST", "/api/v1/orgs/current/transfer-ownership", body);
        // a private org so the swap does not disturb the other tests
        const T = { org: randomUUID(), owner: uid("t-owner"), admin: uid("t-admin"), member: uid("t-member") };
        beforeAll(async () => {
            for (const u of [T.owner, T.admin, T.member]) await mkUser(u);
            await mkOrg(T.org, "Transfer Co", `org-${T.org}`, "personal", T.owner);
            await mkMember(T.org, T.owner, "owner");
            await mkMember(T.org, T.admin, "admin", T.owner);
            await mkMember(T.org, T.member, "member", T.owner);
        });

        it("needs the owner, a member as target and the target's email typed exactly", async () => {
            expect((await transfer(T.admin, { user_id: T.member, confirm_email: emailOf(T.member) })).statusCode).toBe(403);
            expect((await transfer(T.owner, { user_id: T.owner, confirm_email: emailOf(T.owner) })).statusCode).toBe(400);
            const wrong = await transfer(T.owner, { user_id: T.admin, confirm_email: "someone@else.test" });
            expect(wrong.statusCode).toBe(400);
            expect(json(wrong).error.code).toBe("confirm_email_mismatch");
            const stranger = await transfer(T.owner, { user_id: B.owner, confirm_email: emailOf(B.owner) });
            expect(stranger.statusCode).toBe(404);
            expect((await queryOne(`SELECT owner_user_id FROM organizations WHERE id = ?`, [T.org])).owner_user_id).toBe(T.owner);
        });

        it("swaps owner and admin, keeps the billing owner, and the old owner can no longer transfer", async () => {
            const res = await transfer(T.owner, { user_id: T.admin, confirm_email: emailOf(T.admin).toUpperCase() });
            expect(res.statusCode).toBe(200);
            const data = json(res).data;
            expect(data.owner.user_id).toBe(T.admin);
            expect(data.billing_owner_unchanged).toBe(true);
            expect(data.billing_owner.user_id).toBe(T.owner);
            const roles = Object.fromEntries(((await query(`SELECT userId, role FROM member WHERE organizationId = ?`, [T.org])) as any[]).map((r) => [r.userId, r.role]));
            expect(roles).toEqual({ [T.admin]: "owner", [T.owner]: "admin", [T.member]: "member" });
            const org = await queryOne(`SELECT owner_user_id, billing_owner_user_id FROM organizations WHERE id = ?`, [T.org]);
            expect(org).toEqual({ owner_user_id: T.admin, billing_owner_user_id: T.owner });
            expect((await transfer(T.owner, { user_id: T.member, confirm_email: emailOf(T.member) })).statusCode).toBe(403);
            const view = json(await api(T.admin, "GET", "/api/v1/orgs/current")).data;
            expect(view.owner.user_id).toBe(T.admin);
            expect(view.is_billing_owner).toBe(false);
            expect(view.permissions.can_transfer_ownership).toBe(true);
        });

        it("the shared org has no single owner to transfer", async () => {
            const res = await transfer(S.admin1, { user_id: S.member, confirm_email: emailOf(S.member) });
            expect(res.statusCode).toBe(403);
            expect(json(res).error.code).toBe("not_supported");
        });
    });

    // ------------------------------------------------------------------------------------------------------------------
    describe("workspaces", () => {
        it("a member cannot create a workspace; nothing is written", async () => {
            const before = ((await query(`SELECT id FROM workspaces WHERE owner_user_id = ?`, [A.member])) as any[]).length;
            const res = await api(A.member, "POST", "/api/v1/workspaces", { name: "Mine" });
            expect(res.statusCode).toBe(403);
            expect(json(res).error.code).toBe("workspace_create_forbidden");
            expect(((await query(`SELECT id FROM workspaces WHERE owner_user_id = ?`, [A.member])) as any[]).length).toBe(before);
        });

        it("an admin creates a workspace inside the org with an owner row; the owner too", async () => {
            const res = await api(A.admin, "POST", "/api/v1/workspaces", { name: "Admin made" });
            expect(res.statusCode).toBe(201);
            const ws = json(res).data;
            created.workspaces.push(ws.id);
            expect(ws.organization_id).toBe(A.org);
            expect((await queryOne(`SELECT role, source FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, [ws.id, A.admin])).role).toBe("owner");
            const res2 = await api(A.owner, "POST", "/api/v1/workspaces", { name: "Owner made" });
            expect(res2.statusCode).toBe(201);
            created.workspaces.push(json(res2).data.id);
            expect(json(res2).data.organization_id).toBe(A.org);
        });

        it("a person who belongs to no org keeps the old behaviour (a loose workspace), so nobody is locked out", async () => {
            const loner = uid("loose");
            await mkUser(loner);
            const res = await api(loner, "POST", "/api/v1/workspaces", { name: "Loose" });
            expect(res.statusCode).toBe(201);
            created.workspaces.push(json(res).data.id);
            expect(json(res).data.organization_id).toBeNull();
        });

        it("the legacy shared org's admins can still create (they are admins there); its members cannot", async () => {
            const ok = await api(S.admin1, "POST", "/api/v1/workspaces", { name: "S1 second" });
            expect(ok.statusCode).toBe(201);
            created.workspaces.push(json(ok).data.id);
            expect(json(ok).data.organization_id).toBe(S.org);
            expect((await api(S.member, "POST", "/api/v1/workspaces", { name: "nope" })).statusCode).toBe(403);
        });

        it("GET /workspaces: a member sees only assigned workspaces, an org admin sees every workspace of the org, nobody sees another org's", async () => {
            const names = async (u: string) => (json(await api(u, "GET", "/api/v1/workspaces")).data as any[]).map((w) => w.id);
            const member = await names(A.member);
            expect(member).toContain(A.ws1);
            expect(member).not.toContain(A.ws2);
            expect(member).not.toContain(B.ws);
            const admin = await names(A.admin);
            expect(admin).toEqual(expect.arrayContaining([A.ws1, A.ws2]));
            expect(admin).not.toContain(B.ws);
            expect(await names(B.owner)).not.toContain(A.ws1);
        });

        it("the shared org's admins do NOT get each other's workspaces through the org-admin rule", async () => {
            const ids = async (u: string) => (json(await api(u, "GET", "/api/v1/workspaces")).data as any[]).map((w) => w.id);
            const one = await ids(S.admin1);
            expect(one).toContain(S.ws1);
            expect(one).not.toContain(S.ws2);
            expect(await wsRole.resolveWorkspaceAccess(S.admin1, S.ws2)).toBeNull();
            expect(await wsRole.resolveWorkspaceAccess(S.admin2, S.ws1)).toBeNull();
        });

        it("GET /workspaces/:id follows the same rules: org admin yes, assigned member yes, unassigned member no, shared-org neighbour no", async () => {
            expect((await api(A.admin, "GET", `/api/v1/workspaces/${A.ws2}`)).statusCode).toBe(200);
            expect((await api(A.member, "GET", `/api/v1/workspaces/${A.ws1}`)).statusCode).toBe(200);
            const hidden = await api(A.member, "GET", `/api/v1/workspaces/${A.ws2}`);
            expect(hidden.statusCode).toBe(404);
            const foreign = await api(A.admin, "GET", `/api/v1/workspaces/${B.ws}`);
            expect(json(foreign)).toEqual(json(hidden));
            expect((await api(S.admin1, "GET", `/api/v1/workspaces/${S.ws2}`)).statusCode).toBe(404);
            expect((await api(S.admin1, "GET", `/api/v1/workspaces/${S.ws1}`)).statusCode).toBe(200);
        });

        it("workspace access: org owner and admin open every workspace of the org implicitly, a member only the assigned ones", async () => {
            expect((await wsRole.resolveWorkspaceAccess(A.admin, A.ws2))?.role).toBe("admin");
            expect((await wsRole.resolveWorkspaceAccess(A.owner, A.ws2))?.role).toBe("owner");
            expect((await wsRole.resolveWorkspaceAccess(A.member, A.ws1))?.role).toBe("member");
            expect(await wsRole.resolveWorkspaceAccess(A.member, A.ws2)).toBeNull();
            expect(await wsRole.resolveWorkspaceAccess(A.admin, B.ws)).toBeNull();
            expect(await wsRole.resolveWorkspaceAccess(B.owner, A.ws1)).toBeNull();
        });
    });
});
