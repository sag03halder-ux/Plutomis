import { commentsToday } from "./feed-activity.js";

function toIso(value) {
    if (!value)
        return value ?? null;
    return value instanceof Date ? value.toISOString() : String(value);
}
function serializeJsonField(value) {
    if (value === null || value === undefined)
        return null;
    if (typeof value === "string")
        return value;
    try {
        return JSON.stringify(value);
    }
    catch {
        return String(value);
    }
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatFeedAutomationSettingsForLegacy(row) {
    const createdAt = toIso(row.created_at);
    const updatedAt = toIso(row.updated_at);
    return {
        id: row.id,
        $id: row.id,
        workspace_id: row.workspace_id,
        keywords: serializeJsonField(row.keywords),
        is_active: Boolean(row.is_active),
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
        linkedin_account_id: row.linkedin_account_id,
        min_likes: row.min_likes ?? 0,
        max_likes: row.max_likes ?? null,
        min_comments: row.min_comments ?? 0,
        max_comments: row.max_comments ?? null,
        daily_interaction_limit: row.daily_interaction_limit ?? 10,
        // The counter belongs to the day of last_run_date (UTC). After midnight, before the next run, today is 0, not yesterday's count.
        interactions_today: commentsToday(row),
        last_run_date: toIso(row.last_run_date),
        last_outcome: row.last_outcome ?? null,
        last_reason: row.last_reason ?? null,
        last_checked_at: toIso(row.last_checked_at),
        schedule_timezone: row.schedule_timezone ?? "UTC",
        working_hours: row.working_hours ?? null,
        ai_prompt: row.ai_prompt ?? null,
        tag_author: Number(row.tag_author ?? 0) === 1,
        commented_posts: row.commented_posts ?? null,
        lead_sheet_id: row.lead_sheet_id ?? "",
    };
}
