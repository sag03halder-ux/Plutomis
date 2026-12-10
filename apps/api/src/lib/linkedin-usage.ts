/**
 * The daily LinkedIn call budget of an account (table linkedin_api_usage), keyed by the account's STABLE internal id.
 *
 * It used to be keyed by the Unipile account id, which changes when the same LinkedIn person is connected again (a new Unipile account), so
 * removing and re-adding an account started the day's budget at zero. Now:
 *  - every call is counted under the account's internal id (`linkedin_accounts.id`, which never changes for one person in one workspace),
 *    with the counter's prefix ("rc:" Recruit, "fx:" follow-up extras, none for the shared daily leads budget);
 *  - when reading, the calls counted today under any OTHER id of the same LinkedIn person are added: the row's current and earlier Unipile
 *    ids (linkedin_account_aliases: the keys used before this change, so today's counts carry over through the switch), and rows of the same
 *    person removed today in another workspace (connecting the person elsewhere cannot reset the day). Each call was written under exactly
 *    one key, so nothing is counted twice.
 * The caps themselves are untouched (same environment variables, same defaults, same comparisons as before).
 */
import { execute, query, queryOne } from "@plutomis/db";
import { findAliasedAccount } from "./linkedin-account-lifecycle.js";

export type UsageCounter = "shared" | "rc" | "fx";

const prefix = (c: UsageCounter) => (c === "shared" ? "" : `${c}:`);
const keyOf = (c: UsageCounter, id: string) => `${prefix(c)}${id}`.slice(0, 64);
export const usageDay = () => new Date().toISOString().slice(0, 10);

type Keys = { primary: string; all: string[] };
const cache = new Map<string, { at: number; keys: Keys }>();
const CACHE_MS = 60_000;

/** For tests: forget the cached key sets. */
export function clearUsageKeyCache() {
    cache.clear();
}

/**
 * The key a call is written under (the internal id), and every id whose today's calls count for the same LinkedIn person. An id that
 * matches no account is used as it is (the old behaviour), so nothing that worked before stops working.
 */
export async function usageIdsFor(ref: string): Promise<Keys> {
    const hit = cache.get(ref);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.keys;
    let row: any = await queryOne(`SELECT id, account_id, provider_id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? OR account_id = ?) LIMIT 1`, [ref, ref]);
    if (!row) row = await findAliasedAccount(ref);
    if (!row) {
        const keys = { primary: ref, all: [ref] };
        cache.set(ref, { at: Date.now(), keys });
        return keys;
    }
    const ids = new Set<string>([String(row.id), ref]);
    if (row.account_id) ids.add(String(row.account_id));
    const rowIds = [String(row.id)];
    if (row.provider_id && row.provider_id !== "pending-provider") {
        // usage: rows of the same person removed today (another workspace) still count for today
        const gone = await query(
            `SELECT id FROM linkedin_accounts WHERE provider_id = ? AND id <> ? AND removed_at >= ?`,
            [row.provider_id, row.id, `${usageDay()} 00:00:00`],
        );
        for (const g of Array.isArray(gone) ? (gone as any[]) : []) { ids.add(String(g.id)); rowIds.push(String(g.id)); }
    }
    try {
        const aliases = await query(
            `SELECT unipile_account_id FROM linkedin_account_aliases WHERE account_row_id IN (${rowIds.map(() => "?").join(",")})`,
            rowIds,
        );
        for (const a of Array.isArray(aliases) ? (aliases as any[]) : []) ids.add(String(a.unipile_account_id));
    }
    catch {
        // the history table is not there yet (migration 186): the row's own ids still count
    }
    const keys = { primary: String(row.id), all: [...ids] };
    cache.set(ref, { at: Date.now(), keys });
    return keys;
}

/** Calls counted today for this account under this counter (all of the person's ids together). */
export async function usedToday(ref: string, counter: UsageCounter = "shared"): Promise<number> {
    const { all } = await usageIdsFor(ref);
    const keys = all.map((id) => keyOf(counter, id));
    const row: any = await queryOne(
        `SELECT COALESCE(SUM(calls), 0) AS calls FROM linkedin_api_usage WHERE usage_date = ? AND account_id IN (${keys.map(() => "?").join(",")})`,
        [usageDay(), ...keys],
    );
    return Number(row?.calls ?? 0);
}

/** Counts one call under the internal id and returns today's total for the person (the caller compares it with its cap, as before). */
export async function spendToday(ref: string, counter: UsageCounter = "shared"): Promise<number> {
    const { primary } = await usageIdsFor(ref);
    await execute(
        "INSERT INTO linkedin_api_usage (account_id, usage_date, calls) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE calls = calls + 1",
        [keyOf(counter, primary), usageDay()],
    );
    return usedToday(ref, counter);
}
