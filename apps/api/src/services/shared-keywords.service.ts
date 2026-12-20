/**
 * THE keyword list of a workspace. Read by every engine and page that matches on keywords: Feed Automation (Engagement), the Trend monitors,
 * the Content Automation setup, the setup score, the Brain Check and Pluto.
 *
 * Source of truth: the Business Profile keywords (`business_keywords`), because the rest of the app already treats the profile as the
 * source of truth (services/business-profile/legacy-sync.ts, "PRECEDENCE") and it keeps the version history and the "who changed it".
 * Nothing is copied any more: the old per-engine lists (`feed_automation_settings.keywords`, `trend_monitors.keywords`) are not read for
 * matching, and `content_automation_settings.keywords` is only the fallback described below.
 *
 * Fallback: a workspace that has no Business Profile row at all (never saved a setup, or migration 67 is not applied) reads the setup row's own
 * list. A profile that exists with no keywords means "no keywords" (the person removed them), so nothing is resurrected from an old column.
 *
 * This file is read-only and light (no profile service import) so the engines can import it without pulling the write path in.
 * Writes: services/shared-keywords-write.service.ts.
 */
import { MAX_KEYWORDS, MAX_KEYWORD_LENGTH, normalizeKeywords, parseKeywordsColumn } from "../lib/content-automation.js";

export type ReadDb = { query: (sql: string, params?: any[]) => Promise<any[]> };

const tableMissing = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;

/** The keywords of a workspace, in the order the person arranged them. Never throws for a missing table (older databases). */
export async function getWorkspaceKeywords(db: ReadDb, workspaceId: string): Promise<string[]> {
    try {
        const rows = await db.query(`SELECT keyword FROM business_keywords WHERE workspace_id = ? ORDER BY position ASC, created_at ASC`, [workspaceId]);
        if (rows.length > 0) return normalizeKeywords(rows.map((r: any) => String(r.keyword)));
        const profile = await db.query(`SELECT workspace_id FROM business_profiles WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
        if (profile.length > 0) return [];
    } catch (err) {
        if (!tableMissing(err)) throw err;
    }
    try {
        const rows = await db.query(`SELECT keywords FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
        return parseKeywordsColumn(rows[0]?.keywords);
    } catch (err) {
        if (tableMissing(err)) return [];
        throw err;
    }
}

/** The same JSON text the legacy columns used, for API responses that still carry `keywords` on a monitor or feed row. */
export const keywordsJson = (list: string[]) => JSON.stringify(list);

/** What the Trends and Engagement pages show next to the list: the list, the limits, and who follows it. */
export async function loadKeywordsView(db: ReadDb, workspaceId: string) {
    const keywords = await getWorkspaceKeywords(db, workspaceId);
    const monitors = await db.query(`SELECT enabled FROM trend_monitors WHERE workspace_id = ?`, [workspaceId]);
    const feed = await db.query(`SELECT is_active FROM feed_automation_settings WHERE workspace_id = ?`, [workspaceId]);
    return {
        keywords,
        max: MAX_KEYWORDS,
        max_length: MAX_KEYWORD_LENGTH,
        used_by: {
            trends: { monitors: monitors.length, running: monitors.filter((m: any) => Number(m.enabled) === 1).length },
            engagement: { accounts: feed.length, running: feed.filter((f: any) => Number(f.is_active) === 1).length },
        },
    };
}
