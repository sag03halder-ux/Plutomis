/**
 * GET /api/v1/me/mobile/summary: the handful of numbers the app's icon badge and the home screen widgets need, in one cheap read.
 * Names and counts only. Scoped to the caller and the verified workspace. Reuses the "Needs you" ranking of the Today page (getAttention, cached for a few seconds).
 */
import { query, queryOne } from "@plutomis/db";
import { getAttention } from "../dashboard/attention.service.js";

export type MobileSummary = {
    generated_at: string;
    unread_notifications: number;
    /** Items on the Today "Needs you" list (the same ranking, so the badge and the list agree). */
    needs_you: number;
    drafts_waiting: number;
    plans_waiting: number;
    actions_to_approve: number;
    replies_today: number;
    next_meeting: { id: string; starts_at: string; attendee_name: string; company: string | null } | null;
};

const n = (r: any, k = "n") => Number(r?.[k] ?? 0) || 0;
const iso = (v: unknown) => (v instanceof Date ? v : new Date(`${String(v).replace(" ", "T")}${String(v).includes("Z") ? "" : "Z"}`)).toISOString();
const toDb = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

export async function getMobileSummary(ctx: { workspaceId: string; userId: string; role: string }, now = Date.now()): Promise<MobileSummary> {
    const actionable = ctx.role !== "viewer";
    const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
        try {
            return await fn();
        } catch {
            return fallback;
        }
    };
    const today = new Date(now).toISOString().slice(0, 10);
    const [unread, attention, drafts, plans, actions, metrics, next] = await Promise.all([
        safe(async () => n(await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND (workspace_id = ? OR workspace_id IS NULL) AND \`read\` = 0`, [ctx.userId, ctx.workspaceId])), 0),
        actionable ? safe(async () => (await getAttention(ctx)).total, 0) : Promise.resolve(0),
        actionable ? safe(async () => n(await queryOne(`SELECT COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ? AND status = 'pending'`, [ctx.workspaceId])), 0) : Promise.resolve(0),
        actionable ? safe(async () => n(await queryOne(`SELECT COUNT(*) AS n FROM copilot_plans WHERE workspace_id = ? AND user_id = ? AND status = 'draft'`, [ctx.workspaceId, ctx.userId])), 0) : Promise.resolve(0),
        actionable ? safe(async () => n(await queryOne(`SELECT COUNT(*) AS n FROM meeting_note_actions a JOIN meeting_recordings r ON r.id = a.note_id WHERE a.workspace_id = ? AND r.created_by = ? AND a.status = 'proposed'`, [ctx.workspaceId, ctx.userId])), 0) : Promise.resolve(0),
        safe(async () => (await query(`SELECT daily_metrics FROM campaign_metrics WHERE workspace_id = ? ORDER BY last_updated DESC LIMIT 500`, [ctx.workspaceId])) as any[], [] as any[]),
        safe(async () => (await queryOne(
            `SELECT b.id, b.starts_at, b.attendee_name, l.current_company FROM bookings b LEFT JOIN leads l ON l.id = b.lead_id AND l.workspace_id = b.workspace_id WHERE b.workspace_id = ? AND b.host_user_id = ? AND b.status = 'confirmed' AND b.ends_at > ? ORDER BY b.starts_at LIMIT 1`,
            [ctx.workspaceId, ctx.userId, toDb(now)],
        )) as any, null),
    ]);
    let replies = 0;
    for (const m of metrics) {
        try {
            const days = JSON.parse(String(m.daily_metrics || "[]"));
            if (Array.isArray(days)) replies += Number(days.find((d: any) => d?.date === today)?.replies ?? 0) || 0;
        } catch {
            /* a damaged row counts as zero */
        }
    }
    return {
        generated_at: new Date(now).toISOString(),
        unread_notifications: unread,
        needs_you: attention,
        drafts_waiting: drafts,
        plans_waiting: plans,
        actions_to_approve: actions,
        replies_today: replies,
        next_meeting: next?.id ? { id: String(next.id), starts_at: iso(next.starts_at), attendee_name: String(next.attendee_name ?? ""), company: next.current_company ? String(next.current_company) : null } : null,
    };
}
