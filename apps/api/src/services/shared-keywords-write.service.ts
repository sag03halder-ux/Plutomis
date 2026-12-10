/**
 * Writes of THE keyword list (see shared-keywords.service.ts for the read side and the choice of source).
 *
 *   setWorkspaceKeywords      the one write path for an edit made on the Trends page, the Engagement (Feed Automation) page or through the API
 *                             of either. It replaces the Business Profile keywords (with a profile version, like an edit on the profile page)
 *                             and, when the list really changed, asks the workspace's Trend monitor to look again. It never copies the list anywhere.
 *   reconcileManagedMonitor   makes sure the Content Automation setup points at a Trend monitor that exists (adopts one, or creates one,
 *                             switched OFF) when the pointer is dangling. Used when the Trends page loads.
 *
 * `db` is injected ({ query, queryOne, execute, transaction? }) so everything is unit-tested with a fake database and on a real one.
 */
import { randomUUID } from "node:crypto";
import { normalizeKeywords, pickMonitorToManage } from "../lib/content-automation.js";
import { commitChange, profileTablesMissing, writeKeywords, type Db, type CommitResult } from "./business-profile/profile.service.js";
import { getWorkspaceKeywords } from "./shared-keywords.service.js";

type Queues = { actionTrendMonitor?: { add: (name: string, data: any, opts?: any) => Promise<unknown> } } | null | undefined;
type Ctx = { workspaceId: string; userId: string; queues?: Queues; log?: any };

export const sameKeywordSet = (a: string[], b: string[]) => {
    const norm = (list: string[]) => JSON.stringify(list.map((k) => k.toLowerCase()).sort());
    return norm(a) === norm(b);
};

/**
 * Asks the workspace's managed Trend monitor to run again, but only when it is switched on. A person pressing Run still works the same way;
 * this only spares them waiting for the next scheduled pass after they changed the list. Failure to queue is logged, never thrown.
 */
export async function queueTrendRunAfterKeywordChange(db: Db, ctx: Pick<Ctx, "workspaceId" | "queues" | "log">) {
    try {
        const monitors = await db.query(`SELECT id, name, keywords, enabled, last_run_at, last_error, created_at FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at ASC`, [ctx.workspaceId]);
        if (monitors.length === 0) return;
        const ca = await db.queryOne(`SELECT trend_monitor_id FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [ctx.workspaceId]).catch(() => null);
        const pick = pickMonitorToManage(monitors, ca?.trend_monitor_id ?? null);
        if (pick.monitor && Number(pick.monitor.enabled) === 1) {
            await ctx.queues?.actionTrendMonitor?.add("action:trend-monitor-run", { monitor_id: pick.monitor.id }, { removeOnComplete: true, removeOnFail: 50, attempts: 1 });
        }
    } catch (err) {
        ctx.log?.warn?.({ err: String(err), workspace_id: ctx.workspaceId }, "[shared-keywords] failed to enqueue monitor run");
    }
}

export type SetKeywordsResult = { keywords: string[]; changed: boolean; version: number | null };

/**
 * Replaces the workspace keyword list. `note` is what the profile history shows ("Edited on the Trends page").
 * An empty list is allowed here (the engines then say "no keywords"); the setup page keeps its own rule that an engine cannot be switched on without any.
 */
export async function setWorkspaceKeywords(db: Db, ctx: Ctx, input: unknown, opts: { note?: string } = {}): Promise<SetKeywordsResult> {
    const next = normalizeKeywords(input);
    let result: CommitResult;
    try {
        result = await commitChange(db, { workspaceId: ctx.workspaceId, userId: ctx.userId }, { note: opts.note ?? "Edited the shared keywords" }, (tx) => writeKeywords(tx, ctx.workspaceId, next));
    } catch (err) {
        if (!profileTablesMissing(err)) throw err;
        // migration 67 not applied: the setup row's own list is the shared list (see getWorkspaceKeywords)
        await db.execute(`UPDATE content_automation_settings SET keywords = ? WHERE workspace_id = ?`, [JSON.stringify(next), ctx.workspaceId]);
        await queueTrendRunAfterKeywordChange(db, ctx);
        return { keywords: next, changed: true, version: null };
    }
    if (result.changed) await queueTrendRunAfterKeywordChange(db, ctx);
    return { keywords: await getWorkspaceKeywords(db, ctx.workspaceId), changed: result.changed, version: result.version };
}

export type ReconcileResult = { action: "none" | "relinked" | "adopted" | "created"; monitor_id: string | null };

/**
 * Trends works again when its managed monitor is gone. Only acts when the Content Automation setup points at a monitor id that no longer
 * exists (a dangling pointer): then it adopts an existing monitor (`pickMonitorToManage`), or, when the workspace has none, creates one that
 * follows the shared list and is OFF (a person switches it on; the setup save is what turns the Trends engine on). A pointer that was cleared on
 * purpose (the person deleted the monitor) is left alone, so a deleted monitor is not brought back.
 */
export async function reconcileManagedMonitor(db: Db, ctx: Pick<Ctx, "workspaceId" | "userId" | "log">): Promise<ReconcileResult> {
    const none: ReconcileResult = { action: "none", monitor_id: null };
    let ca: any;
    try {
        ca = await db.queryOne(`SELECT trend_monitor_id FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [ctx.workspaceId]);
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) return none;
        throw err;
    }
    const pointer: string | null = ca?.trend_monitor_id ?? null;
    if (!ca || !pointer) return none;
    const monitors = await db.query(`SELECT id, name, keywords, enabled, last_run_at, last_error, created_at FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at ASC`, [ctx.workspaceId]);
    if (monitors.some((m: any) => m.id === pointer)) return none;
    const pick = pickMonitorToManage(monitors, pointer);
    if (pick.action === "adopt" && pick.monitor) {
        await db.execute(`UPDATE content_automation_settings SET trend_monitor_id = ? WHERE workspace_id = ?`, [pick.monitor.id, ctx.workspaceId]);
        return { action: "adopted", monitor_id: pick.monitor.id };
    }
    const keywords = await getWorkspaceKeywords(db, ctx.workspaceId);
    if (keywords.length === 0) {
        // nothing to follow yet: clear the dangling pointer so it is not mistaken for a live one
        await db.execute(`UPDATE content_automation_settings SET trend_monitor_id = NULL WHERE workspace_id = ?`, [ctx.workspaceId]);
        return { action: "relinked", monitor_id: null };
    }
    const id = randomUUID();
    // one statement that inserts only while the workspace still has no monitor, so two page loads at once cannot create two
    const inserted: any = await db.execute(
        `INSERT INTO trend_monitors
           (id, workspace_id, user_id, name, keywords, sources, custom_rss_feeds, fetch_interval_hours,
            min_signal_score, min_item_count, max_items_per_run, trend_age_limit_hours, enabled, created_at, updated_at)
         SELECT ?, ?, ?, 'Content Automation', ?, '[]', NULL, 12, 50, 3, 50, 72, 0, NOW(3), NOW(3) FROM DUAL
          WHERE NOT EXISTS (SELECT 1 FROM trend_monitors WHERE workspace_id = ?)`,
        [id, ctx.workspaceId, ctx.userId, JSON.stringify(keywords), ctx.workspaceId],
    );
    if (inserted && Number(inserted.affectedRows) === 0) {
        // someone else created one a moment ago: point at theirs
        const now = await db.query(`SELECT id FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at ASC LIMIT 1`, [ctx.workspaceId]);
        if (now[0]) await db.execute(`UPDATE content_automation_settings SET trend_monitor_id = ? WHERE workspace_id = ?`, [now[0].id, ctx.workspaceId]);
        return { action: "adopted", monitor_id: now[0]?.id ?? null };
    }
    await db.execute(`UPDATE content_automation_settings SET trend_monitor_id = ? WHERE workspace_id = ?`, [id, ctx.workspaceId]);
    ctx.log?.info?.({ workspace_id: ctx.workspaceId, monitor_id: id }, "[shared-keywords] recreated the managed trend monitor");
    return { action: "created", monitor_id: id };
}
