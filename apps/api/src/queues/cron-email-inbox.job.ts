import { sweepOutbox } from "../services/inbox/email/send.service.js";
import { syncUnipileAccounts } from "../services/inbox/email/sync.service.js";

export const CRON_EMAIL_INBOX_JOB = "cron:email-inbox";
/** The delayed queue job that sends one queued message right after its undo window. */
export const EMAIL_INBOX_SEND_JOB = "email-inbox:send";

/** Every minute: send queued messages that are due (the delayed job is the fast path), fail stuck sends, pull new mail of Unipile accounts. */
export async function runCronEmailInboxJob(log: any, deps: { r2?: any } = {}) {
    const outbox = await sweepOutbox({ log, r2: deps.r2 });
    const sync = await syncUnipileAccounts({ r2: deps.r2, log }).catch((err) => {
        log.warn({ err: String(err?.message ?? err) }, "[email-inbox] unipile sync failed");
        return { accounts: 0, inserted: 0 };
    });
    return { success: true, outbox, sync };
}
