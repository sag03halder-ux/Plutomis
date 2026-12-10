import { randomUUID } from "node:crypto";
import { query, queryOne, execute } from "@plutomis/db";
import type { InviteContext } from "../auth/invite-context.js";
import { getSeatHooks, safely } from "./seat-hooks.js";

export interface InvitationRow {
    id: string;
    organizationId: string;
    email: string;
    name: string | null;
    role: string;
    status: string;
    expiresAt: Date | string;
    inviterId: string;
    assigned_workspace_ids: unknown;
    /** 1 when the inviter asked for a seat to be assigned on accept (migration 97). */
    assign_seat?: unknown;
}

/** mysql2 hands JSON columns back as parsed values or strings depending on the driver path. */
export function parseWorkspaceIds(raw: unknown): string[] {
    let value = raw;
    if (typeof value === "string") {
        try {
            value = JSON.parse(value);
        }
        catch {
            return [];
        }
    }
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

export async function findInvitationByToken(token: string): Promise<InvitationRow | null> {
    let row: unknown;
    try {
        row = await queryOne(
            `SELECT id, organizationId, email, name, role, status, expiresAt, inviterId, assigned_workspace_ids, assign_seat
               FROM invitation WHERE legacy_token = ? LIMIT 1`,
            [token],
        );
    }
    catch (err: any) {
        // migration 97 (assign_seat) not applied yet
        if (err?.errno !== 1054 && err?.code !== "ER_BAD_FIELD_ERROR") throw err;
        row = await queryOne(
            `SELECT id, organizationId, email, name, role, status, expiresAt, inviterId, assigned_workspace_ids
               FROM invitation WHERE legacy_token = ? LIMIT 1`,
            [token],
        );
    }
    return (row as InvitationRow | null) ?? null;
}

export function invitationIsExpired(invitation: Pick<InvitationRow, "expiresAt">): boolean {
    return new Date(invitation.expiresAt).getTime() <= Date.now();
}

/**
 * Atomically flips a pending, unexpired invitation to 'accepted'. Returns false
 * when someone else already took it (double-click, replayed link) or it lapsed.
 */
export async function claimInvitation(invitationId: string): Promise<boolean> {
    const result = await execute(
        `UPDATE invitation SET status = 'accepted'
          WHERE id = ? AND status = 'pending' AND expiresAt > NOW(3)`,
        [invitationId],
    );
    return result.affectedRows === 1;
}

/** Undoes claimInvitation when account creation fails so the link stays usable. */
export async function releaseInvitation(invitationId: string): Promise<void> {
    await execute(`UPDATE invitation SET status = 'pending' WHERE id = ? AND status = 'accepted'`, [invitationId]);
}

/**
 * The invitation's workspaces as workspace_members rows (docs/org-subscriptions.md R10), limited to workspaces that really belong to the
 * inviting organization. The legacy user_profiles.assigned_workspace_ids list is still written by attachInvitedMember during the transition.
 */
export async function grantInvitedWorkspaces(userId: string, inviterId: string, orgId: string, workspaceIds: string[]): Promise<string[]> {
    const unique = [...new Set(workspaceIds)];
    if (unique.length === 0) return [];
    const rows = (await query(`SELECT id FROM workspaces WHERE organization_id = ? AND id IN (${unique.map(() => "?").join(", ")})`, [orgId, ...unique])) as { id: string }[];
    const valid = rows.map((r) => r.id);
    for (const wsId of valid) {
        try {
            await execute(
                `INSERT INTO workspace_members (workspace_id, user_id, role, invited_by, source) VALUES (?, ?, 'member', ?, 'org')
                 ON DUPLICATE KEY UPDATE role = role`,
                [wsId, userId, inviterId],
            );
        } catch (err: any) {
            if (err?.errno !== 1146 && err?.code !== "ER_NO_SUCH_TABLE") throw err;
        }
    }
    return valid;
}

export async function findPendingInvitationForEmail(organizationId: string, email: string): Promise<{ id: string } | null> {
    const row = await queryOne(
        `SELECT id FROM invitation
          WHERE organizationId = ? AND LOWER(email) = LOWER(?) AND status = 'pending' AND expiresAt > NOW(3)
          LIMIT 1`,
        [organizationId, email],
    );
    return (row as { id: string } | null) ?? null;
}

export async function isOrgMemberByEmail(organizationId: string, email: string): Promise<boolean> {
    const row = await queryOne(
        `SELECT m.id FROM member m JOIN user u ON u.id = m.userId
          WHERE m.organizationId = ? AND LOWER(u.email) = LOWER(?) LIMIT 1`,
        [organizationId, email],
    );
    return Boolean(row);
}

/**
 * The subset of `workspaceIds` the user may open, as a de-duplicated list.
 * Used both to vet what an inviter may hand out and to keep re-assignment honest.
 */
export async function filterWorkspacesUserCanAccess(userId: string, workspaceIds: string[]): Promise<string[]> {
    const unique = [...new Set(workspaceIds)];
    if (unique.length === 0) return [];
    const placeholders = unique.map(() => "?").join(", ");
    const rows = (await query(
        `SELECT w.id FROM workspaces w
          WHERE w.id IN (${placeholders})
            AND (w.owner_user_id = ?
                 OR EXISTS (SELECT 1 FROM user_profiles up
                             WHERE up.auth_user_id = ?
                               AND JSON_CONTAINS(COALESCE(up.assigned_workspace_ids, '[]'), JSON_QUOTE(w.id))))`,
        [...unique, userId, userId],
    )) as { id: string }[];
    const allowed = new Set(rows.map((r) => r.id));
    return unique.filter((id) => allowed.has(id));
}

/**
 * Joins an already-created auth user to the inviter's org: member row (with
 * invitedBy for the privacy filter), and a user_profiles row carrying the
 * workspace assignment that verifyWorkspaceAccess checks.
 *
 * Called from the Better Auth sign-up hook for new users and directly for
 * users who already had an account.
 */
export async function attachInvitedMember(
    user: { id: string; email: string; name?: string | null },
    invite: InviteContext,
): Promise<void> {
    const existingMember = await queryOne(
        `SELECT id FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`,
        [invite.organizationId, user.id],
    );
    if (!existingMember) {
        await execute(
            `INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, NOW(3), NOW(3))`,
            [randomUUID(), invite.organizationId, user.id, invite.role, invite.inviterId],
        );
    }

    // an admin sees every workspace of the org without rows; a member gets a row per workspace the invitation named
    if (invite.role === "member") await grantInvitedWorkspaces(user.id, invite.inviterId, invite.organizationId, invite.assignedWorkspaceIds);

    const workspaceJson = JSON.stringify(invite.assignedWorkspaceIds);
    const profile = (await queryOne(
        `SELECT id, assigned_workspace_ids FROM user_profiles
          WHERE auth_user_id = ? OR LOWER(email) = LOWER(?) LIMIT 1`,
        [user.id, user.email],
    )) as { id: string; assigned_workspace_ids: unknown } | null;
    if (profile) {
        // Merge, never replace: an existing user keeps the workspaces they already had.
        const merged = [...new Set([...parseWorkspaceIds(profile.assigned_workspace_ids), ...invite.assignedWorkspaceIds])];
        await execute(
            `UPDATE user_profiles SET auth_user_id = ?, assigned_workspace_ids = ?, updated_at = NOW(3) WHERE id = ?`,
            [user.id, JSON.stringify(merged), profile.id],
        );
    }
    else {
        await execute(
            `INSERT INTO user_profiles
               (id, email, full_name, role, auth_user_id, assigned_workspace_ids, subscription_status, created_at, updated_at)
             VALUES (?, ?, ?, 'member', ?, ?, 'inactive', NOW(3), NOW(3))`,
            [randomUUID(), user.email, user.name ?? null, user.id, workspaceJson],
        );
    }
    // named seats: the seat service assigns one when the invitation asked for it and one is free (never breaks the accept)
    await safely("onMemberAccepted", () => getSeatHooks().onMemberAccepted({ orgId: invite.organizationId, userId: user.id, assignSeat: Boolean(invite.assignSeat) }), undefined);
}
