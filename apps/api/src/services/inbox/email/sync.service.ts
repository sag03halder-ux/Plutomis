/**
 * Pulling mail into the store.
 *
 *  - IMAP accounts are polled by the existing cron:check-email-replies (it now hands every message it reads to ingestEmail); a person can
 *    also press "Sync" for the last N days (`syncAccount`), which reads the inbox and the sent folder.
 *  - Unipile accounts are pulled by the minute cron (`syncUnipileAccounts`) from their stored cursor date, and one message at a time when
 *    Unipile's email webhook fires (`handleUnipileEmailEvent`, which fetches the message by id instead of trusting the payload).
 * A sync holds a short lease on the account row so two syncs never overlap.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { ensureInboxAccount, notFound, requireWrite, visibleAccount, type EmailCtx } from "./access.js";
import { ingestEmail, type IngestOptions } from "./ingest.service.js";
import { emailProviders } from "./providers/index.js";

const MAX_PER_SYNC = 300;
const LEASE_SECONDS = 120;

async function lease(ws: string, accountId: string): Promise<boolean> {
    const res = await execute(
        `UPDATE email_inbox_accounts SET sync_lock_until = DATE_ADD(NOW(3), INTERVAL ? SECOND) WHERE workspace_id = ? AND email_account_id = ? AND (sync_lock_until IS NULL OR sync_lock_until < NOW(3))`,
        [LEASE_SECONDS, ws, accountId],
    );
    return (res?.affectedRows ?? 0) === 1;
}

export type SyncResult = { fetched: number; inserted: number; skipped: number; locked?: boolean; error?: string };

/** Reads one account since a date and ingests it. Never throws; the outcome is on the account row. */
export async function syncAccountRow(account: any, since: Date, opts: IngestOptions & { limit?: number } = {}): Promise<SyncResult> {
    const ws = account.workspace_id;
    await ensureInboxAccount(account);
    if (!(await lease(ws, account.id))) return { fetched: 0, inserted: 0, skipped: 0, locked: true };
    const res: SyncResult = { fetched: 0, inserted: 0, skipped: 0 };
    try {
        const inbox = (await queryOne(`SELECT kind, external_account_id, enabled FROM email_inbox_accounts WHERE workspace_id = ? AND email_account_id = ?`, [ws, account.id])) as any;
        if (Number(inbox?.enabled) === 0) return res;
        const providers = emailProviders();
        let items: any[] = [];
        if (inbox?.kind === "unipile") {
            if (!inbox.external_account_id) throw new Error("This email account is not fully connected. Reconnect it and try again.");
            let cursor: string | null = null;
            do {
                const page = await providers.unipile.list(inbox.external_account_id, { since, limit: 50, cursor });
                items.push(...page.items);
                cursor = page.cursor;
            } while (cursor && items.length < (opts.limit ?? MAX_PER_SYNC));
        } else {
            items = await providers.imapFetch(account, { since, limit: opts.limit ?? MAX_PER_SYNC });
        }
        res.fetched = items.length;
        for (const email of items.slice(0, opts.limit ?? MAX_PER_SYNC)) {
            const r = await ingestEmail(account, email, opts);
            if (r.inserted) res.inserted++;
            else res.skipped++;
        }
        await execute(`UPDATE email_inbox_accounts SET last_synced_at = ?, last_error = NULL WHERE workspace_id = ? AND email_account_id = ?`, [new Date(), ws, account.id]);
    } catch (err: any) {
        res.error = String(err?.message ?? err).slice(0, 500);
        await execute(`UPDATE email_inbox_accounts SET last_error = ? WHERE workspace_id = ? AND email_account_id = ?`, [res.error, ws, account.id]).catch(() => undefined);
    } finally {
        await execute(`UPDATE email_inbox_accounts SET sync_lock_until = NULL WHERE workspace_id = ? AND email_account_id = ?`, [ws, account.id]).catch(() => undefined);
    }
    return res;
}

/** The "Sync" button: the last `days` days of one account the caller can see. */
export async function syncAccount(ctx: EmailCtx, accountId: string, days: number): Promise<SyncResult> {
    requireWrite(ctx);
    const account = await visibleAccount(ctx, accountId);
    if (!account) throw notFound("Email account");
    if (account.status !== "active") return { fetched: 0, inserted: 0, skipped: 0, error: `This email account is ${account.status}` };
    return syncAccountRow(account, new Date(Date.now() - days * 86400_000), { r2: ctx.r2, queues: ctx.queues, log: ctx.log });
}

/** Minute cron: new mail of Unipile accounts since the last successful sync (first run: the last day). */
export async function syncUnipileAccounts(opts: IngestOptions = {}) {
    const rows = (await query(
        `SELECT ea.*, eia.last_synced_at AS inbox_synced_at FROM email_accounts ea
           JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id
          WHERE eia.kind = 'unipile' AND eia.enabled = 1 AND ea.status = 'active' AND eia.external_account_id IS NOT NULL
            AND (eia.last_synced_at IS NULL OR eia.last_synced_at < ?) LIMIT 50`,
        [new Date(Date.now() - 2 * 60_000)],
    )) as any[];
    let inserted = 0;
    for (const a of rows) {
        const since = a.inbox_synced_at ? new Date(new Date(a.inbox_synced_at).getTime() - 5 * 60_000) : new Date(Date.now() - 86400_000);
        const r = await syncAccountRow(a, since, opts);
        inserted += r.inserted;
    }
    return { accounts: rows.length, inserted };
}

/** Unipile `email` webhook: find the account by its Unipile id, fetch the message by id, ingest it. Unknown accounts do nothing. */
export async function handleUnipileEmailEvent(payload: any, opts: IngestOptions = {}): Promise<{ handled: boolean; reason?: string; inserted?: boolean }> {
    const unipileAccount = String(payload?.account_id ?? "");
    const emailId = String(payload?.email_id ?? payload?.id ?? payload?.provider_id ?? "");
    if (!unipileAccount || !emailId) return { handled: false, reason: "missing_ids" };
    const rows = (await query(
        `SELECT ea.* FROM email_accounts ea JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id
          WHERE eia.external_account_id = ? AND eia.kind = 'unipile' LIMIT 5`,
        [unipileAccount],
    )) as any[];
    if (rows.length === 0) return { handled: false, reason: "unknown_account" };
    const email = await emailProviders().unipile.get(unipileAccount, emailId);
    if (!email) return { handled: false, reason: "not_found" };
    let inserted = false;
    for (const account of rows) {
        const r = await ingestEmail(account, email, opts);
        inserted = inserted || r.inserted;
    }
    return { handled: true, inserted };
}
