/**
 * One automated comment per LinkedIn post per workspace (migration 194, 2026-11-20).
 *
 * The accounts of a workspace share one keyword list and usually one prompt, so they find the same posts. Each account used to remember
 * only its own commented posts, so two teammates commented on the same post with near-identical comments (it reads as a coordinated team or
 * a bot). Now:
 *   workspaceCommentedKeys  every post any account of the workspace commented on (all accounts' commented_posts, plus the claims)
 *   claimPost               taken right before the comment is written; the primary key makes it atomic, so of two accounts running at the
 *                           same moment only one gets the post
 *   releasePostClaim        when the comment was not posted, so another account may try it later
 * Keys are the storage keys the feed automation already uses ("activity:123", "ugcPost:456").
 */
import { execute, query } from "@plutomis/db";

function parseKeys(raw: unknown): string[] {
    if (Array.isArray(raw)) return raw.map(String);
    if (typeof raw !== "string" || !raw.trim()) return [];
    try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? v.map(String) : [];
    } catch {
        return [];
    }
}

export async function workspaceCommentedKeys(workspaceId: string): Promise<Set<string>> {
    const out = new Set<string>();
    if (!workspaceId) return out;
    const rows = (await query(`SELECT commented_posts FROM feed_automation_settings WHERE workspace_id = ?`, [workspaceId])) as any[];
    for (const r of rows) for (const k of parseKeys(r.commented_posts)) out.add(k);
    const claims = (await query(`SELECT post_key FROM feed_post_claims WHERE workspace_id = ?`, [workspaceId])) as any[];
    for (const c of claims) out.add(String(c.post_key));
    return out;
}

/** True when this run now holds the post; false when another account of the workspace already took it. Never throws. */
export async function claimPost(workspaceId: string, settingsId: string, postKey: string): Promise<boolean> {
    if (!workspaceId || !postKey) return true;
    try {
        const res: any = await execute(`INSERT IGNORE INTO feed_post_claims (workspace_id, post_key, settings_id, claimed_at) VALUES (?, ?, ?, ?)`, [workspaceId, postKey, settingsId, new Date()]);
        return Number(res?.affectedRows ?? 0) === 1;
    } catch {
        // the claims table cannot be used (not migrated yet): the shared memory above still applies
        return true;
    }
}

export async function releasePostClaim(workspaceId: string, settingsId: string, postKey: string): Promise<void> {
    if (!workspaceId || !postKey) return;
    await execute(`DELETE FROM feed_post_claims WHERE workspace_id = ? AND post_key = ? AND settings_id = ?`, [workspaceId, postKey, settingsId]).catch(() => undefined);
}
