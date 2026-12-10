import { query } from "@plutomis/db";
function toIso(value) {
    if (!value)
        return value ?? null;
    return value instanceof Date ? value.toISOString() : value;
}
export function formatEmailAccountForLegacy(account) {
    const createdAt = toIso(account.created_at);
    return {
        id: account.id,
        $id: account.id,
        workspace_id: account.workspace_id,
        user_id: account.user_id,
        name: account.name,
        provider: account.provider,
        email_address: account.email_address,
        smtp_host: account.smtp_host,
        smtp_port: account.smtp_port,
        smtp_secure: account.smtp_secure,
        smtp_user: account.smtp_user,
        imap_host: account.imap_host,
        imap_port: account.imap_port,
        imap_secure: account.imap_secure,
        imap_configured: Boolean(account.imap_host && account.imap_port),
        from_name: account.from_name || null,
        from_email: account.from_email || null,
        status: account.status,
        warmup_enabled: account.warmup_enabled,
        warmup_status: account.warmup_status,
        warmup_started_at: toIso(account.warmup_started_at),
        sent_today: account.sent_today ?? 0,
        daily_limit: account.daily_limit,
        last_sent_at: toIso(account.last_sent_at),
        last_sync_at: toIso(account.last_sync_at),
        daily_warmup_schedule: account.warmup_schedule,
        error_message: account.error_message,
        settings_json: account.settings_json,
        created_at: createdAt,
        $createdAt: createdAt,
    };
}
export async function listEmailAccounts(_db, input, log) {
    const accounts = await query("SELECT * FROM email_accounts WHERE workspace_id = ?", [input.workspace_id]);
    const sanitizedAccounts = accounts.map(formatEmailAccountForLegacy);
    log.info({ workspace_id: input.workspace_id, count: sanitizedAccounts.length }, "Email accounts listed");
    return { success: true, accounts: sanitizedAccounts };
}
