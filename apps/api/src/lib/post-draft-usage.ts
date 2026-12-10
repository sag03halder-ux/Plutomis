import { execute, queryOne } from "@plutomis/db";

/**
 * Daily counter of AI post drafts (trend drafts, Refine, Compose "Draft with AI"), one row per workspace per UTC day (migration 197).
 * It is NOT the lead analysis tracker (ml_processing_tracker): that job counts leads and rewrites its own daily_quota, which used to
 * block post writing after about 14 analysed leads.
 */

/** The day a draft counts on: the UTC date, same day boundary as before. */
export function postDraftDayKey(d: Date = new Date()): string {
    return d.toISOString().slice(0, 10);
}

/**
 * Takes one draft slot for the day if fewer than `limit` are used. One conditional UPDATE under the row lock, so two requests at the
 * limit cannot both get a slot. Returns true when the slot was taken.
 */
export async function reservePostDraftSlot(workspaceId: string, day: string, limit: number): Promise<boolean> {
    // the row must exist for the conditional UPDATE; a concurrent first request just finds it there
    await execute(
        `INSERT INTO post_draft_daily_usage (workspace_id, usage_date, drafts) VALUES (?, ?, 0)
         ON DUPLICATE KEY UPDATE workspace_id = workspace_id`,
        [workspaceId, day],
    );
    const r = await execute(
        `UPDATE post_draft_daily_usage SET drafts = drafts + 1 WHERE workspace_id = ? AND usage_date = ? AND drafts < ?`,
        [workspaceId, day, limit],
    );
    return (r?.affectedRows ?? 0) === 1;
}

/** Gives a slot back (the model failed or the request stopped before a draft came out). Never goes below zero. */
export async function releasePostDraftSlot(workspaceId: string, day: string): Promise<void> {
    await execute(
        `UPDATE post_draft_daily_usage SET drafts = drafts - 1 WHERE workspace_id = ? AND usage_date = ? AND drafts > 0`,
        [workspaceId, day],
    );
}

/** Drafts counted for the workspace on that day. */
export async function postDraftsUsed(workspaceId: string, day: string): Promise<number> {
    const row: any = await queryOne(`SELECT drafts FROM post_draft_daily_usage WHERE workspace_id = ? AND usage_date = ? LIMIT 1`, [workspaceId, day]);
    return Number(row?.drafts ?? 0);
}

/** What the person sees when the day's drafts are used up. */
export function postDraftLimitMessage(limit: number): string {
    return `This workspace has used its ${limit} AI post drafts for today. The limit resets at midnight UTC.`;
}
