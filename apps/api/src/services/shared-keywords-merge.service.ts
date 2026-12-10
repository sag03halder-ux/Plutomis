/**
 * The one-time merge into THE keyword list (migration 166, cli/merge-shared-keywords.ts).
 *
 * Before this change a workspace could hold up to three lists: the Business Profile keywords (shared with the setup page), one on every Feed Automation
 * row and one on every Trend monitor. Each page edited its own. This folds every keyword that exists ONLY in a feed row or a monitor into the shared list,
 * so nobody loses one:
 *   - the shared list keeps its order and is never shortened; when the profile has no keywords, the setup row's list is the shared list (the rule the
 *     setup page used before);
 *   - the extras are appended, feed rows first (oldest first), then monitors (oldest first), normalised and de-duplicated by `normalizeKeywords`;
 *   - the list stops at MAX_KEYWORDS: what does not fit is NOT dropped silently, it is reported and stored in `shared_keyword_merge.overflow`;
 *   - the old columns are left exactly as they are;
 *   - a workspace with a row in `shared_keyword_merge` is skipped (idempotent), so a keyword removed later is never brought back. `redo` re-evaluates anyway.
 *
 * `db` is injected ({ query, queryOne, execute, transaction? }) so it is unit-tested with a fake and on a real database. No JOINs across tables: the
 * tables have different collations, so every lookup is a plain query.
 */
import { parseKeywordsColumn } from "../lib/content-automation.js";
import { mergeKeywordSources } from "../lib/shared-keywords.js";
import { commitChange, writeKeywords, type Db } from "./business-profile/profile.service.js";

export type MergePlan = {
    workspace_id: string;
    /** where the shared list came from before the merge */
    base_from: "profile" | "setup" | "none";
    before: string[];
    after: string[];
    added: string[];
    overflow: { keyword: string; source: string }[];
    from_source: Record<string, number>;
    /** the stored list has to change (extras to add, or the setup's list has to move into the profile) */
    changes_list: boolean;
    already_merged: boolean;
};

export const SYSTEM_USER = "system:shared-keywords";
export const MERGE_NOTE = "One shared keyword list: merged the keywords that only Feed automation or Trends held";

async function workspaceIdsWithOwnLists(db: Db): Promise<string[]> {
    const feed = await db.query(`SELECT DISTINCT workspace_id FROM feed_automation_settings WHERE workspace_id IS NOT NULL AND keywords IS NOT NULL AND keywords <> '' AND keywords <> '[]'`);
    const monitors = await db.query(`SELECT DISTINCT workspace_id FROM trend_monitors WHERE workspace_id IS NOT NULL AND keywords <> '[]'`);
    return [...new Set([...feed, ...monitors].map((r: any) => String(r.workspace_id)))].sort();
}

export async function planWorkspaceMerge(db: Db, workspaceId: string, done: Set<string>): Promise<MergePlan> {
    const profileRows = await db.query(`SELECT keyword FROM business_keywords WHERE workspace_id = ? ORDER BY position ASC, created_at ASC`, [workspaceId]);
    let base: string[] = profileRows.map((r: any) => String(r.keyword));
    let base_from: MergePlan["base_from"] = base.length > 0 ? "profile" : "none";
    if (base.length === 0) {
        const ca = await db.queryOne(`SELECT keywords FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
        const fromSetup = parseKeywordsColumn(ca?.keywords);
        if (fromSetup.length > 0) {
            base = fromSetup;
            base_from = "setup";
        }
    }
    const feed = await db.query(`SELECT id, keywords FROM feed_automation_settings WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`, [workspaceId]);
    const monitors = await db.query(`SELECT id, name, keywords FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`, [workspaceId]);
    const merged = mergeKeywordSources(base, [
        ...feed.map((f: any) => ({ label: "Feed automation", keywords: parseKeywordsColumn(f.keywords) })),
        ...monitors.map((m: any) => ({ label: "Trends", keywords: parseKeywordsColumn(m.keywords) })),
    ]);
    // the sources of one kind are merged under one label so the report reads "Feed automation: 3, Trends: 5"
    const from_source: Record<string, number> = merged.fromSource;
    return {
        workspace_id: workspaceId,
        base_from,
        before: base,
        after: merged.merged,
        added: merged.added,
        overflow: merged.overflow,
        from_source,
        changes_list: merged.added.length > 0 || base_from === "setup",
        already_merged: done.has(workspaceId),
    };
}

/** What the merge would do, per workspace (a workspace that already has a report row is listed with `already_merged`). */
export async function planKeywordMerge(db: Db, opts: { workspaceId?: string } = {}): Promise<MergePlan[]> {
    const doneRows = await db.query(`SELECT workspace_id FROM shared_keyword_merge`);
    const done = new Set<string>(doneRows.map((r: any) => String(r.workspace_id)));
    const ids = opts.workspaceId ? [opts.workspaceId] : await workspaceIdsWithOwnLists(db);
    const plans: MergePlan[] = [];
    for (const id of ids) plans.push(await planWorkspaceMerge(db, id, done));
    return plans;
}

const reportRow = (p: MergePlan) => [p.workspace_id, p.before.length, p.added.length, p.overflow.length, JSON.stringify(p.added), JSON.stringify(p.overflow)];
const REPORT_SQL = `INSERT INTO shared_keyword_merge (workspace_id, before_count, added_count, overflow_count, added, overflow) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE before_count = VALUES(before_count), added_count = VALUES(added_count), overflow_count = VALUES(overflow_count),
       added = VALUES(added), overflow = VALUES(overflow), merged_at = NOW(3)`;

/** Applies one plan: the list and the report row are written in one transaction. A workspace that is already merged is left alone unless `redo`. */
export async function applyWorkspaceMerge(db: Db, plan: MergePlan, opts: { redo?: boolean } = {}): Promise<"merged" | "recorded" | "skipped"> {
    if (plan.already_merged && !opts.redo) return "skipped";
    if (!plan.changes_list) {
        // nothing to add: remember that this workspace was looked at (without creating a profile)
        await db.execute(REPORT_SQL, reportRow(plan));
        return "recorded";
    }
    await commitChange(db, { workspaceId: plan.workspace_id, userId: SYSTEM_USER }, { note: MERGE_NOTE }, async (tx) => {
        await writeKeywords(tx, plan.workspace_id, plan.after);
        await tx.execute(REPORT_SQL, reportRow(plan));
    });
    return "merged";
}

export async function applyKeywordMerge(db: Db, plans: MergePlan[], opts: { redo?: boolean } = {}) {
    const out = { merged: 0, recorded: 0, skipped: 0 };
    for (const p of plans) out[await applyWorkspaceMerge(db, p, opts)]++;
    return out;
}
