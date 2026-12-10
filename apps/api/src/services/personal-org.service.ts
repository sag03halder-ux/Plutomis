/**
 * A personal organization for a signed-in person who belongs to no organization (for example someone who was removed from an
 * employer's org and signs in again). Same rows as the signup path (auth/better-auth.ts, docs/org-subscriptions.md R1): the person is the
 * owner and the billing owner, Plutomis branding, plan free, plus a default workspace inside the org.
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";

export async function userHasOrganization(userId: string): Promise<boolean> {
    return !!(await queryOne(`SELECT 1 AS yes FROM member WHERE userId = ? LIMIT 1`, [userId]));
}

export async function createPersonalOrg(user: { id: string; name?: string | null; email?: string | null }): Promise<{ orgId: string; workspaceId: string }> {
    const orgId = randomUUID();
    const workspaceId = randomUUID();
    // a random suffix: this person may already have had an org (and its slug) before they were removed from it
    const orgSlug = `org-${user.id}-${randomUUID().slice(0, 8)}`.slice(0, 64);
    const orgName = `${user.name || user.email || "My"}'s Organization`;
    try {
        await execute(
            `INSERT INTO organizations (id, name, slug, createdAt, plan, status, app_name, primary_color, accent_color, owner_user_id, kind, billing_owner_user_id)
             VALUES (?, ?, ?, NOW(3), 'free', 'active', 'Plutomis', '#6366f1', '#8b5cf6', ?, 'personal', ?)`,
            [orgId, orgName, orgSlug, user.id, user.id],
        );
    } catch (err: any) {
        if (err?.errno !== 1054 && err?.code !== "ER_BAD_FIELD_ERROR") throw err;
        await execute(
            `INSERT INTO organizations (id, name, slug, createdAt, plan, status, app_name, primary_color, accent_color, owner_user_id)
             VALUES (?, ?, ?, NOW(3), 'free', 'active', 'Plutomis', '#6366f1', '#8b5cf6', ?)`,
            [orgId, orgName, orgSlug, user.id],
        );
    }
    await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt) VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [randomUUID(), orgId, user.id]);
    await execute(
        `INSERT INTO workspaces (id, name, owner_user_id, organization_id, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, 1, NOW(3), NOW(3))`,
        [workspaceId, `${user.name || "Default"}'s Workspace`, user.id, orgId],
    );
    try {
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, invited_by, source) VALUES (?, ?, 'owner', NULL, 'org') ON DUPLICATE KEY UPDATE role = 'owner'`, [workspaceId, user.id]);
    } catch (err: any) {
        if (err?.errno !== 1146 && err?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
    return { orgId, workspaceId };
}
