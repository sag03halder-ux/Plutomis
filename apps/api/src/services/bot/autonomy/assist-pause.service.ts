/**
 * Assist switched off for one campaign (migration 54, bot_assist_pauses). The campaign keeps drafting for a person to approve; only the
 * automatic sending stops. Caused by too many bad marks in the sampled list; a person resumes it (owner or admin).
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { forbidden, notFound } from "../errors.js";
import type { BotCtx } from "../config-store.js";
import { isAdmin } from "../roles.js";
import { recordAutonomyEvent } from "./events.service.js";

export type AssistPause = { id: string; campaign_id: string; reason: string; detail: string | null; created_at: string };

const toPause = (r: any): AssistPause => ({ id: r.id, campaign_id: r.campaign_id, reason: r.reason, detail: r.detail ?? null, created_at: new Date(r.created_at).toISOString() });

export async function getActiveAssistPause(workspaceId: string, campaignId: string): Promise<AssistPause | null> {
    const r = (await queryOne(`SELECT * FROM bot_assist_pauses WHERE workspace_id = ? AND campaign_id = ? AND resumed_at IS NULL ORDER BY created_at DESC LIMIT 1`, [workspaceId, campaignId])) as any;
    return r ? toPause(r) : null;
}

/** Pauses Assist for the campaign unless it is already paused. Returns the pause and whether this call created it. */
export async function pauseAssist(workspaceId: string, campaignId: string, reason: string, detail: string | null): Promise<{ pause: AssistPause; created: boolean }> {
    const existing = await getActiveAssistPause(workspaceId, campaignId);
    if (existing) return { pause: existing, created: false };
    const id = randomUUID();
    await execute(`INSERT INTO bot_assist_pauses (id, workspace_id, campaign_id, reason, detail) VALUES (?, ?, ?, ?, ?)`, [id, workspaceId, campaignId, reason, detail?.slice(0, 500) ?? null]);
    await recordAutonomyEvent({ workspaceId, campaignId, kind: "assist_paused", detail: { reason, detail } });
    return { pause: toPause((await queryOne(`SELECT * FROM bot_assist_pauses WHERE workspace_id = ? AND id = ?`, [workspaceId, id])) as any), created: true };
}

/** Owner or admin resumes Assist for the campaign. 404 for a foreign or missing campaign; false when there was nothing to resume. */
export async function resumeAssist(ctx: BotCtx, campaignId: string): Promise<boolean> {
    if (!isAdmin(ctx)) throw forbidden("Only workspace owners and admins can resume Assist");
    const camp = await queryOne(`SELECT id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, ctx.workspaceId]);
    if (!camp) throw notFound("Campaign");
    const res = await execute(`UPDATE bot_assist_pauses SET resumed_at = NOW(3), resumed_by = ? WHERE workspace_id = ? AND campaign_id = ? AND resumed_at IS NULL`, [ctx.userId, ctx.workspaceId, campaignId]);
    const resumed = (res?.affectedRows ?? 0) > 0;
    if (resumed) await recordAutonomyEvent({ workspaceId: ctx.workspaceId, campaignId, kind: "assist_resumed", detail: { by: ctx.userId } });
    return resumed;
}
