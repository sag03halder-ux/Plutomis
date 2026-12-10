/**
 * Plutomis Community: there are no paid seats. Every member of the workspace may connect LinkedIn and email accounts,
 * so the connect gate always allows and nothing is ever over a limit.
 */
import { queryOne } from "@plutomis/db";

export type AccountKind = "linkedin" | "email";

export type SeatCheck =
    | { ok: true }
    | { ok: false; status: 409; code: "seat_required" | "seat_limit_reached" | "no_seats_available"; message: string };

/** The organization a workspace belongs to. */
export async function resolveWorkspaceOrgId(workspaceId: string): Promise<string | null> {
    const ws = await queryOne(`SELECT organization_id FROM workspaces WHERE id = ? LIMIT 1`, [workspaceId]);
    return ws?.organization_id ? String(ws.organization_id) : null;
}

export async function checkConnectAllowed(_userId: string, _orgId: string | null, _kind: AccountKind): Promise<SeatCheck> {
    return { ok: true };
}

/** No seat-based limit on trend monitors: the caller keeps its own default. */
export async function monitorLimitForWorkspace(_workspaceId: string): Promise<number | null> {
    return null;
}

export async function isOverLimits(_userId: string, _orgId: string, _kind: AccountKind): Promise<boolean> {
    return false;
}
