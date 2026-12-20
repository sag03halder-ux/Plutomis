/**
 * What Pluto created (migration 69): the source of the "Created by <name>" badge and the "AI-created" filter. Written by the pipeline when
 * a creation tool returns `aiCreated` (only while the workspace setting ai_marking is on), read by the lists, removed when the creation is undone.
 */
import type { Db } from "../business-profile/profile.service.js";

export const AI_CREATED_TYPES = ["campaign", "lead_sheet", "template", "doc", "booking_link"] as const;
export type AiCreatedType = (typeof AI_CREATED_TYPES)[number];

export type AiCreatedRef = { entity_type: string; entity_id: string; plan_id: string | null; created_by: string; created_at: string };

export async function markAiCreated(db: Db, a: { workspaceId: string; userId: string; entityType: string; entityId: string; planId?: string | null; actionId?: string | null }): Promise<void> {
    await db.execute(
        `INSERT IGNORE INTO ai_created_objects (workspace_id, entity_type, entity_id, plan_id, action_id, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
        [a.workspaceId, a.entityType, a.entityId, a.planId ?? null, a.actionId ?? null, a.userId],
    );
}

export async function unmarkAiCreated(db: Db, workspaceId: string, entityType: string, entityId: string): Promise<void> {
    await db.execute(`DELETE FROM ai_created_objects WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`, [workspaceId, entityType, entityId]);
}

/** Every marked object of one type in the workspace (the lists are small; the page filters client side), or just the given ids. */
export async function listAiCreated(db: Db, workspaceId: string, entityType: string, ids?: string[]): Promise<AiCreatedRef[]> {
    const params: any[] = [workspaceId, entityType];
    let extra = "";
    if (ids && ids.length > 0) {
        extra = ` AND entity_id IN (${ids.slice(0, 500).map(() => "?").join(",")})`;
        params.push(...ids.slice(0, 500));
    }
    const rows = (await db.query(`SELECT entity_type, entity_id, plan_id, created_by, created_at FROM ai_created_objects WHERE workspace_id = ? AND entity_type = ?${extra} ORDER BY created_at DESC LIMIT 1000`, params)) as any[];
    return rows.map((r) => ({ entity_type: r.entity_type, entity_id: r.entity_id, plan_id: r.plan_id ?? null, created_by: r.created_by, created_at: new Date(r.created_at).toISOString() }));
}
