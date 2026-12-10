/**
 * Who sees which email account and thread.
 *
 *   owner / admin   every account of the workspace
 *   member          accounts they own (email_accounts.user_id) and accounts shared to the workspace
 *   viewer          shared accounts only, read only (they may change their OWN read, star, archive and snooze marks, nothing shared)
 *
 * A thread of an account the caller cannot see answers exactly like a missing thread (404), so an id cannot be probed.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { listWorkspaceMembers } from "../../../lib/workspace-role.js";

export type EmailCtx = {
    workspaceId: string;
    userId: string;
    role: string;
    log?: any;
    /** the object storage config of the Fastify instance (attachments), when configured */
    r2?: any;
    queues?: any;
};

export class EmailInboxError extends Error {
    status: number;
    code: string;
    extra: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
        super(message);
        this.name = "EmailInboxError";
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}
export const notFound = (what = "Thread") => new EmailInboxError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new EmailInboxError(403, "forbidden", message);
export const invalid = (field: string, message: string) => new EmailInboxError(400, "invalid_request", message, { violations: [{ field, message }] });

export const isElevated = (ctx: Pick<EmailCtx, "role">) => ctx.role === "owner" || ctx.role === "admin";
export function requireWrite(ctx: Pick<EmailCtx, "role">) {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot change the email inbox");
}

/** SQL condition on the account (alias ea = email_accounts, eia = email_inbox_accounts) for what the caller may see. */
export function visibleSql(ctx: EmailCtx, ea = "ea", eia = "eia"): { sql: string; params: string[] } {
    if (isElevated(ctx)) return { sql: "1=1", params: [] };
    if (ctx.role === "viewer") return { sql: `COALESCE(${eia}.shared, 0) = 1`, params: [] };
    return { sql: `(${ea}.user_id = ? OR COALESCE(${eia}.shared, 0) = 1)`, params: [ctx.userId] };
}

export const ACCOUNT_JOIN = `JOIN email_accounts ea ON ea.id = t.email_account_id AND ea.workspace_id = t.workspace_id
  LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = t.workspace_id AND eia.email_account_id = t.email_account_id`;

export type AccountRow = {
    id: string;
    workspace_id: string;
    user_id: string;
    name: string;
    provider: string;
    email_address: string;
    status: string;
    shared: number;
    enabled: number;
    scope: string;
    kind: string;
    external_account_id: string | null;
    [k: string]: any;
};

/** A visible account of the workspace with its inbox settings, or null (missing, foreign, or not visible to the caller). */
export async function visibleAccount(ctx: EmailCtx, accountId: string): Promise<AccountRow | null> {
    if (!accountId) return null;
    const vis = visibleSql(ctx);
    const row = (await queryOne(
        `SELECT ea.*, COALESCE(eia.shared, 0) AS shared, COALESCE(eia.enabled, 1) AS enabled, COALESCE(eia.scope, 'all') AS scope,
            COALESCE(eia.kind, IF(ea.provider = 'unipile', 'unipile', 'imap')) AS kind, eia.external_account_id AS external_account_id,
            eia.last_synced_at AS inbox_synced_at, eia.last_error AS inbox_error
       FROM email_accounts ea LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id
      WHERE ea.id = ? AND ea.workspace_id = ? AND ${vis.sql} LIMIT 1`,
        [accountId, ctx.workspaceId, ...vis.params],
    )) as AccountRow | null;
    return row;
}

/** Makes sure the inbox settings row of an account exists (kind and Unipile id derived from the account). Idempotent. */
export async function ensureInboxAccount(account: { id: string; workspace_id: string; provider?: string; settings_json?: any }): Promise<void> {
    const unipile = String(account.provider ?? "").toLowerCase() === "unipile";
    let external: string | null = null;
    if (unipile) {
        try {
            const s = typeof account.settings_json === "string" ? JSON.parse(account.settings_json) : account.settings_json ?? {};
            external = typeof s?.unipile_account_id === "string" ? s.unipile_account_id : null;
        } catch {
            external = null;
        }
    }
    await execute(
        `INSERT IGNORE INTO email_inbox_accounts (workspace_id, email_account_id, kind, external_account_id) VALUES (?, ?, ?, ?)`,
        [account.workspace_id, account.id, unipile ? "unipile" : "imap", external],
    );
}

/** A thread the caller may see, joined with its account. Null when missing, foreign or not visible. */
export async function visibleThread(ctx: EmailCtx, threadId: string): Promise<any | null> {
    if (!threadId) return null;
    const vis = visibleSql(ctx);
    return queryOne(
        `SELECT t.*, ea.email_address AS account_address, ea.name AS account_name, ea.user_id AS account_owner_id, ea.provider AS account_provider,
            COALESCE(eia.shared, 0) AS account_shared
       FROM email_threads t ${ACCOUNT_JOIN}
      WHERE t.id = ? AND t.workspace_id = ? AND ${vis.sql} LIMIT 1`,
        [threadId, ctx.workspaceId, ...vis.params],
    );
}

/** The threads among `ids` the caller may see (same rule). */
export async function visibleThreadIds(ctx: EmailCtx, ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const vis = visibleSql(ctx);
    const rows = (await query(
        `SELECT t.id FROM email_threads t ${ACCOUNT_JOIN} WHERE t.workspace_id = ? AND t.id IN (${unique.map(() => "?").join(",")}) AND ${vis.sql}`,
        [ctx.workspaceId, ...unique, ...vis.params],
    )) as { id: string }[];
    return new Set(rows.map((r) => r.id));
}

/** May this workspace member open the threads of the account? Used for assignment targets and notifications. */
export async function memberCanSeeAccount(workspaceId: string, userId: string, accountId: string): Promise<boolean> {
    const members = await listWorkspaceMembers(null, workspaceId);
    const m = members.find((x) => x.user_id === userId);
    if (!m) return false;
    if (m.role === "owner" || m.role === "admin") return true;
    const row = (await queryOne(
        `SELECT ea.user_id AS owner, COALESCE(eia.shared, 0) AS shared FROM email_accounts ea
           LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id
          WHERE ea.id = ? AND ea.workspace_id = ? LIMIT 1`,
        [accountId, workspaceId],
    )) as { owner: string; shared: number } | null;
    if (!row) return false;
    if (m.role === "viewer") return Number(row.shared) === 1;
    return row.owner === userId || Number(row.shared) === 1;
}
