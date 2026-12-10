/**
 * Kill switches (migration 44): `workspaces.bot_paused` and `campaigns.bot_paused`. Pausing cancels the pending replies of that scope and
 * is checked by the cron and the manual route; resuming does not bring cancelled replies back (they would be stale).
 */
import { execute, queryOne } from "@plutomis/db";
import { recordActivity } from "../activity.service.js";
import { cancelPendingForScope } from "./bot-queue.service.js";

export type PauseState = { paused: boolean; paused_at: Date | string | null; paused_by: string | null };

export async function getWorkspacePause(workspaceId: string): Promise<PauseState> {
    const row = (await queryOne(`SELECT bot_paused, bot_paused_at, bot_paused_by FROM workspaces WHERE id = ? LIMIT 1`, [workspaceId])) as any;
    return { paused: !!Number(row?.bot_paused ?? 0), paused_at: row?.bot_paused_at ?? null, paused_by: row?.bot_paused_by ?? null };
}

/** Returns null when the campaign is not in the workspace. */
export async function getCampaignPause(workspaceId: string, campaignId: string): Promise<PauseState | null> {
    const row = (await queryOne(`SELECT bot_paused, bot_paused_at, bot_paused_by FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId])) as any;
    if (!row) return null;
    return { paused: !!Number(row.bot_paused ?? 0), paused_at: row.bot_paused_at ?? null, paused_by: row.bot_paused_by ?? null };
}

async function audit(workspaceId: string, userId: string, entity: { type: "campaign"; id: string } | null, paused: boolean, cancelled: number) {
    if (!entity) return; // there is no workspace entity type; the workspace switch is stored with who and when on the row
    try {
        await recordActivity(null, {
            workspace_id: workspaceId, ...(userId.startsWith("system:") ? { actor_type: "system" as const, actor_id: null } : { actor_type: "user" as const, actor_id: userId }), entity, action: "updated",
            payload: { change: paused ? "bot_paused" : "bot_resumed", cancelled_replies: cancelled },
            source: "bot_switch", source_ref: `${entity.id}:${paused ? "pause" : "resume"}:${Date.now()}`,
        });
    } catch {
        /* best effort */
    }
}

export async function setWorkspacePause(workspaceId: string, userId: string, paused: boolean): Promise<{ paused: boolean; cancelled: number }> {
    await execute(`UPDATE workspaces SET bot_paused = ?, bot_paused_at = ${paused ? "NOW(3)" : "NULL"}, bot_paused_by = ? WHERE id = ?`, [paused ? 1 : 0, paused ? userId : null, workspaceId]);
    const cancelled = paused ? await cancelPendingForScope(workspaceId, null, "AI replies paused for the workspace") : 0;
    await audit(workspaceId, userId, null, paused, cancelled);
    return { paused, cancelled };
}

export async function setCampaignPause(workspaceId: string, campaignId: string, userId: string, paused: boolean): Promise<{ paused: boolean; cancelled: number } | null> {
    const res = await execute(
        `UPDATE campaigns SET bot_paused = ?, bot_paused_at = ${paused ? "NOW(3)" : "NULL"}, bot_paused_by = ? WHERE id = ? AND workspace_id = ?`,
        [paused ? 1 : 0, paused ? userId : null, campaignId, workspaceId],
    );
    const exists = (res?.affectedRows ?? 0) > 0 || !!(await getCampaignPause(workspaceId, campaignId));
    if (!exists) return null;
    const cancelled = paused ? await cancelPendingForScope(workspaceId, campaignId, "AI replies paused for the campaign") : 0;
    await audit(workspaceId, userId, { type: "campaign", id: campaignId }, paused, cancelled);
    return { paused, cancelled };
}
