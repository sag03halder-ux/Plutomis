import { execute } from "@plutomis/db";
import { unipileFetch } from "../lib/unipile.js";
import { classifyLinkedInAccount } from "../lib/linkedin-account-type.js";
export async function runRefreshAccountAction(db, data, log) {
    try {
        const unipileAccountId = encodeURIComponent(data.unipile_account_id);
        // Independent calls, so run them together. The account lookup carries the seat
        // information and must not fail the whole refresh when it errors.
        const [profile, accountDetails] = await Promise.all([
            unipileFetch(`/api/v1/users/me?account_id=${unipileAccountId}`),
            unipileFetch(`/api/v1/accounts/${unipileAccountId}`).catch((lookupErr) => {
                const reason = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
                log?.warn({ account_id: data.account_id, error: reason }, "[ACTION_REFRESH_ACCOUNT] Account type lookup failed — keeping stored type");
                return null;
            }),
        ]);
        const updatedName = profile.name || undefined;
        const updatedProfileUrl = profile.profile_url || undefined;
        const updatedFirstName = profile.first_name || undefined;
        const updatedLastName = profile.last_name || undefined;
        const updatedLocation = profile.location || undefined;
        const updatedHeadline = profile.headline || undefined;
        const updatedConnectionsCount = profile.connections_count || undefined;
        // Sales Navigator / Recruiter seats are on the account object, not the profile.
        // A successful lookup is authoritative, as in POST /linkedin-accounts/refresh-data:
        // it upgrades a new seat and downgrades a lapsed one. A failed lookup leaves the
        // stored type and premium flag untouched.
        let accountType = null;
        let isPremium = null;
        if (accountDetails) {
            const classified = classifyLinkedInAccount(accountDetails);
            accountType = classified.accountType;
            isPremium = classified.isPremium ? 1 : 0;
        }
        // The display name column is account_name; linkedin_accounts has no `name` column.
        await execute(`UPDATE linkedin_accounts SET
        account_name = COALESCE(?, account_name),
        profile_url = COALESCE(?, profile_url),
        first_name = COALESCE(?, first_name),
        last_name = COALESCE(?, last_name),
        location = COALESCE(?, location),
        headline = COALESCE(?, headline),
        connections_count = COALESCE(?, connections_count),
        linkedin_account_type = COALESCE(?, linkedin_account_type),
        is_premium = COALESCE(?, is_premium),
        updated_at = ?
      WHERE id = ?`, [
            updatedName ?? null,
            updatedProfileUrl ?? null,
            updatedFirstName ?? null,
            updatedLastName ?? null,
            updatedLocation ?? null,
            updatedHeadline ?? null,
            updatedConnectionsCount ?? null,
            accountType,
            isPremium,
            new Date(),
            data.account_id,
        ]);
        log?.info({ account_id: data.account_id }, "[ACTION_REFRESH_ACCOUNT] Refreshed");
        return { success: true, account_id: data.account_id };
    }
    catch (error) {
        const err = error;
        log?.error({ account_id: data.account_id, error: err.message }, "[ACTION_REFRESH_ACCOUNT] Failed");
        return { success: false, account_id: data.account_id, error: err.message };
    }
}
