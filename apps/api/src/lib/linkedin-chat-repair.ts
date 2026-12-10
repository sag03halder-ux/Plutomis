import { execute, query } from "@plutomis/db";
import { getUnipileConfig } from "./unipile.js";

/**
 * Repairing the stored chat ids of an account whose Unipile id changed (removed at Unipile and connected again).
 *
 * A chat id belongs to the Unipile account it was made under, so after a reconnect every `leads.chat_id` of the account answers 404. We already know
 * the account, its leads and each lead's LinkedIn id, so the ids are fixed once for the whole account: read the account's chat list (GET /api/v1/chats,
 * a few requests for thousands of chats), and for every lead whose stored chat is no longer in the list, point it at the account's chat with that person.
 * Inbox state is keyed by `li:<chat id>`, so a repaired lead's read/archived/snoozed/assigned flags move to the new key with it.
 *
 * What it does NOT do: it never gives a chat to a lead that has none (conversations the account owner had with a contact long before the campaign are not
 * the campaign's to answer, and the reply bot must not answer in them), never touches a chat id that is still valid, and never deletes anything.
 * The leads considered are those of the account's workspace assigned to the account's row or to a REMOVED row (or earlier Unipile id) of the same
 * LinkedIn person: a person who connected twice may have leads on the old row, and the chats of its Unipile account are as dead as this one's.
 * Idempotent: a second run finds nothing stale. Safe to run while the account's chats are still being synced by Unipile (what is not listed yet is
 * simply left for the next run).
 */

const LIST_PAGE = 250;
const MAX_PAGES = 40;

export interface ChatList {
    ok: boolean;
    chats: any[];
    /** the whole list was read (the cursor ran out), not cut at MAX_PAGES */
    complete: boolean;
}

/** Every chat of the Unipile account, newest first. Never throws. */
export async function fetchAllChats(unipileAccountId: string, log: any): Promise<ChatList> {
    const chats: any[] = [];
    try {
        const { apiKey, apiUrl } = getUnipileConfig();
        let cursor: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            const qs = `account_id=${encodeURIComponent(unipileAccountId)}&limit=${LIST_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
            const res = await fetch(`${apiUrl}/api/v1/chats?${qs}`, { method: "GET", headers: { accept: "application/json", "X-API-KEY": apiKey } });
            if (!res.ok) {
                log?.warn?.({ status: res.status, page }, "[CHAT_REPAIR] The chat list could not be read");
                return { ok: false, chats, complete: false };
            }
            const data: any = await res.json();
            chats.push(...(data.items || []));
            cursor = data.cursor || null;
            if (!cursor)
                return { ok: true, chats, complete: true };
        }
        return { ok: true, chats, complete: false };
    }
    catch (err) {
        log?.warn?.({ err }, "[CHAT_REPAIR] The chat list lookup failed");
        return { ok: false, chats, complete: false };
    }
}


/**
 * The account's one-to-one chats by person: attendee_provider_id (= leads.profile_id) to the chat id. The list is newest first, so the first chat of a
 * person is their latest conversation. Group chats (type other than 0) are never a lead's chat.
 */
export function newestChatByPerson(chats: any[]): Map<string, string> {
    const newestByPerson = new Map<string, string>();
    for (const c of chats) {
        if (!c?.id)
            continue;
        if (c.type !== undefined && c.type !== 0)
            continue;
        const person = c.attendee_provider_id;
        if (person && !newestByPerson.has(person))
            newestByPerson.set(person, String(c.id));
    }
    return newestByPerson;
}

const PENDING_WORKSPACE_ID = "pending-workspace";
const usableProvider = (p: unknown): p is string => typeof p === "string" && p.length > 0 && p.length <= 255 && p !== "pending-provider";

/**
 * Every id a lead of this LinkedIn person may carry in `assigned_account_id`, inside ONE workspace: the account's own row and the person's REMOVED rows
 * there (their leads follow the live row), their Unipile ids and the earlier Unipile ids recorded as aliases. Another live row of the person is left out. Never crosses a workspace. For a row without a usable
 * provider id (an unfinished one) it is just the row itself.
 */
export async function personAccountRefs(account: { id: string; workspace_id?: string | null; provider_id?: string | null }): Promise<{ workspaceId: string | null; providerId: string | null; rowIds: string[]; refs: string[] }> {
    let workspaceId = account.workspace_id ?? null;
    let providerId = account.provider_id ?? null;
    if (!workspaceId || !providerId) {
        const own: any = (await query(`SELECT workspace_id, provider_id FROM linkedin_accounts WHERE id = ? LIMIT 1`, [account.id]))[0];
        workspaceId = workspaceId ?? own?.workspace_id ?? null;
        providerId = providerId ?? own?.provider_id ?? null;
    }
    const refs = new Set<string>([account.id]);
    const rowIds = new Set<string>([account.id]);
    if (!workspaceId || workspaceId === PENDING_WORKSPACE_ID || !usableProvider(providerId))
        return { workspaceId: workspaceId && workspaceId !== PENDING_WORKSPACE_ID ? workspaceId : null, providerId: null, rowIds: [...rowIds], refs: [...refs] };
    // lifecycle: repair, sees removed rows too (a lead may still be assigned to the removed row of the same person)
    const rows: any[] = await query(`SELECT id, account_id, removed_at FROM linkedin_accounts WHERE workspace_id = ? AND provider_id = ?`, [workspaceId, providerId]);
    for (const r of rows) {
        // another LIVE row of the person has its own Unipile account and chat list: its leads are judged against that list, never this one
        if (!r?.removed_at && r?.id !== account.id)
            continue;
        if (r?.id) { rowIds.add(String(r.id)); refs.add(String(r.id)); }
        if (r?.account_id) refs.add(String(r.account_id));
    }
    try {
        const ids = [...rowIds];
        const aliases: any[] = await query(`SELECT unipile_account_id FROM linkedin_account_aliases WHERE account_row_id IN (${ids.map(() => "?").join(",")})`, ids);
        for (const a of aliases) if (a?.unipile_account_id) refs.add(String(a.unipile_account_id));
    }
    catch { /* no alias table yet: the rows are enough */ }
    return { workspaceId, providerId, rowIds: [...rowIds], refs: [...refs] };
}

export interface ChatRepairResult {
    listed: number;
    complete: boolean;
    withChatId: number;
    stale: number;
    fixed: number;
    unmatched: number;
    inboxStateMoved: number;
    /** rows of the person (in this workspace) whose leads were considered */
    personRows?: number;
    skipped?: string;
}

/**
 * @param account the live `linkedin_accounts` row: id, account_id (the CURRENT Unipile id); workspace_id and provider_id are read from the row when not given
 * @param apply false = count only, write nothing
 */
export async function repairChatIdsForAccount(account: { id: string; account_id: string; workspace_id?: string | null; provider_id?: string | null }, log: any, opts: { apply?: boolean } = {}): Promise<ChatRepairResult> {
    const apply = opts.apply !== false;
    const out: ChatRepairResult = { listed: 0, complete: false, withChatId: 0, stale: 0, fixed: 0, unmatched: 0, inboxStateMoved: 0 };
    if (!account?.id || !account.account_id)
        return { ...out, skipped: "no_unipile_id" };
    const list = await fetchAllChats(account.account_id, log);
    out.listed = list.chats.length;
    out.complete = list.complete;
    // Nothing listed means the list failed or Unipile has not synced the account's chats yet: repairing from it would find nothing, and a run on a
    // partial list is fine (idempotent) but an empty one says nothing. The next run tries again.
    if (!list.ok && list.chats.length === 0)
        return { ...out, skipped: "list_failed" };
    if (list.chats.length === 0)
        return { ...out, skipped: "no_chats_yet" };
    const known = new Set<string>();
    for (const c of list.chats)
        if (c?.id)
            known.add(String(c.id));
    const newestByPerson = newestChatByPerson(list.chats);
    const scope = await personAccountRefs(account);
    out.personRows = scope.rowIds.length;
    // only leads of THIS workspace that belong to this person's rows; without a known workspace, only the row's own leads
    const leads: any[] = scope.workspaceId
        ? await query(
            `SELECT id, workspace_id, profile_id, chat_id FROM leads WHERE workspace_id = ? AND assigned_account_id IN (${scope.refs.map(() => "?").join(",")}) AND chat_id IS NOT NULL AND chat_id <> ''`,
            [scope.workspaceId, ...scope.refs],
        )
        : await query(
            `SELECT id, workspace_id, profile_id, chat_id FROM leads WHERE assigned_account_id = ? AND chat_id IS NOT NULL AND chat_id <> ''`,
            [account.id],
        );
    out.withChatId = leads.length;
    for (const lead of leads) {
        if (known.has(String(lead.chat_id)))
            continue; // still a live chat of this account
        // a stored id that is not in a PARTIAL list may simply not have been read: only a complete list can call it stale
        if (!list.complete)
            continue;
        out.stale++;
        const next = lead.profile_id ? newestByPerson.get(lead.profile_id) : undefined;
        if (!next) {
            out.unmatched++;
            continue;
        }
        if (!apply) {
            out.fixed++;
            continue;
        }
        try {
            const res: any = await execute(`UPDATE leads SET chat_id = ?, updated_at = ? WHERE id = ? AND chat_id = ?`, [next, new Date(), lead.id, lead.chat_id]);
            if (Number(res?.affectedRows ?? 0) !== 1)
                continue; // changed meanwhile (a send recovered it first): leave it
            out.fixed++;
            // the inbox flags of the old conversation follow the lead (UPDATE IGNORE: a row the new key already has is kept and the old one stays).
            // Counted by comparing before and after: the driver's affectedRows also counts the rows IGNORE skipped.
            try {
                const countOld = async () => Number(((await query<any>(`SELECT COUNT(*) AS n FROM inbox_conversation_state WHERE workspace_id = ? AND conversation_key = ?`, [lead.workspace_id, `li:${lead.chat_id}`]))[0] as any)?.n ?? 0);
                const before = await countOld();
                if (before > 0) {
                    await execute(`UPDATE IGNORE inbox_conversation_state SET conversation_key = ? WHERE workspace_id = ? AND conversation_key = ?`, [`li:${next}`, lead.workspace_id, `li:${lead.chat_id}`]);
                    out.inboxStateMoved += before - (await countOld());
                }
            }
            catch (err) {
                log?.warn?.({ err, lead_id: lead.id }, "[CHAT_REPAIR] Could not move the inbox state of a repaired lead");
            }
        }
        catch (err) {
            log?.warn?.({ err, lead_id: lead.id }, "[CHAT_REPAIR] Could not update a lead's chat id");
        }
    }
    log?.info?.({ account_id: account.id, ...out, apply }, "[CHAT_REPAIR] chat ids repaired for the account");
    return out;
}

/** Accounts whose Unipile id changed in the last `days` days (a reconnect), live and active: the ones whose stored chat ids may be dead. */
export async function accountsReconnectedRecently(days = 7): Promise<any[]> {
    return query(
        `SELECT a.id, a.account_id, a.workspace_id FROM linkedin_accounts a
          WHERE a.removed_at IS NULL AND a.status = 'active'
            AND EXISTS (SELECT 1 FROM linkedin_account_aliases al WHERE al.account_row_id = a.id AND al.replaced_at > DATE_SUB(NOW(3), INTERVAL ? DAY))`,
        [days],
    );
}

const RETRY_AFTER_MS = 2 * 60_000;

/**
 * Right after a reconnect: repair the account's chat ids without making the connect wait. Fire-and-forget: it returns at once, never throws and a
 * failure is only logged. Unipile syncs a new account's chats in the background, so when the list is not there yet (or could not be read) one more try
 * follows after a couple of minutes; after that the hourly cron (accountsReconnectedRecently) keeps trying for 7 days.
 * Returns the promise of the whole attempt only for tests; callers do not await it.
 */
export function repairChatIdsAfterReconnect(account: { id: string; account_id: string; workspace_id?: string | null; provider_id?: string | null }, log: any, opts: { retryAfterMs?: number } = {}): Promise<ChatRepairResult | null> {
    const attempt = async (): Promise<ChatRepairResult | null> => {
        try {
            return await repairChatIdsForAccount(account, log, { apply: true });
        }
        catch (err) {
            log?.warn?.({ err, account_id: account?.id }, "[CHAT_REPAIR] repair after a reconnect failed");
            return null;
        }
    };
    return (async () => {
        const first = await attempt();
        const notThereYet = !first || first.skipped === "no_chats_yet" || first.skipped === "list_failed";
        if (!notThereYet)
            return first;
        const wait = opts.retryAfterMs ?? RETRY_AFTER_MS;
        await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, wait);
            (t as any).unref?.();
        });
        return (await attempt()) ?? first;
    })().catch(() => null);
}
