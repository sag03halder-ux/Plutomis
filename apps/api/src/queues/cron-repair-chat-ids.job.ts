import { accountsReconnectedRecently, repairChatIdsForAccount } from "../lib/linkedin-chat-repair.js";

export const CRON_REPAIR_CHAT_IDS_JOB = "cron:repair-chat-ids";

/**
 * Hourly: for every live account whose Unipile id changed in the last 7 days (removed at Unipile and connected again), point the leads whose stored chat id
 * died with the old Unipile account at the account's chat with the same person. Cheap (one chat-list read per account) and idempotent; it keeps trying for a
 * week because Unipile syncs the account's chats in the background after a connect, so the first runs may see an incomplete list.
 * See lib/linkedin-chat-repair.ts.
 */
export async function runCronRepairChatIdsJob(log: any) {
    const accounts = await accountsReconnectedRecently(7);
    const results: any[] = [];
    for (const account of accounts) {
        try {
            const r = await repairChatIdsForAccount(account, log, { apply: true });
            results.push({ account_id: account.id, ...r });
        }
        catch (err) {
            log.warn({ err, account_id: account.id }, "[CHAT_REPAIR] repair failed for an account");
            results.push({ account_id: account.id, error: true });
        }
    }
    const fixed = results.reduce((n, r) => n + (r.fixed ?? 0), 0);
    log.info({ job: CRON_REPAIR_CHAT_IDS_JOB, accounts: accounts.length, fixed }, "[CHAT_REPAIR] run done");
    return { success: true, accounts: accounts.length, fixed, results };
}
