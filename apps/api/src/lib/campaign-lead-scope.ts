import { createLeadToCampaignResolver } from "./campaign-resolver.js";
import { LEAD_IGNORED } from "./lead-ignore.js";
import { toCampaignRows, toLeadRow } from "./queue-schema.js";

/**
 * Which leads a campaign cron may look at for one LinkedIn account, as a SQL filter.
 *
 * Every LinkedIn cron does one action per account per tick: it reads the account's oldest N leads in a step, keeps those that belong to an
 * active campaign, and acts on the first. The "belongs to an active campaign" test used to run AFTER the LIMIT, in code. Leads of a paused or
 * deleted campaign (or with no campaign) never leave their step, so they stayed at the front of the queue, filled all N places, and the active
 * campaign's leads were never reached: nothing was sent and nothing was logged as an error. On 2026-11-12 100 leads of a paused campaign held
 * the 20 places of cron:send-connections for one account, and its follow-ups and re-views were blocked the same way.
 *
 * The filter now runs IN the query, so only these leads take a place:
 *   - never an ignored lead (status 'ignored');
 *   - the lead's sheet is the sheet of exactly one active campaign of the account, and that campaign is in scope (inside its working hours,
 *     with what the cron needs), or
 *   - the lead carries the id of an in-scope campaign, and its sheet does not belong to a different active campaign of the account.
 * That is the same rule the resolver (lib/campaign-resolver.ts) applies, written as SQL; `campaignOf` still runs the resolver on every row, so
 * which campaign a lead belongs to is decided exactly as before. Nothing about any lead changes, only which leads the query can return.
 */
export interface CampaignLeadScope {
    /** no campaign in scope: the cron has nothing to do for this account (`sql` is then `1 = 0`) */
    empty: boolean;
    /** a condition on the bare `leads` columns, joined with AND into the cron's WHERE */
    sql: string;
    params: unknown[];
    /** the in-scope campaign row (the raw row the cron passed in) this lead belongs to, or null */
    campaignOf(lead: any): any | null;
}

const norm = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/**
 * @param accountCampaigns every active campaign of the account (decides which sheets are shared, so a lead is never matched by a sheet that
 *        two campaigns use)
 * @param inScope the campaigns the cron may act for on this tick (a subset of accountCampaigns: in working hours, configured for this step)
 */
export function campaignLeadScope(accountCampaigns: any[], inScope: any[]): CampaignLeadScope {
    const { resolve, ambiguousLeadSheetIds } = createLeadToCampaignResolver(toCampaignRows(accountCampaigns));
    const scopeById = new Map<string, any>();
    for (const c of inScope) {
        const id = norm(c?.id);
        if (id) scopeById.set(id, c);
    }
    const campaignOf = (lead: any) => {
        if (!lead || String(lead.status ?? "") === LEAD_IGNORED) return null;
        const resolved = resolve(toLeadRow(lead));
        return resolved ? scopeById.get(resolved.id) ?? null : null;
    };
    if (!scopeById.size) return { empty: true, sql: "1 = 0", params: [], campaignOf };

    // sheets that point at exactly one active campaign of the account, split by whether that campaign is in scope
    const inSheets = new Set<string>();
    const otherSheets = new Set<string>();
    for (const c of accountCampaigns) {
        const sheet = norm(c?.lead_sheet_id);
        if (!sheet || ambiguousLeadSheetIds.has(sheet)) continue;
        (scopeById.has(norm(c?.id) ?? "") ? inSheets : otherSheets).add(sheet);
    }
    const ids = [...scopeById.keys()];
    const bySheet = inSheets.size ? `lead_sheet_id IN (${marks(inSheets.size)}) OR ` : "";
    const notOther = otherSheets.size ? ` AND (lead_sheet_id IS NULL OR lead_sheet_id NOT IN (${marks(otherSheets.size)}))` : "";
    return {
        empty: false,
        sql: `(status IS NULL OR status <> ?) AND (${bySheet}(campaign_id IN (${marks(ids.length)})${notOther}))`,
        params: [LEAD_IGNORED, ...inSheets, ...ids, ...otherSheets],
        campaignOf,
    };
}

/**
 * The query returned leads but none of them belongs to an in-scope campaign. With the filter above this should not happen; when it does, the
 * account is stuck again, so it is logged as a warning (it used to be invisible: 236 info lines a day and nothing sent).
 */
export function warnIfStarved(log: any, tag: string, accountId: string, returned: number, usable: number): void {
    if (returned > 0 && usable === 0) {
        log?.warn?.({ account_id: accountId, returned }, `[${tag}] the account's queue holds leads but none belongs to an in-scope active campaign`);
    }
}
