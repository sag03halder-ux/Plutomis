/**
 * Edit or cancel an approved AI post before it goes out.
 *
 * Approving an AI draft (approve-to-scheduled.service.ts) copies it into a scheduled_posts row and points generated_posts.scheduled_post_id at
 * it. The publisher (queues/cron-publish-posts.job.ts) only reads that row: it selects rows that are `scheduled` and due, then claims each one
 * with `UPDATE ... SET status = 'publishing' WHERE status = 'scheduled'`. So:
 *
 *   - Edit changes the row (and the AI post, so both say the same) only while the row is still `scheduled` AND its current time is more than a
 *     minute away. The publisher reads the text before it claims a row, so a row that is already due could be sent with the old text; a row
 *     that is not due yet cannot have been read. A new time must also be more than a minute away.
 *   - Cancel removes the copy only while it is still `scheduled` (once the publisher has claimed it, it is too late) and sends the AI post back
 *     to the drafts, where it can be approved again. The copy is deleted, not marked cancelled: it was only ever a copy of the AI post, and a
 *     cancelled copy would show up in Posts as a separate post nobody wrote. The history row keeps what was cancelled.
 *
 * Everything is scoped to the caller's workspace. Nothing here changes limits, quotas or publishing rules.
 */
import { query, queryOne, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { htmlToPlainText } from "./approve-to-scheduled.service.js";

/** A post due within this window may already have been read by the publisher, so it can no longer be edited. */
export const EDIT_CUTOFF_MS = 60_000;

export type ScheduledAiPostFailure =
    | "not_found"
    | "not_scheduled"
    | "too_late"
    | "time_in_past"
    | "empty_content"
    | "linkedin_account_not_found"
    | "linkedin_account_workspace_mismatch"
    | "linkedin_account_not_active";

export interface EditScheduledAiPostInput {
    content?: string;
    scheduled_for?: Date;
    timezone?: string;
    linkedin_account_id?: string;
    external_link?: string | null;
}

type Result = { ok: true } | { ok: false; reason: ScheduledAiPostFailure };

async function loadScheduled(workspaceId: string, id: string) {
    const gen: any = await queryOne(
        `SELECT id, status, scheduled_post_id, scheduled_for, trend_id, template_id FROM generated_posts WHERE id = ? AND workspace_id = ? LIMIT 1`,
        [id, workspaceId],
    );
    if (!gen) return { error: "not_found" as const };
    if (gen.status !== "scheduled" || !gen.scheduled_post_id) return { error: "not_scheduled" as const };
    return { gen };
}

async function history(workspaceId: string, gen: any, action: string, newStatus: string, metadata: Record<string, unknown>) {
    await execute(
        `INSERT INTO post_generation_history
           (id, workspace_id, generated_post_id, trend_id, template_id, action, previous_status, new_status, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, NOW(3))`,
        [randomUUID(), workspaceId, gen.id, gen.trend_id ?? null, gen.template_id ?? null, action, newStatus, JSON.stringify(metadata)],
    );
}

export async function editScheduledAiPost(
    workspaceId: string,
    id: string,
    input: EditScheduledAiPostInput,
    now: Date = new Date(),
): Promise<Result> {
    const loaded = await loadScheduled(workspaceId, id);
    if ("error" in loaded) return { ok: false, reason: loaded.error as ScheduledAiPostFailure };
    const { gen } = loaded;
    const cutoff = new Date(now.getTime() + EDIT_CUTOFF_MS);

    const text = input.content !== undefined ? htmlToPlainText(input.content) : undefined;
    if (text !== undefined && !text.trim()) return { ok: false, reason: "empty_content" };
    if (input.scheduled_for && input.scheduled_for <= cutoff) return { ok: false, reason: "time_in_past" };

    if (input.linkedin_account_id !== undefined) {
        const account: any = await queryOne(
            `SELECT id, workspace_id, status FROM linkedin_accounts WHERE removed_at IS NULL AND id = ? LIMIT 1`,
            [input.linkedin_account_id],
        );
        if (!account) return { ok: false, reason: "linkedin_account_not_found" };
        if (account.workspace_id && account.workspace_id !== workspaceId) return { ok: false, reason: "linkedin_account_workspace_mismatch" };
        if (account.status && account.status !== "active") return { ok: false, reason: "linkedin_account_not_active" };
    }

    const set: string[] = ["updated_at = ?"];
    const params: unknown[] = [now];
    if (text !== undefined) { set.push("text = ?"); params.push(text); }
    if (input.scheduled_for) { set.push("scheduled_time = ?"); params.push(input.scheduled_for); }
    if (input.timezone !== undefined) { set.push("timezone = ?"); params.push(input.timezone); }
    if (input.linkedin_account_id !== undefined) { set.push("linkedin_account_id = ?"); params.push(input.linkedin_account_id); }
    if (input.external_link !== undefined) { set.push("external_link = ?"); params.push(input.external_link || null); }

    // The guard and the change are one statement: a row the publisher claimed, or one that is due, is left alone.
    const res: any = await execute(
        `UPDATE scheduled_posts SET ${set.join(", ")}
          WHERE id = ? AND workspace_id = ? AND status = 'scheduled' AND scheduled_time > ?`,
        [...params, gen.scheduled_post_id, workspaceId, cutoff],
    );
    if (!res?.affectedRows) return { ok: false, reason: "too_late" };

    const genSet: string[] = ["updated_at = NOW(3)"];
    const genParams: unknown[] = [];
    if (text !== undefined) { genSet.push("content = ?"); genParams.push(text); }
    if (input.scheduled_for) { genSet.push("scheduled_for = ?"); genParams.push(input.scheduled_for); }
    if (input.linkedin_account_id !== undefined) { genSet.push("linkedin_account_id = ?"); genParams.push(input.linkedin_account_id); }
    await execute(`UPDATE generated_posts SET ${genSet.join(", ")} WHERE id = ? AND workspace_id = ?`, [...genParams, gen.id, workspaceId]);

    await history(workspaceId, gen, "edited", "scheduled", {
        scheduled_post_id: gen.scheduled_post_id,
        fields: Object.keys(input).filter((k) => (input as any)[k] !== undefined),
        ...(input.scheduled_for ? { scheduled_for: input.scheduled_for.toISOString() } : {}),
    });
    return { ok: true };
}

export async function unscheduleAiPost(workspaceId: string, id: string): Promise<Result> {
    const loaded = await loadScheduled(workspaceId, id);
    if ("error" in loaded) return { ok: false, reason: loaded.error as ScheduledAiPostFailure };
    const { gen } = loaded;

    const res: any = await execute(
        `DELETE FROM scheduled_posts WHERE id = ? AND workspace_id = ? AND status = 'scheduled'`,
        [gen.scheduled_post_id, workspaceId],
    );
    if (!res?.affectedRows) {
        // Still there: the publisher has it (publishing, published, failed) or it was cancelled elsewhere. Gone: a cancel that stopped half way,
        // so finish it.
        const rows: any[] = await query(`SELECT status FROM scheduled_posts WHERE id = ? LIMIT 1`, [gen.scheduled_post_id]);
        if (rows.length) return { ok: false, reason: "too_late" };
    }

    await execute(
        `UPDATE generated_posts SET status = 'draft', scheduled_post_id = NULL, scheduled_for = NULL, updated_at = NOW(3)
          WHERE id = ? AND workspace_id = ? AND status = 'scheduled'`,
        [gen.id, workspaceId],
    );
    await history(workspaceId, gen, "unscheduled", "draft", {
        scheduled_post_id: gen.scheduled_post_id,
        scheduled_for: gen.scheduled_for ? new Date(gen.scheduled_for).toISOString() : null,
    });
    return { ok: true };
}
