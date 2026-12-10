function toIso(value) {
    if (!value)
        return null;
    return value instanceof Date ? value.toISOString() : String(value);
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatLinkedInAccountForLegacy(account, workspaceName) {
    const accountName = account.account_name ||
        [account.first_name, account.last_name].filter(Boolean).join(" ").trim() ||
        account.email ||
        "LinkedIn Account";
    const createdAt = toIso(account.created_at);
    const updatedAt = toIso(account.updated_at);
    const lastActivity = toIso(account.last_activity);
    return {
        id: account.id,
        $id: account.id,
        workspace_id: account.workspace_id,
        user_id: account.user_id,
        account_id: account.account_id,
        unipile_account_id: account.account_id,
        account_name: accountName,
        name: accountName,
        first_name: account.first_name,
        last_name: account.last_name,
        email: account.email,
        linkedin_email: account.email,
        headline: account.headline,
        location: account.location,
        status: account.status,
        is_premium: Boolean(account.is_premium),
        connections_count: account.connections_count ?? 0,
        profile_picture_url: account.profile_picture_url,
        profile_url: account.profile_url,
        last_activity: lastActivity,
        daily_limit: account.daily_import_limit,
        weekly_connection_limit: account.weekly_connection_limit,
        weekly_message_limit: account.weekly_message_limit,
        weekly_inmail_limit: account.weekly_inmail_limit,
        connection_min_delay: account.connection_min_delay,
        connection_max_delay: account.connection_max_delay,
        message_min_delay: account.message_min_delay,
        message_max_delay: account.message_max_delay,
        inmail_min_delay: account.inmail_min_delay,
        inmail_max_delay: account.inmail_max_delay,
        linkedin_account_type: account.linkedin_account_type,
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
        workspace_name: workspaceName ?? "Default workspace",
    };
}
