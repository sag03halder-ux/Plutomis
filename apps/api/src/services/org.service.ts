/**
 * Organization service (docs/org-subscriptions.md): the current org and the caller's role in it, the people in it, invitations,
 * ownership transfer and workspace creation. Routes (routes/orgs, routes/workspaces) stay thin; every rule lives here or in
 * lib/org-permissions.ts.
 *
 * Rules implemented: R2 (owner bills, admins do not), R3 (owner cannot leave, transfer is explicit), R6 (only owner and admin
 * create workspaces), R7 (a member invitation needs a workspace; accepting never creates one), R8 (one org per person, except
 * people who are only in the legacy shared org), R10 (workspace_members is where access is written).
 *
 * The legacy shared org (kind 'shared') keeps its old privacy rule on the people list: an admin sees only the people they
 * invited, a member sees only themselves, because that org holds unrelated customers.
 */
import { randomUUID } from "node:crypto";
import { execute, getPool, query, queryOne } from "@plutomis/db";
import { isGrandfatheredUser, resolveActiveOrgId } from "../lib/org-access.js";
import { workspaceLimitEnforced, workspaceLimitFor } from "../lib/workspace-limit.js";
import { ORG_ADMIN_ACCESS_SQL } from "../lib/workspace-role.js";
import { buildInviteUrl, sendInvitationEmail, type InviteOrg } from "../lib/invitation-email.js";
import { canInviteRole, memberActionProblem, orgKindOf, orgPermissions, type OrgKind, type OrgPermissions } from "../lib/org-permissions.js";
import { getSeatHooks, safely } from "./seat-hooks.js";
import { filterWorkspacesUserCanAccess, findPendingInvitationForEmail, grantInvitedWorkspaces, parseWorkspaceIds } from "./invitation.service.js";

export class OrgError extends Error {
    constructor(public status: number, public code: string, message: string, public extra?: Record<string, unknown>) {
        super(message);
    }
    body() {
        return { success: false, error: { code: this.code, message: this.message, ...(this.extra ?? {}) } };
    }
}

/** Same body for an id that does not exist and one that belongs to someone else: nothing to learn from the difference. */
export const notFound = (what = "Not found") => new OrgError(404, "not_found", what);

const INVITE_DAYS = 7;
/** workspace_members.source for rows written by this service (migration 34 reserves 'backfill' for rows copied from the legacy rules). */
export const ORG_SOURCE = "org";

export interface OrgContext {
    orgId: string;
    name: string;
    slug: string | null;
    kind: OrgKind;
    plan: string | null;
    role: string;
    permissions: OrgPermissions;
    ownerUserId: string | null;
    billingOwnerUserId: string | null;
}

export interface PersonRef {
    user_id: string;
    name: string | null;
    email: string | null;
}

const isBadField = (err: any) => err?.errno === 1054 || err?.code === "ER_BAD_FIELD_ERROR";
const isNoTable = (err: any) => err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE";
const ids = (list: string[]) => list.map(() => "?").join(", ");

async function personOf(userId: string | null | undefined): Promise<PersonRef | null> {
    if (!userId) return null;
    const row = (await queryOne(`SELECT id, name, email FROM user WHERE id = ? LIMIT 1`, [userId])) as { id: string; name: string | null; email: string | null } | null;
    return row ? { user_id: row.id, name: row.name, email: row.email } : { user_id: userId, name: null, email: null };
}

/** The caller's active org with their role. null when they belong to none. */
export async function getOrgContext(userId: string): Promise<OrgContext | null> {
    const orgId = await resolveActiveOrgId(userId, undefined);
    if (!orgId) return null;
    let row: any;
    try {
        row = await queryOne(
            `SELECT o.id, o.name, o.slug, o.kind, o.plan, o.owner_user_id, o.billing_owner_user_id, m.role
               FROM organizations o JOIN member m ON m.organizationId = o.id AND m.userId = ? WHERE o.id = ? LIMIT 1`,
            [userId, orgId],
        );
    } catch (err) {
        if (!isBadField(err)) throw err;
        // migration 97 not applied: no kind or billing owner column yet
        row = await queryOne(
            `SELECT o.id, o.name, o.slug, o.plan, o.owner_user_id, m.role
               FROM organizations o JOIN member m ON m.organizationId = o.id AND m.userId = ? WHERE o.id = ? LIMIT 1`,
            [userId, orgId],
        );
    }
    if (!row) return null;
    const kind = orgKindOf(row.slug, row.kind);
    let ownerUserId: string | null = row.owner_user_id ?? null;
    if (!ownerUserId) {
        const owner = (await queryOne(`SELECT userId FROM member WHERE organizationId = ? AND role = 'owner' LIMIT 1`, [orgId])) as { userId: string } | null;
        ownerUserId = owner?.userId ?? null;
    }
    const billingOwnerUserId = row.billing_owner_user_id ?? (kind === "shared" ? null : ownerUserId);
    const permissions = orgPermissions(row.role, kind);
    // The subscription lives on the billing owner's profile, so only that person can buy, change or cancel it (the shared org keeps its
    // admins). After an ownership transfer the payer and the owner can be different people: the payer keeps billing until it is handed over.
    if (kind !== "shared") permissions.can_manage_billing = billingOwnerUserId === userId;
    return {
        orgId,
        name: row.name,
        slug: row.slug ?? null,
        kind,
        plan: row.plan ?? null,
        role: row.role,
        permissions,
        ownerUserId,
        billingOwnerUserId,
    };
}

/** GET /orgs/current */
export async function describeOrg(ctx: OrgContext, callerId: string) {
    const [owner, billing] = await Promise.all([personOf(ctx.ownerUserId), personOf(ctx.billingOwnerUserId)]);
    return {
        id: ctx.orgId,
        name: ctx.name,
        slug: ctx.slug,
        kind: ctx.kind,
        plan: ctx.plan ?? "free",
        role: ctx.role,
        owner,
        billing_owner: billing,
        is_billing_owner: ctx.billingOwnerUserId === callerId,
        permissions: ctx.permissions,
    };
}

/** The org's workspaces (id and name). */
export async function listOrgWorkspaces(orgId: string): Promise<{ id: string; name: string }[]> {
    return (await query(`SELECT id, name FROM workspaces WHERE organization_id = ? ORDER BY is_default DESC, created_at ASC`, [orgId])) as { id: string; name: string }[];
}

/** Workspace ids (of `candidates`) that belong to the org. */
async function orgWorkspaceIds(orgId: string, candidates: string[]): Promise<Set<string>> {
    const unique = [...new Set(candidates)];
    if (unique.length === 0) return new Set();
    const rows = (await query(`SELECT id FROM workspaces WHERE organization_id = ? AND id IN (${ids(unique)})`, [orgId, ...unique])) as { id: string }[];
    return new Set(rows.map((r) => r.id));
}

// ---------------------------------------------------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------------------------------------------------

export interface MemberView {
    user_id: string;
    name: string | null;
    email: string | null;
    role: string;
    workspace_ids: string[];
    has_all_workspaces: boolean;
    /** Holds a named seat (from the seat service through the hooks; false when none is registered). */
    has_seat: boolean;
    invited_by: string | null;
    joined_at: string | null;
    last_seen_at: string | null;
}

export interface InvitationView {
    id: string;
    email: string;
    role: string;
    workspace_ids: string[];
    expires_at: string;
    status: "pending" | "expired";
    invited_by: string | null;
    resent_at: string | null;
    /** The invitation reserves a seat until it is accepted, revoked or expires. */
    assign_seat: boolean;
}

const iso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);

export async function listPeople(ctx: OrgContext, callerId: string): Promise<{ members: MemberView[]; invitations: InvitationView[]; reserved_seats: number }> {
    const shared = ctx.kind === "shared";
    const where: string[] = ["m.organizationId = ?"];
    const params: any[] = [ctx.orgId];
    if (shared && ctx.role !== "owner") {
        // legacy privacy rule: an admin sees the people they invited and themselves, a member only themselves
        if (ctx.role === "admin") {
            where.push("(m.invitedBy = ? OR m.userId = ?)");
            params.push(callerId, callerId);
        } else {
            where.push("m.userId = ?");
            params.push(callerId);
        }
    }
    const rows = (await query(
        `SELECT m.userId AS user_id, m.role, m.invitedBy, m.createdAt, u.name, u.email,
                (SELECT MAX(s.updatedAt) FROM session s WHERE s.userId = m.userId) AS last_seen_at
           FROM member m LEFT JOIN user u ON u.id = m.userId
          WHERE ${where.join(" AND ")}
          ORDER BY FIELD(m.role, 'owner', 'admin', 'member'), m.createdAt ASC`,
        params,
    )) as any[];

    const workspaces = await listOrgWorkspaces(ctx.orgId);
    const orgWs = new Set(workspaces.map((w) => w.id));
    const assigned = new Map<string, Set<string>>();
    const add = (userId: string, wsId: string) => {
        if (!orgWs.has(wsId)) return;
        if (!assigned.has(userId)) assigned.set(userId, new Set());
        assigned.get(userId)!.add(wsId);
    };
    if (rows.length > 0) {
        const userIds = rows.map((r) => r.user_id);
        try {
            const wm = (await query(
                `SELECT wm.user_id, wm.workspace_id FROM workspace_members wm
                  WHERE wm.user_id IN (${ids(userIds)})
                    AND wm.workspace_id COLLATE utf8mb4_unicode_ci IN (SELECT id COLLATE utf8mb4_unicode_ci FROM workspaces WHERE organization_id = ?)`,
                [...userIds, ctx.orgId],
            )) as any[];
            for (const r of wm) add(r.user_id, r.workspace_id);
        } catch (err) {
            if (!isNoTable(err)) throw err;
        }
        // legacy assignments (written during the transition) count until the old rules are removed
        const profiles = (await query(`SELECT auth_user_id, assigned_workspace_ids FROM user_profiles WHERE auth_user_id IN (${ids(userIds)})`, userIds)) as any[];
        for (const p of profiles) for (const id of parseWorkspaceIds(p.assigned_workspace_ids)) add(p.auth_user_id, id);
    }

    const members: MemberView[] = rows.map((r) => {
        const all = r.role === "owner" || r.role === "admin";
        return {
            user_id: r.user_id,
            name: r.name ?? null,
            email: r.email ?? null,
            role: r.role,
            workspace_ids: all ? workspaces.map((w) => w.id) : [...(assigned.get(r.user_id) ?? [])],
            has_all_workspaces: all,
            has_seat: false,
            invited_by: r.invitedBy ?? null,
            joined_at: iso(r.createdAt),
            last_seen_at: iso(r.last_seen_at),
        };
    });

    let invitations: InvitationView[] = [];
    if (ctx.permissions.can_manage_members) {
        const invWhere = ["organizationId = ?", "status = 'pending'"];
        const invParams: any[] = [ctx.orgId];
        if (shared && ctx.role !== "owner") {
            invWhere.push("inviterId = ?");
            invParams.push(callerId);
        }
        let inv: any[];
        try {
            inv = (await query(
                `SELECT id, email, role, expiresAt, inviterId, resent_at, assigned_workspace_ids, assign_seat FROM invitation WHERE ${invWhere.join(" AND ")} ORDER BY createdAt DESC LIMIT 200`,
                invParams,
            )) as any[];
        }
        catch (err) {
            if (!isBadField(err)) throw err;
            inv = (await query(
                `SELECT id, email, role, expiresAt, inviterId, resent_at, assigned_workspace_ids FROM invitation WHERE ${invWhere.join(" AND ")} ORDER BY createdAt DESC LIMIT 200`,
                invParams,
            )) as any[];
        }
        invitations = inv.map((r) => ({
            id: r.id,
            email: r.email,
            role: r.role,
            workspace_ids: parseWorkspaceIds(r.assigned_workspace_ids),
            expires_at: new Date(r.expiresAt).toISOString(),
            status: new Date(r.expiresAt).getTime() > Date.now() ? "pending" : "expired",
            invited_by: r.inviterId ?? null,
            resent_at: iso(r.resent_at),
            assign_seat: Number(r.assign_seat ?? 0) === 1,
        }));
    }
    const hooks = getSeatHooks();
    await Promise.all(members.map(async (m) => { m.has_seat = await safely("seatFor", () => hooks.seatFor(ctx.orgId, m.user_id), false); }));
    const reserved_seats = await safely("reservedSeats", () => hooks.reservedSeats(ctx.orgId), 0);
    return { members, invitations, reserved_seats };
}

async function memberRow(orgId: string, userId: string) {
    return (await queryOne(`SELECT id, userId, role, invitedBy FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`, [orgId, userId])) as
        | { id: string; userId: string; role: string; invitedBy: string | null }
        | null;
}

async function audit(callerId: string, orgId: string, action: string, before: unknown, after: unknown, log?: any) {
    try {
        await execute(
            `INSERT INTO brand_audit_log (id, user_id, organization_id, action, before_values, after_values, source) VALUES (?, ?, ?, ?, ?, ?, 'org_api')`,
            [randomUUID(), callerId, orgId, action.slice(0, 64), JSON.stringify(before ?? null), JSON.stringify(after ?? null)],
        );
    } catch (err: any) {
        log?.warn?.({ err: err?.message, action }, "[ORG] could not write the audit row");
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------------------------------------------------

/** Rows of a table for these workspaces; a table that does not exist on an older database counts as empty. */
async function countForWorkspaces(table: string, workspaceIds: string[]): Promise<number> {
    if (workspaceIds.length === 0) return 0;
    try {
        const r = (await queryOne(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id IN (${workspaceIds.map(() => "?").join(",")})`, workspaceIds)) as { n: number } | null;
        return Number(r?.n ?? 0);
    } catch (err: any) {
        if (err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE") return 0;
        throw err;
    }
}

/**
 * The personal org every sign-up gets is only a starting point. When someone who signed up on their own is later invited to a team, that
 * empty org must not stop them joining: it counts as unused when they are its only member and payer, never bought seats, and its
 * workspaces hold no accounts, campaigns, leads or lists. Returns the org and workspace ids when unused, otherwise null.
 */
async function unusedPersonalOrg(userId: string, orgId: string): Promise<{ orgId: string; workspaceIds: string[] } | null> {
    const o = (await queryOne(`SELECT kind, owner_user_id, billing_owner_user_id FROM organizations WHERE id = ? LIMIT 1`, [orgId]).catch(() => null)) as any;
    if (!o || o.kind !== "personal" || o.owner_user_id !== userId || (o.billing_owner_user_id && o.billing_owner_user_id !== userId)) return null;
    const people = (await queryOne(`SELECT COUNT(*) AS n FROM member WHERE organizationId = ?`, [orgId])) as { n: number };
    if (Number(people.n) !== 1) return null;
    const prof = (await queryOne(`SELECT active_seats, subscription_status, stripe_customer_id, razorpay_customer_id FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [userId])) as any;
    if (prof && (Number(prof.active_seats ?? 0) > 0 || !["inactive", null, undefined, ""].includes(prof.subscription_status) || prof.stripe_customer_id || prof.razorpay_customer_id)) return null;
    const workspaceIds = ((await query(`SELECT id FROM workspaces WHERE organization_id = ?`, [orgId])) as any[]).map((r) => String(r.id));
    for (const table of ["linkedin_accounts", "email_accounts", "campaigns", "leads", "lead_sheets", "lists"]) {
        if ((await countForWorkspaces(table, workspaceIds)) > 0) return null;
    }
    return { orgId, workspaceIds };
}

async function otherOrgsOf(email: string, orgId: string): Promise<{ userId: string; organizationId: string; slug: string | null; kind: string | null }[]> {
    let rows: any[];
    try {
        rows = (await query(
            `SELECT m.userId, m.organizationId, o.slug, o.kind FROM member m JOIN user u ON u.id = m.userId JOIN organizations o ON o.id = m.organizationId
              WHERE LOWER(u.email) = LOWER(?) AND m.organizationId <> ?`,
            [email, orgId],
        )) as any[];
    } catch (err) {
        if (!isBadField(err)) throw err;
        rows = (await query(
            `SELECT m.userId, m.organizationId, o.slug FROM member m JOIN user u ON u.id = m.userId JOIN organizations o ON o.id = m.organizationId
              WHERE LOWER(u.email) = LOWER(?) AND m.organizationId <> ?`,
            [email, orgId],
        )) as any[];
    }
    return rows.filter((r) => orgKindOf(r.slug, r.kind) !== "shared");
}

/**
 * True when the person (by email) belongs to an org other than `orgId` that is not the legacy shared org (R8), and cannot simply leave
 * it: an unused personal org (see above) does not count.
 */
async function emailInAnotherOrg(email: string, orgId: string): Promise<boolean> {
    for (const r of await otherOrgsOf(email, orgId)) {
        if (!(await unusedPersonalOrg(r.userId, r.organizationId))) return true;
    }
    return false;
}

/** Deletes the person's unused personal org(s) so an invitation can be accepted with an account that already exists. */
export async function releaseUnusedPersonalOrgs(userId: string, intoOrgId: string): Promise<void> {
    const u = (await queryOne(`SELECT email FROM user WHERE id = ? LIMIT 1`, [userId])) as { email: string } | null;
    if (!u) return;
    for (const r of await otherOrgsOf(u.email, intoOrgId)) {
        const unused = await unusedPersonalOrg(r.userId, r.organizationId);
        if (!unused) continue;
        for (const id of unused.workspaceIds) {
            await execute(`DELETE FROM workspace_members WHERE workspace_id = ?`, [id]).catch(() => undefined);
        }
        await execute(`DELETE FROM workspaces WHERE organization_id = ?`, [unused.orgId]);
        await execute(`DELETE FROM org_seat_assignments WHERE organization_id = ?`, [unused.orgId]).catch(() => undefined);
        await execute(`DELETE FROM member WHERE organizationId = ?`, [unused.orgId]);
        await execute(`DELETE FROM organizations WHERE id = ?`, [unused.orgId]);
    }
}

/** The same check by user id, used when an existing account accepts an invitation. */
export async function userInAnotherOrg(userId: string, orgId: string): Promise<boolean> {
    const u = (await queryOne(`SELECT email FROM user WHERE id = ? LIMIT 1`, [userId])) as { email: string } | null;
    return u ? emailInAnotherOrg(u.email, orgId) : false;
}

export interface InviteInput {
    email: string;
    role: "admin" | "member";
    name?: string | null;
    workspace_ids: string[];
    /** Reserve a seat for this person (assigned when they accept). Needs a free seat and can_assign_seats. */
    assign_seat?: boolean;
}

/** Workspaces a member invitation or assignment may name. Personal orgs: any workspace of the org. Shared org: ones the caller can open (legacy rule). */
async function vetWorkspaces(ctx: OrgContext, callerId: string, requested: string[]): Promise<string[]> {
    const unique = [...new Set(requested)];
    if (unique.length === 0) return [];
    const allowed = ctx.kind === "shared" ? new Set(await filterWorkspacesUserCanAccess(callerId, unique)) : await orgWorkspaceIds(ctx.orgId, unique);
    if (unique.some((id) => !allowed.has(id))) {
        throw new OrgError(403, "workspace_forbidden", "You can only assign workspaces of this organization that you can manage.");
    }
    return unique;
}

export async function createInvitation(ctx: OrgContext, callerId: string, input: InviteInput, log?: any) {
    if (!ctx.permissions.can_manage_members) throw new OrgError(403, "forbidden", "Only an owner or admin can invite people.");
    if (!canInviteRole(ctx.role, input.role)) throw new OrgError(403, "forbidden", "Only the owner can invite an admin.");
    const email = input.email.trim().toLowerCase();
    const alreadyHere = await queryOne(
        `SELECT m.id FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? AND LOWER(u.email) = LOWER(?) LIMIT 1`,
        [ctx.orgId, email],
    );
    if (alreadyHere) throw new OrgError(409, "already_member", `${email} is already a member of this organization.`);
    if (await emailInAnotherOrg(email, ctx.orgId)) {
        throw new OrgError(409, "already_in_another_org", `${email} already belongs to another organization. A person can be in one organization at a time.`);
    }
    let workspaceIds: string[] = [];
    if (input.role === "member") {
        if (input.workspace_ids.length === 0) throw new OrgError(400, "workspace_required", "Choose at least one workspace for this member.");
        workspaceIds = await vetWorkspaces(ctx, callerId, input.workspace_ids);
    }
    if (input.assign_seat) {
        if (!ctx.permissions.can_assign_seats) throw new OrgError(403, "forbidden", "Only an owner or admin can assign seats.");
        // a pending invitation reserves the seat, so check before writing it
        const free = await safely("checkSeatAvailable", () => getSeatHooks().checkSeatAvailable(ctx.orgId), true, log);
        if (!free) throw new OrgError(409, "no_seats_available", "No seats are available. Ask the owner to buy more, or unassign one.");
    }
    // Re-inviting replaces the earlier link, so only the newest one works.
    const stale = await findPendingInvitationForEmail(ctx.orgId, email);
    if (stale) await execute(`UPDATE invitation SET status = 'canceled' WHERE id = ?`, [stale.id]);
    const invitationId = randomUUID();
    const token = randomUUID().replace(/-/g, "");
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
    if (input.assign_seat) {
        try {
            await execute(
                `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId, legacy_token, name, assigned_workspace_ids, assign_seat)
                 VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, 1)`,
                [invitationId, ctx.orgId, email, input.role, expiresAt, callerId, token, input.name?.trim() || null, JSON.stringify(workspaceIds)],
            );
        }
        catch (err) {
            if (!isBadField(err)) throw err;
            throw new OrgError(503, "migration_missing", "Seat assignment needs the latest database update (migration 97).");
        }
    }
    else {
        await execute(
            `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId, legacy_token, name, assigned_workspace_ids)
             VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
            [invitationId, ctx.orgId, email, input.role, expiresAt, callerId, token, input.name?.trim() || null, JSON.stringify(workspaceIds)],
        );
    }
    const sent = await emailInvitation(ctx.orgId, callerId, email, token, input.role, input.name ?? undefined, log);
    await audit(callerId, ctx.orgId, "org.invitation.created", null, { email, role: input.role, workspace_ids: workspaceIds, assign_seat: Boolean(input.assign_seat) }, log);
    return {
        invitation_id: invitationId,
        email,
        role: input.role,
        workspace_ids: workspaceIds,
        assign_seat: Boolean(input.assign_seat),
        expires_at: expiresAt.toISOString(),
        email_sent: sent.success,
        invite_url: sent.inviteUrl,
        email_error: sent.success ? null : sent.error ?? "Email could not be sent",
    };
}

async function emailInvitation(orgId: string, callerId: string, to: string, token: string, role: string, recipientName: string | undefined, log?: any) {
    const org = await queryOne(
        `SELECT app_name, primary_color, custom_domain, domain_verified_at, from_email, from_name, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass
           FROM organizations WHERE id = ? LIMIT 1`,
        [orgId],
    );
    const inviter = (await queryOne(`SELECT name FROM user WHERE id = ? LIMIT 1`, [callerId])) as { name: string | null } | null;
    const sent = await sendInvitationEmail({ org: (org ?? {}) as InviteOrg, to, token, inviterName: inviter?.name ?? "", role, recipientName, log });
    if (!sent.success) log?.error?.({ to, error: sent.error }, "Invitation email failed to send");
    return sent;
}

async function invitationRow(ctx: OrgContext, id: string) {
    const row = (await queryOne(
        `SELECT id, email, role, status, expiresAt, inviterId, legacy_token, name FROM invitation WHERE id = ? AND organizationId = ? LIMIT 1`,
        [id, ctx.orgId],
    )) as any;
    if (!row) throw notFound("Invitation not found");
    return row;
}

function assertCanTouchInvitation(ctx: OrgContext, callerId: string, row: { role: string; inviterId: string }) {
    if (!ctx.permissions.can_manage_members) throw new OrgError(403, "forbidden", "Only an owner or admin can manage invitations.");
    // an admin cannot touch the invitation of an admin the owner invited
    if (!canInviteRole(ctx.role, row.role)) throw new OrgError(403, "forbidden", "Only the owner can manage an admin invitation.");
    if (ctx.kind === "shared" && ctx.role !== "owner" && row.inviterId !== callerId) throw notFound("Invitation not found");
}

export async function resendInvitation(ctx: OrgContext, callerId: string, id: string, log?: any) {
    if (!ctx.permissions.can_manage_members) throw new OrgError(403, "forbidden", "Only an owner or admin can manage invitations.");
    const row = await invitationRow(ctx, id);
    assertCanTouchInvitation(ctx, callerId, row);
    if (row.status !== "pending") throw new OrgError(409, "not_pending", "This invitation is no longer active. Send a new one.");
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
    // a fresh link each time: an old forwarded one stops working
    const token = randomUUID().replace(/-/g, "");
    await execute(`UPDATE invitation SET legacy_token = ?, expiresAt = ?, resent_at = NOW(3) WHERE id = ? AND status = 'pending'`, [token, expiresAt, id]);
    const sent = await emailInvitation(ctx.orgId, callerId, row.email, token, row.role, row.name ?? undefined, log);
    await audit(callerId, ctx.orgId, "org.invitation.resent", null, { email: row.email }, log);
    return { invitation_id: id, email: row.email, expires_at: expiresAt.toISOString(), email_sent: sent.success, invite_url: sent.inviteUrl, email_error: sent.success ? null : sent.error ?? "Email could not be sent" };
}

export async function revokeInvitation(ctx: OrgContext, callerId: string, id: string, log?: any) {
    if (!ctx.permissions.can_manage_members) throw new OrgError(403, "forbidden", "Only an owner or admin can manage invitations.");
    const row = await invitationRow(ctx, id);
    assertCanTouchInvitation(ctx, callerId, row);
    if (row.status !== "pending") throw notFound("Invitation not found");
    await execute(`UPDATE invitation SET status = 'canceled' WHERE id = ? AND status = 'pending'`, [id]);
    await audit(callerId, ctx.orgId, "org.invitation.revoked", { email: row.email, role: row.role }, null, log);
}

// ---------------------------------------------------------------------------------------------------------------------
// Member changes
// ---------------------------------------------------------------------------------------------------------------------

async function withTx<T>(fn: (q: (sql: string, params?: unknown[]) => Promise<any>) => Promise<T>): Promise<T> {
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const result = await fn(async (sql, params = []) => (await conn.query(sql, params as any[]))[0]);
        await conn.commit();
        return result;
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            /* the original error matters more */
        }
        throw err;
    } finally {
        conn.release();
    }
}

async function assertTarget(ctx: OrgContext, callerId: string, targetId: string) {
    const target = await memberRow(ctx.orgId, targetId);
    if (!target) throw notFound("Member not found");
    // the shared org hides people the caller did not invite: same answer as for a stranger
    if (ctx.kind === "shared" && ctx.role !== "owner" && targetId !== callerId && target.invitedBy !== callerId) throw notFound("Member not found");
    return target;
}

function throwProblem(p: { status: number; code: string; message: string } | null) {
    if (p) throw new OrgError(p.status, p.code, p.message);
}

export interface MemberPatch {
    role?: "admin" | "member";
    workspace_ids?: string[];
}

export async function updateMember(ctx: OrgContext, callerId: string, targetId: string, patch: MemberPatch, log?: any): Promise<MemberView> {
    const target = await assertTarget(ctx, callerId, targetId);
    if (patch.role === undefined && patch.workspace_ids === undefined) throw new OrgError(400, "invalid_body", "Nothing to change.");
    if (patch.role !== undefined && patch.role !== target.role) {
        throwProblem(memberActionProblem({ callerRole: ctx.role, callerId, targetId, targetRole: target.role, action: "change_role", newRole: patch.role }));
        await execute(`UPDATE member SET role = ?, updatedAt = NOW(3) WHERE id = ?`, [patch.role, target.id]);
        await audit(callerId, ctx.orgId, "org.member.role_changed", { user_id: targetId, role: target.role }, { role: patch.role }, log);
        target.role = patch.role;
    }
    if (patch.workspace_ids !== undefined) {
        throwProblem(memberActionProblem({ callerRole: ctx.role, callerId, targetId, targetRole: target.role, action: "set_workspaces" }));
        const wanted = await vetWorkspaces(ctx, callerId, patch.workspace_ids);
        await setWorkspaceAccess(ctx, callerId, targetId, wanted);
        await audit(callerId, ctx.orgId, "org.member.workspaces_set", null, { user_id: targetId, workspace_ids: wanted }, log);
    }
    const { members } = await listPeople({ ...ctx, kind: "personal", role: "owner" }, callerId);
    const view = members.find((m) => m.user_id === targetId);
    if (!view) throw notFound("Member not found");
    return view;
}

/** Replace the member's access to the org's workspaces with exactly `wanted` (workspace_members is the source of truth, the legacy list is kept in step). */
async function setWorkspaceAccess(ctx: OrgContext, callerId: string, userId: string, wanted: string[]) {
    const orgWs = (await listOrgWorkspaces(ctx.orgId)).map((w) => w.id);
    // in the shared org the caller can only change workspaces they can open themselves; other rows stay as they were
    const touchable = ctx.kind === "shared" ? new Set(await filterWorkspacesUserCanAccess(callerId, orgWs)) : new Set(orgWs);
    const scope = orgWs.filter((id) => touchable.has(id));
    await withTx(async (q) => {
        if (scope.length > 0) {
            await q(`DELETE FROM workspace_members WHERE user_id = ? AND role IN ('member','viewer') AND workspace_id IN (${ids(scope)})`, [userId, ...scope]);
        }
        for (const wsId of wanted) {
            await q(
                `INSERT INTO workspace_members (workspace_id, user_id, role, invited_by, source) VALUES (?, ?, 'member', ?, ?)
                 ON DUPLICATE KEY UPDATE role = IF(role IN ('owner','admin'), role, 'member'), source = IF(role IN ('owner','admin'), source, VALUES(source))`,
                [wsId, userId, callerId, ORG_SOURCE],
            );
        }
        const rows = (await q(`SELECT id, assigned_workspace_ids FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [userId])) as any[];
        if (rows[0]) {
            const current = parseWorkspaceIds(rows[0].assigned_workspace_ids);
            const kept = current.filter((id) => !scope.includes(id));
            await q(`UPDATE user_profiles SET assigned_workspace_ids = ?, updated_at = NOW(3) WHERE id = ?`, [JSON.stringify([...new Set([...kept, ...wanted])]), rows[0].id]);
        }
    });
}

export async function removeMember(ctx: OrgContext, callerId: string, targetId: string, log?: any) {
    const target = await assertTarget(ctx, callerId, targetId);
    throwProblem(memberActionProblem({ callerRole: ctx.role, callerId, targetId, targetRole: target.role, action: "remove" }));
    const ownerId = ctx.ownerUserId;
    await withTx(async (q) => {
        await q(`DELETE FROM member WHERE id = ?`, [target.id]);
        // people this person invited no longer hang off a removed inviter (the legacy "workspaces of people I invited" access rule keys on it)
        await q(`UPDATE member SET invitedBy = NULL WHERE organizationId = ? AND invitedBy = ?`, [ctx.orgId, targetId]);
        const orgWs = ((await q(`SELECT id FROM workspaces WHERE organization_id = ?`, [ctx.orgId])) as { id: string }[]).map((w) => w.id);
        if (orgWs.length > 0) {
            // their access goes ...
            await q(`DELETE FROM workspace_members WHERE user_id = ? AND workspace_id IN (${ids(orgWs)})`, [targetId, ...orgWs]);
            const prof = (await q(`SELECT id, assigned_workspace_ids FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [targetId])) as any[];
            if (prof[0]) {
                const kept = parseWorkspaceIds(prof[0].assigned_workspace_ids).filter((id) => !orgWs.includes(id));
                await q(`UPDATE user_profiles SET assigned_workspace_ids = ?, updated_at = NOW(3) WHERE id = ?`, [JSON.stringify(kept), prof[0].id]);
            }
            // ... but their work stays: a workspace they owned passes to the org owner, accounts and data are untouched
            if (ownerId) {
                const owned = ((await q(`SELECT id FROM workspaces WHERE organization_id = ? AND owner_user_id = ?`, [ctx.orgId, targetId])) as { id: string }[]).map((w) => w.id);
                for (const wsId of owned) {
                    await q(`UPDATE workspaces SET owner_user_id = ?, updated_at = NOW(3) WHERE id = ?`, [ownerId, wsId]);
                    await q(
                        `INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'owner', ?)
                         ON DUPLICATE KEY UPDATE role = 'owner', source = VALUES(source)`,
                        [wsId, ownerId, ORG_SOURCE],
                    );
                }
            }
        }
        // the person's open sessions stop pointing at the org they left
        await q(`UPDATE session SET activeOrganizationId = NULL WHERE userId = ? AND activeOrganizationId = ?`, [targetId, ctx.orgId]);
    });
    // free the person's named seat (their accounts and data stay with the org)
    await safely("onMemberRemoved", () => getSeatHooks().onMemberRemoved({ orgId: ctx.orgId, userId: targetId }), undefined, log);
    await audit(callerId, ctx.orgId, "org.member.removed", { user_id: targetId, role: target.role }, null, log);
}

export async function transferOwnership(ctx: OrgContext, callerId: string, input: { user_id: string; confirm_email: string }, log?: any) {
    if (ctx.kind === "shared") throw new OrgError(403, "not_supported", "The shared organization has no single owner to transfer.");
    if (!ctx.permissions.can_transfer_ownership) throw new OrgError(403, "forbidden", "Only the owner can transfer ownership.");
    if (input.user_id === callerId) throw new OrgError(400, "invalid_body", "Choose someone else.");
    const target = await memberRow(ctx.orgId, input.user_id);
    if (!target) throw notFound("Member not found");
    const person = await personOf(input.user_id);
    if (!person?.email || person.email.toLowerCase() !== input.confirm_email.trim().toLowerCase()) {
        throw new OrgError(400, "confirm_email_mismatch", "Type the new owner's email address to confirm.");
    }
    await withTx(async (q) => {
        await q(`UPDATE member SET role = 'admin', updatedAt = NOW(3) WHERE organizationId = ? AND userId = ?`, [ctx.orgId, callerId]);
        await q(`UPDATE member SET role = 'owner', updatedAt = NOW(3) WHERE organizationId = ? AND userId = ?`, [ctx.orgId, input.user_id]);
        await q(`UPDATE organizations SET owner_user_id = ? WHERE id = ?`, [input.user_id, ctx.orgId]);
    });
    await audit(callerId, ctx.orgId, "org.ownership.transferred", { owner: callerId }, { owner: input.user_id }, log);
    return {
        owner: person,
        previous_owner_role: "admin",
        // seats and the subscription stay with the person who pays until billing is moved on purpose
        billing_owner_unchanged: true,
        billing_owner: await personOf(ctx.billingOwnerUserId),
    };
}

/**
 * The owner takes over billing after an ownership transfer. Allowed only when the current payer has no live subscription (or has left
 * the organization), because a subscription cannot move between people: the new payer subscribes afresh.
 */
export async function claimBilling(ctx: OrgContext, callerId: string, log?: any) {
    if (ctx.kind === "shared") throw new OrgError(403, "not_supported", "The shared organization has no single billing owner.");
    if (ctx.role !== "owner") throw new OrgError(403, "forbidden", "Only the owner can take over billing.");
    if (ctx.billingOwnerUserId === callerId) return { billing_owner: await personOf(callerId), changed: false };
    if (ctx.billingOwnerUserId) {
        const stillHere = await memberRow(ctx.orgId, ctx.billingOwnerUserId);
        const profile = (await queryOne(`SELECT active_seats, subscription_status, subscription_cancel_at FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [ctx.billingOwnerUserId])) as any;
        // lifetime seats (AppSumo codes) are the payer's too and cannot move between people, like a subscription
        const live = profile && ["active", "trialing", "past_due", "lifetime"].includes(String(profile.subscription_status)) && Number(profile.active_seats ?? 0) > 0;
        if (stillHere && live) {
            const who = (await personOf(ctx.billingOwnerUserId))?.name ?? "The current billing owner";
            throw new OrgError(409, "billing_in_use", `${who} still has an active subscription for this organization. Ask them to cancel it in Billing; once it has ended you can take over billing here.`);
        }
    }
    await execute(`UPDATE organizations SET billing_owner_user_id = ? WHERE id = ?`, [callerId, ctx.orgId]);
    await audit(callerId, ctx.orgId, "org.billing_owner.claimed", { billing_owner: ctx.billingOwnerUserId }, { billing_owner: callerId }, log);
    return { billing_owner: await personOf(callerId), changed: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Per-organization workspace cap (D1), only when WORKSPACE_LIMIT_ENFORCED=true (default off). 409 `workspace_limit` with the limit and the
 * current count in the body. The shared legacy organization holds unrelated customers, so there each person is counted on their own
 * workspaces, never on the whole org. A soft limit: two simultaneous creates can both pass.
 */
async function assertWithinWorkspaceLimit(ctx: OrgContext, userId: string): Promise<void> {
    if (!workspaceLimitEnforced()) return;
    const whitelabel = ctx.plan === "whitelabel" || isGrandfatheredUser(ctx.ownerUserId);
    const limit = workspaceLimitFor(whitelabel);
    const row = (ctx.kind === "shared"
        ? await queryOne(`SELECT COUNT(*) AS n FROM workspaces WHERE organization_id = ? AND owner_user_id = ?`, [ctx.orgId, userId])
        : await queryOne(`SELECT COUNT(*) AS n FROM workspaces WHERE organization_id = ?`, [ctx.orgId])) as { n: number | string } | null;
    const current = Number(row?.n ?? 0);
    if (current >= limit) {
        throw new OrgError(409, "workspace_limit", `Plutomis Community includes ${limit === 1 ? "one workspace" : `${limit} workspaces`}. More workspaces are part of Plutomis Enterprise.`, { limit, current });
    }
}

/**
 * Who may create a workspace and in which org (R6). Owners and admins create inside their org. A person who belongs to no org
 * keeps the old behaviour (a loose workspace), so nobody with an unusual history is locked out.
 */
export async function workspaceCreationRule(userId: string): Promise<{ orgId: string | null }> {
    const ctx = await getOrgContext(userId);
    if (!ctx) {
        // someone with no organization (for example, removed from a team) gets their own, so the workspace is never left outside one
        const u = (await queryOne(`SELECT id, name, email FROM \`user\` WHERE id = ? LIMIT 1`, [userId])) as { id: string; name: string | null; email: string | null } | null;
        if (!u) return { orgId: null };
        const { createPersonalOrg } = await import("./personal-org.service.js");
        return { orgId: (await createPersonalOrg(u)).orgId };
    }
    if (!ctx.permissions.can_create_workspace) {
        throw new OrgError(403, "workspace_create_forbidden", "Only an owner or admin of the organization can create workspaces. Ask them to add you to one.");
    }
    await assertWithinWorkspaceLimit(ctx, userId);
    return { orgId: ctx.orgId };
}

/** Record the creator as the workspace's owner in workspace_members (best effort: the table may not exist yet). */
export async function addWorkspaceOwnerRow(workspaceId: string, userId: string): Promise<void> {
    try {
        await execute(
            `INSERT INTO workspace_members (workspace_id, user_id, role, invited_by, source) VALUES (?, ?, 'owner', NULL, ?)
             ON DUPLICATE KEY UPDATE role = 'owner'`,
            [workspaceId, userId, ORG_SOURCE],
        );
    } catch (err) {
        if (!isNoTable(err)) throw err;
    }
}

export { buildInviteUrl, grantInvitedWorkspaces, ORG_ADMIN_ACCESS_SQL };
