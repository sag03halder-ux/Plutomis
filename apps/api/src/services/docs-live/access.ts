/**
 * Live docs: who may open which doc, in which mode. The same rules as the Docs routes:
 * workspace access through resolveWorkspaceAccess, a doc must belong to the workspace and not be deleted, a private doc is
 * visible only to its creator, viewers can only read, an archived doc is read only. A missing doc, a foreign doc and a doc
 * the user may not see all give the same answer (null).
 */
import { queryOne } from "@plutomis/db";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";

export type LiveAccess = { mode: "edit" | "view"; role: string; title: string; archived: boolean };

export async function resolveLiveAccess(workspaceId: string, userId: string, docId: string): Promise<LiveAccess | null> {
    if (!workspaceId || !userId || typeof docId !== "string" || docId.length === 0 || docId.length > 64) return null;
    const access = await resolveWorkspaceAccess(userId, workspaceId);
    if (!access) return null;
    const doc = (await queryOne(
        `SELECT title, archived_at FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND (visibility = 'workspace' OR created_by = ?) LIMIT 1`,
        [docId, workspaceId, userId],
    )) as any;
    if (!doc) return null;
    const archived = !!doc.archived_at;
    return { mode: access.role === "viewer" || archived ? "view" : "edit", role: access.role, title: doc.title ?? "", archived };
}

/** Is this Better Auth session still valid, and is the account in good standing? */
export async function sessionStillValid(sessionId: string, userId: string): Promise<boolean> {
    if (!sessionId) return false;
    const row = (await queryOne(
        `SELECT (s.expiresAt > NOW()) AS valid, u.banned AS banned FROM session s JOIN user u ON u.id = s.userId WHERE s.id = ? AND s.userId = ? LIMIT 1`,
        [sessionId, userId],
    )) as any;
    return !!row && Number(row.valid) === 1 && !row.banned;
}
