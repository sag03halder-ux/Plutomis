import { queryOne } from "@plutomis/db";
import { findAliasedAccount } from "../../lib/linkedin-account-lifecycle.js";
/**
 * Resolve a caller-supplied `account_id` (which may be either the internal
 * `linkedin_accounts.id` UUID or the Unipile-hosted account id string) to the
 * Unipile-hosted account id we need to send on every Unipile API call.
 *
 * `workspaceId`: when given, only an account of that workspace is found (our id, its Unipile id, or an earlier Unipile id of
 * one of its accounts). Every request path passes the verified workspace, so another customer's id (or an old Unipile id of
 * another customer's account) is "not found" here as well as in the workspace guard.
 *
 * Throws `HttpError { status, error_code, message }` if no row matches.
 */
export async function resolveUnipileAccountId(accountId, workspaceId?: string | null) {
    if (!accountId) {
        const err = new Error("account_id is required");
        err.status = 400;
        err.error_code = "bad_request";
        throw err;
    }
    const scope = workspaceId ? " AND workspace_id = ?" : "";
    const scoped = (id: string) => (workspaceId ? [id, workspaceId] : [id]);
    // First try matching by DB UUID (most common — frontend uses the linkedin_accounts.id)
    let row = await queryOne(
        `SELECT id, account_id, status, workspace_id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)${scope} LIMIT 1`,
        scoped(accountId),
    );
    // Fall back to matching by the Unipile account id string (in case the caller
    // already had the Unipile id and didn't need translation).
    if (!row) {
        row = await queryOne(
            `SELECT id, account_id, status, workspace_id FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ?)${scope} LIMIT 1`,
            scoped(accountId),
        );
    }
    // an earlier Unipile id of an account whose Unipile id changed on reconnect (only a live account, and only of this workspace)
    if (!row) {
        const aliased = await findAliasedAccount(accountId, workspaceId || undefined);
        row = aliased && !aliased.removed_at ? aliased : null;
    }
    if (!row || !row.account_id) {
        const err = new Error(`LinkedIn account not found: ${accountId}`);
        err.status = 404;
        err.error_code = "account_not_found";
        throw err;
    }
    return { unipileAccountId: row.account_id, row };
}
/**
 * Same as `resolveUnipileAccountId` but returns null instead of throwing on miss.
 * Useful for optional/best-effort callers.
 */
export async function tryResolveUnipileAccountId(accountId, workspaceId?: string | null) {
    if (!accountId)
        return null;
    try {
        const { unipileAccountId, row } = await resolveUnipileAccountId(accountId, workspaceId);
        return { unipileAccountId, row };
    }
    catch {
        return null;
    }
}
