/**
 * Who may open a workspace, and in which role.
 *
 * During the transition the LEGACY rules stay the authority for access: workspace owner, workspace id in
 * user_profiles.assigned_workspace_ids, or the workspace belongs to someone the caller invited (member.invitedBy).
 * Several paths revoke those without going through our code (invitation accept rewrites assigned_workspace_ids,
 * admin-users edits it, Better Auth's organization endpoints delete `member` rows directly), so a row copied
 * from them must not outlive the revoke.
 *
 * workspace_members (migration 34) is read first and decides as follows:
 *  - a row with source 'backfill' (copied from the legacy rules by the migration) grants only while the legacy
 *    rules also grant; it then supplies the role;
 *  - a row with any other source (written by explicit code paths in future) grants on its own;
 *  - no row: the legacy rules decide, and give 'owner' (they own the workspace) or 'member'.
 * If the table does not exist yet (migration 34 not applied) or the lookup fails, the legacy rules decide, exactly
 * as before.
 *
 * Roles are resolved and exposed here but no route enforces them yet.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { WORKSPACE_ROLES, type WorkspaceRole } from "@plutomis/shared-constants";

/**
 * SQL condition (alias `w` = workspaces, one `?` for the caller's user id): the workspace
 * belongs to someone the caller personally invited (member.invitedBy). This is the same rule
 * the Members page uses to decide whose rows an admin sees, so an inviter can open their
 * invitees' workspaces. The COLLATEs reconcile member.* with workspaces.owner_user_id.
 */
export const OWNED_BY_MY_INVITEE_SQL = `EXISTS (
           SELECT 1 FROM member m
           WHERE m.userId COLLATE utf8mb4_unicode_ci = w.owner_user_id
           AND m.invitedBy COLLATE utf8mb4_unicode_ci = ?
           AND EXISTS (
             SELECT 1 FROM member i
             WHERE i.organizationId = m.organizationId
             AND i.userId COLLATE utf8mb4_unicode_ci = m.invitedBy COLLATE utf8mb4_unicode_ci
           )
         )`;

/** The legacy access rule. Params: [workspaceId, userId, userId, workspaceId, userId]. */
export const LEGACY_ACCESS_SQL = `SELECT w.id, w.owner_user_id FROM workspaces w
       WHERE w.id = ?
       AND (
         w.owner_user_id = ?
         OR EXISTS (
           SELECT 1 FROM user_profiles up
           WHERE up.auth_user_id = ?
           AND JSON_CONTAINS(up.assigned_workspace_ids, JSON_QUOTE(?))
         )
         OR ${OWNED_BY_MY_INVITEE_SQL}
       )
       LIMIT 1`;


/**
 * SQL (alias `w` = workspaces, one `?` = the caller's user id): the workspace belongs to an organization where the caller is
 * owner or admin. Never for the legacy shared org (kind 'shared' or slug 'shared'): every direct signup there is an `admin`
 * and the org holds unrelated customers, so that rule would open everybody's workspaces to everybody.
 * docs/org-subscriptions.md R6: org owner and admins implicitly see every workspace of their org.
 */
export const ORG_ADMIN_ACCESS_SQL = `EXISTS (
           SELECT 1 FROM member om JOIN organizations oo ON oo.id = om.organizationId
           WHERE om.organizationId = w.organization_id AND om.userId COLLATE utf8mb4_unicode_ci = ?
             AND om.role IN ('owner','admin') AND oo.kind <> 'shared' AND (oo.slug IS NULL OR oo.slug <> 'shared')
         )`;

/** True when the error means a column (organizations.kind, migration 97) or table is not there yet. */
export const schemaMissing = (err: any) => err?.errno === 1054 || err?.code === "ER_BAD_FIELD_ERROR" || err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE";

/** Implicit access of an org owner or admin to a workspace of their org, or null. Never throws on a missing column: no access then. */
async function orgAdminAccess(userId: string, workspaceId: string): Promise<WorkspaceAccess | null> {
    try {
        const row = await queryOne(`SELECT w.id FROM workspaces w WHERE w.id = ? AND ${ORG_ADMIN_ACCESS_SQL} LIMIT 1`, [workspaceId, userId]);
        return row ? { role: "admin", source: "table" } : null;
    } catch (err: any) {
        if (schemaMissing(err)) return null;
        throw err;
    }
}

/** workspace_members.source written by migration 34 for rows copied from the legacy rules. */
export const BACKFILL_SOURCE = "backfill";

export type WorkspaceAccess = { role: WorkspaceRole; source: "table" | "legacy" };

type Logger = { warn?: (...args: any[]) => void } | undefined;

function asRole(value: unknown): WorkspaceRole {
    return (WORKSPACE_ROLES as readonly string[]).includes(value as string) ? (value as WorkspaceRole) : "member";
}

/** True when the error means workspace_members does not exist yet. */
function tableMissing(err: any): boolean {
    return err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;
}

/** The caller's access to a workspace, or null when they have none. Never grants on a lookup error. */
export async function resolveWorkspaceAccess(
    userId: string | undefined,
    workspaceId: string | undefined,
    log?: Logger,
): Promise<WorkspaceAccess | null> {
    // Plutomis Community has no roles: anyone with access is an owner.
    const access = await resolveWorkspaceAccessByRules(userId, workspaceId, log);
    return access ? { ...access, role: "owner" } : null;
}

async function resolveWorkspaceAccessByRules(
    userId: string | undefined,
    workspaceId: string | undefined,
    log?: Logger,
): Promise<WorkspaceAccess | null> {
    if (!userId || !workspaceId) return null;
    let row: any = null;
    try {
        // joined to workspaces so a row left behind by a deleted workspace grants nothing
        row = await queryOne(
            `SELECT wm.role, wm.source FROM workspace_members wm
         JOIN workspaces w ON w.id = wm.workspace_id
         WHERE wm.workspace_id = ? AND wm.user_id = ? LIMIT 1`,
            [workspaceId, userId],
        );
    } catch (err: any) {
        // Fall through to the legacy rules: the table may not exist yet, and a lookup failure must not lock people out.
        if (!tableMissing(err)) log?.warn?.({ err: err?.message }, "[WORKSPACE_ROLE] workspace_members lookup failed, using legacy rules");
    }
    if (row && row.source !== BACKFILL_SOURCE) return { role: asRole(row.role), source: "table" };
    const legacy = await queryOne(LEGACY_ACCESS_SQL, [workspaceId, userId, userId, workspaceId, userId]);
    if (!legacy) return orgAdminAccess(userId, workspaceId);
    if (row) return { role: asRole(row.role), source: "table" }; // backfilled row, legacy still grants
    return { role: (legacy as any).owner_user_id === userId ? "owner" : "member", source: "legacy" };
}

/**
 * The user's role in the workspace ('owner' | 'admin' | 'member' | 'viewer'), or null when they have no access.
 * `_db` is accepted to match the service signature used across api-server; queries go through @plutomis/db.
 */
export async function getWorkspaceRole(_db: unknown, workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
    const access = await resolveWorkspaceAccess(userId, workspaceId);
    return access ? access.role : null;
}

const ROLE_RANK: Record<string, number> = { owner: 0, admin: 1, member: 2, viewer: 3 };

/**
 * Everyone who can open the workspace, by the same rule as resolveWorkspaceAccess: table rows (backfilled ones only
 * while the legacy rules still admit the user) plus anyone the legacy rules admit who has no row yet. Table rows
 * win; among legacy matches the highest role wins. Returns user ids and roles only.
 */
export async function listWorkspaceMembers(_db: unknown, workspaceId: string): Promise<{ user_id: string; role: WorkspaceRole }[]> {
    return (await listWorkspaceMembersByRules(workspaceId)).map((m) => ({ ...m, role: "owner" as WorkspaceRole }));
}

async function listWorkspaceMembersByRules(workspaceId: string): Promise<{ user_id: string; role: WorkspaceRole }[]> {
    let tableRows: { user_id: string; role: WorkspaceRole; source: string }[] = [];
    try {
        const rows = await query(`SELECT user_id, role, source FROM workspace_members WHERE workspace_id = ? LIMIT 1000`, [workspaceId]);
        tableRows = (rows as any[]).map((r) => ({ user_id: r.user_id, role: asRole(r.role), source: r.source }));
    } catch (err: any) {
        if (!tableMissing(err)) throw err;
    }
    const legacy = await query(
        `SELECT w.owner_user_id AS user_id, 'owner' AS role FROM workspaces w WHERE w.id = ?
       UNION ALL
       SELECT up.auth_user_id, 'member' FROM user_profiles up
         WHERE up.auth_user_id IS NOT NULL AND JSON_CONTAINS(up.assigned_workspace_ids, JSON_QUOTE(?))
       UNION ALL
       SELECT m.invitedBy, 'admin' FROM workspaces w
         JOIN member m ON m.userId COLLATE utf8mb4_unicode_ci = w.owner_user_id
         WHERE w.id = ? AND m.invitedBy IS NOT NULL`,
        [workspaceId, workspaceId, workspaceId],
    );
    const legacyBest = new Map<string, WorkspaceRole>();
    for (const r of legacy as any[]) {
        if (!r.user_id) continue;
        const role = asRole(r.role);
        const cur = legacyBest.get(r.user_id);
        if (!cur || ROLE_RANK[role] < ROLE_RANK[cur]) legacyBest.set(r.user_id, role);
    }
    // same rule as resolveWorkspaceAccess: a backfilled row only counts while the legacy rules still admit the user
    const byUser = new Map<string, WorkspaceRole>();
    for (const r of tableRows) {
        if (r.source === BACKFILL_SOURCE && !legacyBest.has(r.user_id)) continue;
        byUser.set(r.user_id, r.role);
    }
    for (const [userId, role] of legacyBest) if (!byUser.has(userId)) byUser.set(userId, role);
    return [...byUser].map(([user_id, role]) => ({ user_id, role }));
}

/**
 * Drop table rows that the legacy revocation paths (org member removed, workspace assignments replaced) have
 * just revoked in user_profiles. Without this a backfilled row would keep granting access that the legacy rules
 * no longer give. Owner rows are never touched here. Best effort: never throws, and does nothing when the
 * table is missing.
 */
export async function revokeWorkspaceMemberRows(userId: string, workspaceIds: string[], log?: Logger): Promise<void> {
    if (!userId || workspaceIds.length === 0) return;
    try {
        await execute(
            `DELETE FROM workspace_members WHERE user_id = ? AND role IN ('member','viewer') AND workspace_id IN (${workspaceIds.map(() => "?").join(",")})`,
            [userId, ...workspaceIds],
        );
    } catch (err: any) {
        if (!tableMissing(err)) log?.warn?.({ err: err?.message }, "[WORKSPACE_ROLE] could not revoke workspace_members rows");
    }
}

/**
 * When a person leaves the organisation, the inviter's access to the workspaces that person owns (the
 * "owned by someone I invited" rule, which vanishes with their member row) must go too. Only rows the backfill
 * derived from that rule are removed; an admin set explicitly later stays.
 */
export async function revokeInviterRowsForOwner(ownerUserId: string, log?: Logger): Promise<void> {
    if (!ownerUserId) return;
    try {
        await execute(
            `DELETE wm FROM workspace_members wm
         JOIN workspaces w ON w.id = wm.workspace_id
         WHERE w.owner_user_id = ? AND wm.role = 'admin' AND wm.source = 'backfill'`,
            [ownerUserId],
        );
    } catch (err: any) {
        if (!tableMissing(err)) log?.warn?.({ err: err?.message }, "[WORKSPACE_ROLE] could not revoke inviter rows");
    }
}
