import { execute } from "@plutomis/db";
import { getUnipileConfig } from "./unipile.js";

/**
 * Recovering a LinkedIn chat id that no longer works, shared by the follow-up sender (campaigns) and the chat sender (manual sends, the bot's replies).
 *
 * A chat id belongs to the Unipile account it was made under. When an account is removed at Unipile and connected again it gets a new Unipile id and
 * every stored chat id answers 404. Both senders used to "refresh" through GET /api/v1/users/chats, which is not a chat list (it returns the account
 * owner's own profile), so the refresh could never find anything; and the follow-up sender did not even try when Unipile answered with an error status.
 *
 * The real list is GET /api/v1/chats (paginated by `cursor`). Every chat carries `attendee_provider_id`: the LinkedIn id of the other person, which is
 * what `leads.profile_id` holds.
 */

/** Unipile says the chat does not exist (for this account): 404 or 410. */
export function isChatGone(result: any): boolean {
    return Boolean(result) && result.ok === false && (result.status === 404 || result.status === 410);
}

const PAGE = 100;
const MAX_PAGES = 8;

/**
 * The id of the account's chat with this person, or null. Reads at most MAX_PAGES x PAGE chats (the newest first, which is where a live conversation is).
 * Never throws: a failed lookup is "not found" (the caller then starts a new chat or reports the failure).
 */
export async function findChatIdForProfile(unipileAccountId: string, profileId: string, log: any): Promise<string | null> {
    if (!unipileAccountId || !profileId)
        return null;
    try {
        const { apiKey, apiUrl } = getUnipileConfig();
        let cursor: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            const qs = `account_id=${encodeURIComponent(unipileAccountId)}&limit=${PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
            const res = await fetch(`${apiUrl}/api/v1/chats?${qs}`, { method: "GET", headers: { accept: "application/json", "X-API-KEY": apiKey } });
            if (!res.ok) {
                log?.warn?.({ status: res.status, page }, "[CHAT_RECOVERY] The chat list could not be read");
                return null;
            }
            const data: any = await res.json();
            const hit = (data.items || []).find((c: any) => c?.attendee_provider_id === profileId);
            if (hit?.id)
                return String(hit.id);
            cursor = data.cursor || null;
            if (!cursor)
                return null;
        }
        return null;
    }
    catch (err) {
        log?.warn?.({ err }, "[CHAT_RECOVERY] The chat list lookup failed");
        return null;
    }
}

/**
 * Is the failure the lead's own and final: LinkedIn will not let this account message this person (recipient refused, chat and attendee unknown),
 * as opposed to a rate limit, a provider outage or an account problem that would hit every lead? Only the first kind is ever written onto a lead.
 */
export function isLeadSpecificSendFailure(result: any): boolean {
    if (!result || result.ok !== false)
        return false;
    if (result.skipped)
        return true; // createChat answered 422: invalid recipient
    return [400, 404, 410, 422].includes(Number(result.status));
}

/** Does Unipile report the account as connected and working? If it cannot say, the answer is no (nothing is written onto a lead then). */
export async function unipileAccountHealthy(unipileAccountId: string, log: any): Promise<boolean> {
    try {
        const { apiKey, apiUrl } = getUnipileConfig();
        const res = await fetch(`${apiUrl}/api/v1/accounts/${encodeURIComponent(unipileAccountId)}`, { method: "GET", headers: { accept: "application/json", "X-API-KEY": apiKey } });
        if (!res.ok)
            return false;
        const data: any = await res.json();
        const sources: any[] = Array.isArray(data.sources) ? data.sources : [];
        return sources.length > 0 && sources.every((s) => s?.status === "OK");
    }
    catch (err) {
        log?.warn?.({ err }, "[CHAT_RECOVERY] The account status could not be read");
        return false;
    }
}

/** Starts every error note this module writes, so it can be told apart (and cleared) later. */
export const CHAT_ERROR_PREFIX = "Chat unavailable";

/**
 * Put the failure on the lead after recovery failed too. Two things, both on this lead only:
 *  - `error_message` always carries the reason;
 *  - a lead that is still in the follow-up sequence (status accepted/messaged at the follow-up step) is STOPPED: status and step 'failed', which the app
 *    already shows as "Stopped after an error: <reason>". Without that the cron picked the same lead on every tick and starved the account's others.
 * A lead in any other state (replied, ignored, finished, already failed) only gets the note: a manual send must not rewrite where it is in the funnel.
 */
export async function markLeadChatError(leadId: string, reason: string, log: any): Promise<void> {
    if (!leadId)
        return;
    const message = `${CHAT_ERROR_PREFIX}: ${reason}`.slice(0, 500);
    try {
        await execute(`UPDATE leads SET error_message = ?, updated_at = ? WHERE id = ?`, [message, new Date(), leadId]);
        const stopped: any = await execute(
            `UPDATE leads SET status = 'failed', process_step = 'failed', updated_at = ? WHERE id = ? AND status IN ('accepted', 'messaged') AND process_step = 'follow_up_message'`,
            [new Date(), leadId],
        );
        log?.warn?.({ lead_id: leadId, stopped: Number(stopped?.affectedRows ?? 0) === 1, reason }, "[CHAT_RECOVERY] The lead could not be messaged: marked with an error");
    }
    catch (err) {
        log?.warn?.({ err, lead_id: leadId }, "[CHAT_RECOVERY] Could not write the error onto the lead");
    }
}

/** A message went out: an earlier chat error note on a lead that is not stopped is stale. */
export async function clearLeadChatError(leadId: string): Promise<void> {
    if (!leadId)
        return;
    try {
        await execute(`UPDATE leads SET error_message = NULL WHERE id = ? AND status <> 'failed' AND error_message LIKE ?`, [leadId, `${CHAT_ERROR_PREFIX}%`]);
    }
    catch {
        /* a stale note must never fail a message that is already sent */
    }
}
