/**
 * feed_activity (migration 57): the log of what the feed automation did or decided, plus the per-account status the Engagement page
 * shows. Writers are best-effort: nothing here may change or fail a feed automation run, so every write is wrapped and only logged.
 * Every read is scoped by workspace_id; a settings id from another workspace answers like a missing one.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { deriveFeedStatus, entryFromActionResult, type FeedActivityEntry, type FeedStatus } from "../lib/feed-activity.js";

type Log = { warn?: (...a: any[]) => void } | undefined;

export interface ActivityTarget {
    id: string;
    workspace_id: string | null;
    linkedin_account_id?: string | null;
}

const MAX_PAGE = 100;

/**
 * Writes one entry. A skip with the same reason as the previous row of that account is folded into it (repeat_count + 1, last_seen_at
 * moves) so a skipped check every 15 minutes is one line, not 96 a day. Also stamps the account's last outcome on its settings row.
 * Never throws.
 */
export async function recordFeedActivity(target: ActivityTarget, entry: FeedActivityEntry, log?: Log, now: Date = new Date()): Promise<void> {
    if (!target?.id || !target.workspace_id) return;
    try {
        if (entry.outcome === "skipped") {
            const last = await queryOne(
                `SELECT id, outcome, reason_code FROM feed_activity WHERE workspace_id = ? AND settings_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 1`,
                [target.workspace_id, target.id],
            );
            if (last && last.outcome === "skipped" && (last.reason_code ?? null) === (entry.reason_code ?? null)) {
                await execute(`UPDATE feed_activity SET repeat_count = repeat_count + 1, last_seen_at = ? WHERE id = ? AND workspace_id = ?`, [now, last.id, target.workspace_id]);
                await stamp(target, entry, now);
                return;
            }
        }
        await execute(
            `INSERT INTO feed_activity (id, workspace_id, settings_id, linkedin_account_id, occurred_at, last_seen_at, outcome, reason_code, repeat_count,
                                        post_urn, post_url, post_author, post_excerpt, comment_text, liked, error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
            [
                randomUUID(), target.workspace_id, target.id, target.linkedin_account_id ?? "", now, now, entry.outcome, entry.reason_code ?? null,
                entry.post_urn ?? null, entry.post_url ?? null, entry.post_author ?? null, entry.post_excerpt ?? null, entry.comment_text ?? null,
                entry.liked ? 1 : 0, entry.error ?? null,
            ],
        );
        await stamp(target, entry, now);
    } catch (err) {
        log?.warn?.({ err: String((err as Error)?.message ?? err), settings_id: target.id }, "[FEED_ACTIVITY] could not record activity (ignored)");
    }
}

async function stamp(target: ActivityTarget, entry: FeedActivityEntry, now: Date) {
    await execute(
        `UPDATE feed_automation_settings SET last_outcome = ?, last_reason = ?, last_checked_at = ? WHERE id = ? AND workspace_id = ?`,
        [entry.outcome, entry.reason_code ?? null, now, target.id, target.workspace_id],
    );
}

/** Records what an action run returned (or the error it threw). */
export async function recordActionResult(target: ActivityTarget, result: any, log?: Log): Promise<void> {
    const entry = entryFromActionResult(result);
    if (entry) await recordFeedActivity(target, entry, log);
}

export async function recordActionError(target: ActivityTarget, error: unknown, log?: Log): Promise<void> {
    await recordFeedActivity(target, { outcome: "failed", reason_code: "unexpected_error", error: String((error as Error)?.message ?? error).slice(0, 500) }, log);
}

// ─── Reads ────────────────────────────────────────────────────────────────────────────────────────

export interface ActivityFilters {
    settingsId?: string | null;
    outcome?: string | null;
    sinceDays?: number | null;
    search?: string | null;
    limit?: number;
    cursor?: string | null;
}

function encodeCursor(row: { occurred_at: Date | string; id: string }) {
    const ms = new Date(row.occurred_at as any).getTime();
    return Buffer.from(`${ms}:${row.id}`).toString("base64url");
}
function decodeCursor(cursor: string): { at: Date; id: string } | null {
    try {
        const [ms, id] = Buffer.from(cursor, "base64url").toString("utf8").split(":");
        const n = Number(ms);
        if (!Number.isFinite(n) || !id) return null;
        return { at: new Date(n), id };
    } catch {
        return null;
    }
}

export async function settingsInWorkspace(workspaceId: string, settingsId: string): Promise<boolean> {
    const row = await queryOne(`SELECT id FROM feed_automation_settings WHERE id = ? AND workspace_id = ? LIMIT 1`, [settingsId, workspaceId]);
    return !!row;
}

export async function listFeedActivity(workspaceId: string, f: ActivityFilters) {
    const where = ["workspace_id = ?"];
    const params: any[] = [workspaceId];
    if (f.settingsId) { where.push("settings_id = ?"); params.push(f.settingsId); }
    if (f.outcome) { where.push("outcome = ?"); params.push(f.outcome); }
    if (f.sinceDays && f.sinceDays > 0) { where.push("last_seen_at >= ?"); params.push(new Date(Date.now() - f.sinceDays * 86_400_000)); }
    if (f.search && f.search.trim()) {
        const like = `%${f.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        where.push("(comment_text LIKE ? OR post_author LIKE ? OR post_excerpt LIKE ?)");
        params.push(like, like, like);
    }
    const totalRow = await queryOne(`SELECT COUNT(*) AS n FROM feed_activity WHERE ${where.join(" AND ")}`, params);
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 25), 1), MAX_PAGE);
    const pageWhere = [...where];
    const pageParams = [...params];
    const cur = f.cursor ? decodeCursor(f.cursor) : null;
    if (cur) {
        pageWhere.push("(occurred_at < ? OR (occurred_at = ? AND id < ?))");
        pageParams.push(cur.at, cur.at, cur.id);
    }
    const rows: any[] = await query(
        `SELECT * FROM feed_activity WHERE ${pageWhere.join(" AND ")} ORDER BY occurred_at DESC, id DESC LIMIT ${limit + 1}`,
        pageParams,
    );
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(formatActivity);
    return { items, total: Number(totalRow?.n ?? 0), next_cursor: hasMore ? encodeCursor(rows[limit - 1]) : null };
}

export function formatActivity(r: any) {
    const iso = (v: any) => (v ? new Date(v).toISOString() : null);
    return {
        id: r.id,
        settings_id: r.settings_id,
        linkedin_account_id: r.linkedin_account_id,
        occurred_at: iso(r.occurred_at),
        last_seen_at: iso(r.last_seen_at),
        outcome: r.outcome,
        reason_code: r.reason_code ?? null,
        repeat_count: Number(r.repeat_count ?? 1),
        post_urn: r.post_urn ?? null,
        post_url: r.post_url ?? null,
        post_author: r.post_author ?? null,
        post_excerpt: r.post_excerpt ?? null,
        comment_text: r.comment_text ?? null,
        liked: Boolean(r.liked),
        error: r.error ?? null,
    };
}

export interface FeedAccountStatus extends FeedStatus {
    settings_id: string;
    linkedin_account_id: string;
    week: { posted: number; skipped: number; failed: number };
    last_comment_at: string | null;
}

/** One status per settings row of the workspace: derived live from the row and its LinkedIn account, plus the last 7 days of the log. */
export async function listFeedStatus(workspaceId: string, now: Date = new Date()): Promise<FeedAccountStatus[]> {
    const settings: any[] = await query(`SELECT * FROM feed_automation_settings WHERE workspace_id = ?`, [workspaceId]);
    if (settings.length === 0) return [];
    const accountIds = [...new Set(settings.map((s) => s.linkedin_account_id).filter(Boolean))];
    const accounts: any[] = accountIds.length
        ? await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND id IN (${accountIds.map(() => "?").join(",")}))`, [workspaceId, ...accountIds])
        : [];
    const since = new Date(now.getTime() - 7 * 86_400_000);
    const weekRows: any[] = await query(
        `SELECT settings_id, outcome, SUM(repeat_count) AS n, MAX(occurred_at) AS last_at
           FROM feed_activity WHERE workspace_id = ? AND last_seen_at >= ? GROUP BY settings_id, outcome`,
        [workspaceId, since],
    );
    const lastPosted: any[] = await query(
        `SELECT settings_id, MAX(occurred_at) AS last_at FROM feed_activity WHERE workspace_id = ? AND outcome = 'posted' GROUP BY settings_id`,
        [workspaceId],
    );
    return settings.map((s) => {
        const account = accounts.find((a) => a.id === s.linkedin_account_id) ?? null;
        const week = { posted: 0, skipped: 0, failed: 0 };
        for (const r of weekRows) if (r.settings_id === s.id && r.outcome in week) (week as any)[r.outcome] = Number(r.n) || 0;
        const last = lastPosted.find((r) => r.settings_id === s.id);
        return {
            settings_id: s.id,
            linkedin_account_id: s.linkedin_account_id,
            ...deriveFeedStatus(s, account, now),
            week,
            last_comment_at: last?.last_at ? new Date(last.last_at).toISOString() : null,
        };
    });
}
