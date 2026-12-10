/**
 * The life of a `linkedin_accounts` row. ONE row per LinkedIn person per workspace, for good: its id never changes, so nothing that
 * points at it (campaigns, lists, leads, bot rows, usage counters) can ever dangle.
 *
 *  - Removing an account (the Remove button, Unipile's "deleted" event, a subscription that ended) never deletes the row. It is marked
 *    removed (`removed_at`, `removed_reason`, status "removed"), its Unipile id moves to `linkedin_account_aliases` (the history of the
 *    row's Unipile ids) and `account_id` is emptied, so nothing can send through it. Its settings, limits and today's counters stay.
 *  - Connecting the same LinkedIn person (provider_id) in the same workspace again REVIVES that row (`findRemovedRow`): same id, the
 *    new Unipile id, status active. The seat and plan checks run before, exactly as for a new account.
 *  - Every query that must only see live accounts says `removed_at IS NULL` (enforced by tests/linkedin-accounts-live-filter.test.ts).
 *  - `resolveLinkedInAccount` turns any reference (our id, a current or earlier Unipile id, the provider id) into the row of ONE workspace
 *    and says whether it is live or removed.
 * Placeholder rows (workspace "pending-workspace", made by the status notice before a connect finishes) are ours and unfinished; they
 * belong to nobody, nothing references them, and they are still deleted when they are no longer needed.
 */
import { query, queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "./unipile.js";

type Log = { warn?: (o: unknown, m?: string) => void; info?: (o: unknown, m?: string) => void } | undefined | null;

export type RemovalReason = "user_remove" | "unipile_deleted" | "subscription_ended";

/** Which rows to remove: one by its database id, by its Unipile id, or all of a person's (a lapsed subscription). */
export type RetireTarget = { id: string } | { unipileAccountId: string } | { userId: string };

function whereFor(target: RetireTarget): { sql: string; params: string[] } {
    if ("id" in target) return { sql: "id = ?", params: [target.id] };
    if ("unipileAccountId" in target) return { sql: "account_id = ?", params: [target.unipileAccountId] };
    return { sql: "user_id = ?", params: [target.userId] };
}

/**
 * Marks the matching live rows removed (never deletes them) and keeps their Unipile id in the history. Returns how many were removed.
 * Unfinished placeholder rows that match are deleted (nothing references them).
 */
export async function retireLinkedInAccounts(target: RetireTarget, reason: RemovalReason, log?: Log): Promise<number> {
    const { sql, params } = whereFor(target);
    // live rows to remove (lifecycle: sees the live rows of the target)
    const found = await query(
        `SELECT id, workspace_id, account_id FROM linkedin_accounts WHERE removed_at IS NULL AND ${sql} AND workspace_id <> 'pending-workspace'`,
        params,
    );
    const rows: any[] = Array.isArray(found) ? found : [];
    for (const r of rows) await recordAccountAlias(r, r.account_id, "", log);
    let removed = 0;
    if (rows.length > 0) {
        const res: any = await execute(
            `UPDATE linkedin_accounts SET status = 'removed', removed_at = NOW(3), removed_reason = ?, account_id = '', updated_at = NOW(3)
              WHERE removed_at IS NULL AND id IN (${rows.map(() => "?").join(",")})`,
            [reason, ...rows.map((r) => r.id)],
        );
        removed = Number(res?.affectedRows ?? 0);
    }
    await execute(`DELETE FROM linkedin_accounts WHERE ${sql} AND workspace_id = 'pending-workspace'`, params);
    if (removed > 0) log?.info?.({ reason, removed }, "[LINKEDIN_ACCOUNTS] account(s) marked removed; the rows and their ids stay");
    return removed;
}

export type UnipileDeleteResult = { deleted: number; already_gone: number; failed: number };

/**
 * Deletes accounts at Unipile (their connection to LinkedIn ends there too). A 404 means it is already gone and counts as done.
 * Never throws: a Unipile problem must not undo or block what our side has already done. Logs counts and, for failures, the status
 * code and the Unipile account ids (opaque ids, also kept in linkedin_account_aliases) so a failed one can be deleted by hand.
 */
export async function deleteAccountsAtUnipile(unipileAccountIds: string[], log?: Log): Promise<UnipileDeleteResult> {
    const result: UnipileDeleteResult = { deleted: 0, already_gone: 0, failed: 0 };
    const ids = [...new Set(unipileAccountIds.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 255))];
    if (ids.length === 0) return result;
    let cfg: { apiKey: string; apiUrl: string };
    try {
        cfg = getUnipileConfig();
    }
    catch (err) {
        result.failed = ids.length;
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), unipile_account_ids: ids }, "[LINKEDIN_ACCOUNTS] Unipile is not configured: the accounts were not deleted there");
        return result;
    }
    for (const id of ids) {
        try {
            const res = await fetch(`${cfg.apiUrl}/api/v1/accounts/${encodeURIComponent(id)}`, {
                method: "DELETE",
                headers: { accept: "application/json", "X-API-KEY": cfg.apiKey },
                signal: AbortSignal.timeout(15_000),
            });
            if (res.ok) result.deleted++;
            else if (res.status === 404) result.already_gone++;
            else {
                result.failed++;
                log?.warn?.({ status: res.status, unipile_account_id: id }, "[LINKEDIN_ACCOUNTS] Unipile did not delete the account of an ended subscription");
            }
        }
        catch (err) {
            result.failed++;
            log?.warn?.({ err: err instanceof Error ? err.message : String(err), unipile_account_id: id }, "[LINKEDIN_ACCOUNTS] Unipile delete failed for the account of an ended subscription");
        }
    }
    return result;
}

/**
 * A subscription really ended (not a failed payment that is still being retried): every live LinkedIn account of this user is marked
 * removed in OUR database first (rows stay, ids stay, sending stops: retireLinkedInAccounts), and only then deleted at Unipile, so a
 * Unipile "account deleted" notice that follows finds nothing live and cannot relabel the reason. A Unipile failure is logged and
 * never blocks or undoes the removal. Connecting the same LinkedIn person again later makes a new Unipile account and revives the row.
 */
export async function endAccountsForEndedSubscription(userId: string, log?: Log): Promise<{ removed: number; unipile: UnipileDeleteResult }> {
    // live rows of this user: the Unipile ids must be read before the removal clears them
    const found = await query(
        `SELECT id, account_id FROM linkedin_accounts WHERE removed_at IS NULL AND user_id = ? AND workspace_id <> 'pending-workspace'`,
        [userId],
    );
    const unipileIds = (Array.isArray(found) ? found : []).map((r: any) => String(r?.account_id ?? "")).filter(Boolean);
    const removed = await retireLinkedInAccounts({ userId }, "subscription_ended", log);
    const unipile = await deleteAccountsAtUnipile(unipileIds, log);
    if (removed > 0 || unipileIds.length > 0) log?.info?.({ removed, unipile }, "[LINKEDIN_ACCOUNTS] subscription ended: accounts removed here and deleted at Unipile");
    return { removed, unipile };
}

/**
 * The same end-of-subscription removal for an account that keeps some seats (lifetime seats from AppSumo codes): its `keep` oldest live
 * accounts stay connected, every one after them is marked removed here first and then deleted at Unipile, exactly as above. `keep` 0 is
 * endAccountsForEndedSubscription itself.
 */
export async function endAccountsBeyond(userId: string, keep: number, log?: Log): Promise<{ removed: number; kept: number; unipile: UnipileDeleteResult }> {
    if (keep <= 0) return { ...(await endAccountsForEndedSubscription(userId, log)), kept: 0 };
    // live rows of this user, oldest first: the first `keep` stay
    const found = await query(
        `SELECT id, account_id FROM linkedin_accounts WHERE removed_at IS NULL AND user_id = ? AND workspace_id <> 'pending-workspace' ORDER BY created_at ASC, id ASC`,
        [userId],
    );
    const rows: any[] = Array.isArray(found) ? found : [];
    const extra = rows.slice(keep);
    let removed = 0;
    for (const r of extra) removed += await retireLinkedInAccounts({ id: String(r.id) }, "subscription_ended", log);
    const unipile = await deleteAccountsAtUnipile(extra.map((r) => String(r?.account_id ?? "")).filter(Boolean), log);
    if (extra.length > 0) log?.info?.({ removed, kept: rows.length - extra.length, unipile }, "[LINKEDIN_ACCOUNTS] subscription ended: accounts beyond the remaining seats removed here and deleted at Unipile");
    return { removed, kept: rows.length - extra.length, unipile };
}

/**
 * The removed row of this LinkedIn person in this workspace, if there is one: a connect revives it instead of making a new row.
 * (The unique key on identity_key allows at most one row per workspace and person.)
 */
export async function findRemovedRow(workspaceId: string, providerId: string | null | undefined): Promise<any | null> {
    if (!workspaceId || !providerId || providerId === "pending-provider") return null;
    return (await queryOne(
        `SELECT * FROM linkedin_accounts WHERE workspace_id = ? AND provider_id = ? AND removed_at IS NOT NULL AND COALESCE(removed_reason, '') <> 'merged' ORDER BY removed_at DESC LIMIT 1`,
        [workspaceId, providerId],
    )) ?? null;
}

/**
 * Today's counters (connections, messages, InMails, views ... in daily_metrics) of the same LinkedIn person, from rows of theirs removed today
 * in ANOTHER workspace, are carried onto `rowId` (the larger value per counter). Connecting the person elsewhere therefore cannot start the
 * day at zero. A revived row already has its own counters. Limits are never touched. Best effort.
 */
export async function carryTodayCounters(rowId: string, providerId: string | null | undefined, log?: Log): Promise<void> {
    if (!rowId || !providerId || providerId === "pending-provider") return;
    try {
        const day = new Date().toISOString().slice(0, 10);
        // counters: rows of the same person removed today elsewhere
        const gone: any[] = await query(
            `SELECT daily_metrics FROM linkedin_accounts WHERE provider_id = ? AND id <> ? AND removed_at >= ?`,
            [providerId, rowId, `${day} 00:00:00`],
        );
        const carried: Record<string, number> = {};
        for (const g of gone) {
            let m: any = g.daily_metrics;
            if (typeof m === "string") { try { m = JSON.parse(m); } catch { m = null; } }
            const today = m?.[day];
            if (!today || typeof today !== "object") continue;
            for (const [k, v] of Object.entries(today)) if (typeof v === "number" && v > (carried[k] ?? 0)) carried[k] = v;
        }
        if (Object.keys(carried).length === 0) return;
        const row: any = await queryOne(`SELECT daily_metrics FROM linkedin_accounts WHERE removed_at IS NULL AND id = ? LIMIT 1`, [rowId]);
        let metrics: any = row?.daily_metrics;
        if (typeof metrics === "string") { try { metrics = JSON.parse(metrics); } catch { metrics = null; } }
        if (!metrics || typeof metrics !== "object") metrics = {};
        const mine = { ...(metrics[day] ?? {}) };
        for (const [k, v] of Object.entries(carried)) mine[k] = Math.max(Number(mine[k] ?? 0), v);
        metrics[day] = mine;
        await execute(`UPDATE linkedin_accounts SET daily_metrics = ? WHERE id = ?`, [JSON.stringify(metrics), rowId]);
        log?.info?.({ rowId, carried }, "[LINKEDIN_ACCOUNTS] today's counters of the same LinkedIn person carried over from another workspace");
    }
    catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), rowId }, "[LINKEDIN_ACCOUNTS] could not carry today's counters");
    }
}

/** The SET part that brings a removed row back to life (with the caller's other columns). */
export const REVIVE_SET_SQL = "removed_at = NULL, removed_reason = NULL";

export type AccountState = "active" | "removed" | string;

/**
 * THE resolver. Any reference to a LinkedIn account (our row id, its current Unipile id, an earlier Unipile id, or the LinkedIn provider
 * id), always within ONE workspace. Returns the row and its state ("removed", or the row's status), or null when the workspace has no
 * such account. Callers that send must refuse anything that is not live and active.
 */
export async function resolveLinkedInAccount(workspaceId: string, ref: string | null | undefined): Promise<{ row: any; state: AccountState } | null> {
    if (!workspaceId || !ref || ref.length > 255) return null;
    // resolver: may see removed rows, it reports them as such
    let row: any = await queryOne(
        `SELECT * FROM linkedin_accounts WHERE ((id = ? OR account_id = ?) AND workspace_id = ?) OR (provider_id = ? AND workspace_id = ?) ORDER BY (removed_at IS NULL) DESC LIMIT 1`,
        [ref, ref, workspaceId, ref, workspaceId],
    );
    if (!row) row = await findAliasedAccount(ref, workspaceId);
    if (!row) return null;
    return { row, state: row.removed_at ? "removed" : (row.status || "active") };
}

/** Remembers that `oldUnipileId` used to be the Unipile id of this row (best effort, never blocks the connect). */
export async function recordAccountAlias(row: { id: string; workspace_id: string }, oldUnipileId: string | null | undefined, newUnipileId: string, log?: Log): Promise<void> {
    if (!oldUnipileId || oldUnipileId === newUnipileId || !row.workspace_id || row.workspace_id === "pending-workspace") return;
    try {
        await execute(
            `INSERT INTO linkedin_account_aliases (unipile_account_id, account_row_id, workspace_id, replaced_at) VALUES (?, ?, ?, NOW(3))
             ON DUPLICATE KEY UPDATE account_row_id = VALUES(account_row_id), workspace_id = VALUES(workspace_id), replaced_at = VALUES(replaced_at)`,
            [oldUnipileId, row.id, row.workspace_id],
        );
        log?.info?.({ rowId: row.id }, "[LINKEDIN_ACCOUNTS] the Unipile id of an account changed; the old id is kept as an alias");
    }
    catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err) }, "[LINKEDIN_ACCOUNTS] could not record the previous Unipile id");
    }
}

/**
 * A removed row is connected again: its own `account_id` is empty by now (retireLinkedInAccounts recorded that id as an alias and cleared it), so the
 * connect has no "old id" to record. The id this connect replaces is the row's NEWEST alias: its `replaced_at` moves to now, because THIS connect is what
 * replaced it. That is what makes the account show up as "reconnected recently" for the hourly chat-id repair (accountsReconnectedRecently), however long
 * ago the row was removed. Older aliases keep their dates. Best effort, never blocks the connect.
 */
export async function markAliasesReplacedNow(rowId: string, log?: Log): Promise<void> {
    if (!rowId) return;
    try {
        const newest: any = await queryOne(`SELECT unipile_account_id FROM linkedin_account_aliases WHERE account_row_id = ? ORDER BY replaced_at DESC LIMIT 1`, [rowId]);
        if (!newest?.unipile_account_id) return;
        await execute(`UPDATE linkedin_account_aliases SET replaced_at = NOW(3) WHERE account_row_id = ? AND unipile_account_id = ?`, [rowId, newest.unipile_account_id]);
    }
    catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), rowId }, "[LINKEDIN_ACCOUNTS] could not mark the earlier Unipile id of a revived account as replaced now");
    }
}

/**
 * The CURRENT row an old Unipile id belongs to, optionally only within one workspace. Null when it was never an alias, or the row
 * is gone. Lets a stale id (an old tab, a queued job) keep working after the Unipile id of an account changed.
 */
export async function findAliasedAccount(oldUnipileId: string, workspaceId?: string): Promise<any | null> {
    if (!oldUnipileId || oldUnipileId.length > 255) return null;
    try {
        return (await queryOne(
            `SELECT a.* FROM linkedin_account_aliases al JOIN linkedin_accounts a ON a.id = al.account_row_id
              WHERE al.unipile_account_id = ? ${workspaceId ? "AND a.workspace_id = ?" : ""} LIMIT 1`,
            workspaceId ? [oldUnipileId, workspaceId] : [oldUnipileId],
        )) ?? null;
    }
    catch {
        return null; // table not there yet, or a collation clash: behave as if there were no alias
    }
}

/**
 * For ids of accounts deleted BEFORE rows were kept (legacy): true when this workspace's own data proves the id used to be one of
 * its accounts: an alias record, or a lead, campaign,
 * list, feed setting or scheduled post of THIS workspace that still points at it. The caller has already checked that no
 * linkedin_accounts row has the id, so this is how "removed from your workspace" is told apart from "never existed" without
 * ever confirming an id that belongs to someone else (those have a row, and never reach this).
 */
export async function isOwnRemovedReference(workspaceId: string, id: string): Promise<boolean> {
    if (!workspaceId || !id || id.length > 128) return false;
    const probes: Array<[string, any[]]> = [
        [`SELECT 1 AS x FROM linkedin_account_aliases WHERE workspace_id = ? AND (unipile_account_id = ? OR account_row_id = ?) LIMIT 1`, [workspaceId, id, id]],
        [`SELECT 1 AS x FROM leads WHERE workspace_id = ? AND assigned_account_id = ? LIMIT 1`, [workspaceId, id]],
        [`SELECT 1 AS x FROM campaigns WHERE workspace_id = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(COALESCE(NULLIF(linkedin_account_ids, ''), '[]'), JSON_QUOTE(?))) LIMIT 1`, [workspaceId, id, id]],
        [`SELECT 1 AS x FROM lead_sheets WHERE workspace_id = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(COALESCE(NULLIF(linkedin_account_ids, ''), '[]'), JSON_QUOTE(?))) LIMIT 1`, [workspaceId, id, id]],
        [`SELECT 1 AS x FROM feed_automation_settings WHERE workspace_id = ? AND linkedin_account_id = ? LIMIT 1`, [workspaceId, id]],
        [`SELECT 1 AS x FROM scheduled_posts WHERE workspace_id = ? AND linkedin_account_id = ? LIMIT 1`, [workspaceId, id]],
    ];
    for (const [sql, params] of probes) {
        try {
            if (await queryOne(sql, params)) return true;
        }
        catch { /* a probe that cannot run must not hide the others */ }
    }
    return false;
}

/**
 * The account a READ may use instead of a dead one, or null when it cannot be decided safely:
 *  1. the lead's own assigned account, when it exists in the workspace and is not the dead one;
 *  2. otherwise the workspace's ONLY LinkedIn account.
 * With two or more candidate accounts nothing is guessed. Never used to send.
 */
export async function resolveReadFallbackAccount(workspaceId: string, lead: { assigned_account_id?: string | null } | null, deadId: string): Promise<any | null> {
    const assigned = lead?.assigned_account_id;
    if (assigned && assigned !== deadId) {
        const own = await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND id = ? AND workspace_id = ? LIMIT 1`, [assigned, workspaceId]);
        if (own) return own;
    }
    const all: any[] = await query(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND workspace_id = ? LIMIT 2`, [workspaceId]);
    return all.length === 1 ? all[0] : null;
}

export type DanglingCounts = {
    leads: number;
    campaigns: number;
    lead_sheets: number;
    feed_settings: number;
    scheduled_posts: number;
    /** distinct dead account ids across all of the above */
    dead_ids: number;
    /** workspaces that have at least one dead reference */
    workspaces: number;
    /** of those, workspaces with exactly one account: the ones scripts/repair-dead-linkedin-accounts.mjs can fix */
    single_account_workspaces: number;
};

const REFERENCE_COLUMNS: Array<{ kind: "leads" | "campaigns" | "lead_sheets" | "feed_settings" | "scheduled_posts"; table: string; column: string }> = [
    { kind: "leads", table: "leads", column: "assigned_account_id" },
    { kind: "campaigns", table: "campaigns", column: "linkedin_account_id" },
    { kind: "lead_sheets", table: "lead_sheets", column: "linkedin_account_id" },
    { kind: "feed_settings", table: "feed_automation_settings", column: "linkedin_account_id" },
    { kind: "scheduled_posts", table: "scheduled_posts", column: "linkedin_account_id" },
];

/**
 * Counts of references that point at a linkedin_accounts row that no longer exists. Counts only, read-only, no collation-sensitive
 * JOINs: the (few hundred) live ids are read once and the distinct referenced ids of each table are compared in memory, so the
 * big tables are only read through their account-id index. Ids inside the JSON lists `linkedin_account_ids` are covered by the
 * repair script's report, not here.
 */
export async function countDanglingReferences(): Promise<DanglingCounts> {
    // report: every row counts as existing (a reference to a removed row is not dangling, the row is still there)
    const accounts: any[] = await query(`SELECT id, workspace_id, removed_at FROM linkedin_accounts`);
    const live = new Set<string>(accounts.map((a) => String(a.id)));
    const perWorkspace = new Map<string, number>();
    for (const a of accounts) if (!a.removed_at) perWorkspace.set(String(a.workspace_id), (perWorkspace.get(String(a.workspace_id)) ?? 0) + 1);
    const out: DanglingCounts = { leads: 0, campaigns: 0, lead_sheets: 0, feed_settings: 0, scheduled_posts: 0, dead_ids: 0, workspaces: 0, single_account_workspaces: 0 };
    const deadIds = new Set<string>();
    const workspaces = new Set<string>();
    for (const { kind, table, column } of REFERENCE_COLUMNS) {
        const refs: any[] = await query(`SELECT DISTINCT ${column} AS ref FROM ${table} WHERE ${column} IS NOT NULL AND ${column} <> ''`);
        const dead = refs.map((r) => String(r.ref)).filter((id) => !live.has(id));
        dead.forEach((id) => deadIds.add(id));
        for (let i = 0; i < dead.length; i += 200) {
            const chunk = dead.slice(i, i + 200);
            const rows: any[] = await query(
                `SELECT workspace_id, COUNT(*) AS n FROM ${table} WHERE ${column} IN (${chunk.map(() => "?").join(",")}) GROUP BY workspace_id`,
                chunk,
            );
            for (const r of rows) {
                out[kind] += Number(r.n);
                workspaces.add(String(r.workspace_id));
            }
        }
    }
    out.dead_ids = deadIds.size;
    out.workspaces = workspaces.size;
    out.single_account_workspaces = [...workspaces].filter((w) => perWorkspace.get(w) === 1).length;
    return out;
}
