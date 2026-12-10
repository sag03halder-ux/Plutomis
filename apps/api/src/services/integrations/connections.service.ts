/**
 * The token vault: connections per workspace + provider + external account, with envelope-encrypted OAuth tokens.
 *
 * Same pattern as services/calendar/token-store.ts: every token column is encrypted with lib/secret-box.ts under a context that
 * names the row's natural key and the column (`tokenContext`), so a ciphertext cannot be moved to another row or column, and every
 * query carries workspace_id. Decrypted tokens leave this module only through `readTokens`, whose callers are the refresh service
 * and provider modules; nothing here logs or returns a token except there.
 *
 * Lifecycle: upsertConnection (connect or reconnect) -> active. refresh.service moves it to error / needs_reauth.
 * revokeConnection (the provider says the grant is gone) -> revoked. disconnectConnection (a person) -> disconnected.
 * Revoked, disconnected and needs_reauth rows hold no credential.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { canEncryptSecrets, decryptSecret, encryptSecret } from "../../lib/secret-box.js";
import { redactSecrets } from "../../lib/secret-box.js";
import { PROVIDER_RE } from "./config.js";
import { getAdapter } from "./adapter.js";
import { emitIntegrationEvent } from "./activity.js";
import { IntegrationError } from "./errors.js";

export type ConnectionStatus = "active" | "error" | "needs_reauth" | "revoked" | "disconnected";
export type HealthState = "healthy" | "degraded" | "unhealthy";

export interface ConnectionRecord {
    id: string;
    workspaceId: string;
    provider: string;
    externalAccountId: string;
    displayName: string | null;
    connectedByUserId: string | null;
    scopes: string[];
    status: ConnectionStatus;
    lastError: string | null;
    lastErrorAt: Date | null;
    lastRefreshAt: Date | null;
    refreshErrorCount: number;
    nextAttemptAt: Date | null;
    lastHealthCheckAt: Date | null;
    lastHealthStatus: HealthState | null;
    lastHealthMessage: string | null;
    healthErrorCount: number;
    accessTokenExpiresAt: Date | null;
    refreshTokenExpiresAt: Date | null;
    hasAccessToken: boolean;
    hasRefreshToken: boolean;
    connectedAt: Date;
    revokedAt: Date | null;
}

export interface TokenSet {
    status: ConnectionStatus;
    accessToken: string | null;
    refreshToken: string | null;
    accessTokenExpiresAt: Date | null;
    metadata: Record<string, unknown> | null;
}

export interface UpsertConnectionInput {
    workspaceId: string;
    provider: string;
    externalAccountId: string;
    displayName?: string | null;
    connectedByUserId?: string | null;
    scopes?: string[];
    accessToken: string;
    refreshToken?: string | null;
    accessTokenExpiresAt?: Date | null;
    refreshTokenExpiresAt?: Date | null;
    /** provider specific secrets or ids the module needs later; stored encrypted, never shown by the API */
    metadata?: Record<string, unknown> | null;
}

type Log = { warn?: (...a: any[]) => void; info?: (...a: any[]) => void; error?: (...a: any[]) => void } | undefined;

export interface HubCtx {
    workspaceId: string;
    userId: string;
    role: string;
    log?: Log;
}

export type EncryptedColumn = "access" | "refresh" | "metadata";

const part = (v: string) => encodeURIComponent(v);
/** The context an encrypted column of a connection is bound to. */
export function tokenContext(conn: { workspaceId: string; provider: string; externalAccountId: string }, column: EncryptedColumn): string {
    return `integration_connections/${part(conn.workspaceId)}/${part(conn.provider)}/${part(conn.externalAccountId)}/${column}`;
}

export function requireEncryption(): void {
    if (!canEncryptSecrets()) throw new IntegrationError(503, "encryption_unavailable", "Token encryption is not available: set APP_ENCRYPTION_KEYS");
}

const asDate = (v: any): Date | null => (v == null ? null : v instanceof Date ? v : new Date(v));
const splitScopes = (v: string | null | undefined) => (v ? v.split(/\s+/).filter(Boolean) : []);

export const CONNECTION_COLS = `id, workspace_id, provider, external_account_id, display_name, connected_by_user_id, scopes, status, last_error, last_error_at,
    last_refresh_at, refresh_error_count, next_attempt_at, last_health_check_at, last_health_status, last_health_message, health_error_count,
    access_token_expires_at, refresh_token_expires_at, access_token_enc IS NOT NULL AS has_access, refresh_token_enc IS NOT NULL AS has_refresh,
    connected_at, revoked_at`;

export function toConnection(r: any): ConnectionRecord {
    return {
        id: r.id,
        workspaceId: r.workspace_id,
        provider: r.provider,
        externalAccountId: r.external_account_id,
        displayName: r.display_name ?? null,
        connectedByUserId: r.connected_by_user_id ?? null,
        scopes: splitScopes(r.scopes),
        status: r.status,
        lastError: r.last_error ?? null,
        lastErrorAt: asDate(r.last_error_at),
        lastRefreshAt: asDate(r.last_refresh_at),
        refreshErrorCount: Number(r.refresh_error_count ?? 0),
        nextAttemptAt: asDate(r.next_attempt_at),
        lastHealthCheckAt: asDate(r.last_health_check_at),
        lastHealthStatus: r.last_health_status ?? null,
        lastHealthMessage: r.last_health_message ?? null,
        healthErrorCount: Number(r.health_error_count ?? 0),
        accessTokenExpiresAt: asDate(r.access_token_expires_at),
        refreshTokenExpiresAt: asDate(r.refresh_token_expires_at),
        hasAccessToken: Boolean(Number(r.has_access)),
        hasRefreshToken: Boolean(Number(r.has_refresh)),
        connectedAt: asDate(r.connected_at) as Date,
        revokedAt: asDate(r.revoked_at),
    };
}

const bad = (message: string) => new IntegrationError(400, "invalid_connection", message);

/**
 * Connect or reconnect an account. The natural key converges two racing callbacks on one row; a reconnect resets status, counters and any
 * refresh lease. A reconnect that brings NO refresh token (some providers send one only on the first consent) keeps the stored refresh
 * token and metadata instead of wiping them; a needs_reauth, revoked or disconnected row has none stored, so it simply stays without.
 */
export async function upsertConnection(input: UpsertConnectionInput, log?: Log): Promise<ConnectionRecord> {
    if (!input.workspaceId) throw bad("workspaceId is required");
    if (!PROVIDER_RE.test(input.provider)) throw bad("provider must be lower case letters, digits, - or _ (at most 40 characters)");
    if (!input.externalAccountId || input.externalAccountId.length > 190) throw bad("externalAccountId is required (at most 190 characters)");
    if (!input.accessToken) throw bad("accessToken is required");
    requireEncryption();
    const key = { workspaceId: input.workspaceId, provider: input.provider, externalAccountId: input.externalAccountId };
    const accessEnc = encryptSecret(input.accessToken, { context: tokenContext(key, "access") });
    const refreshEnc = input.refreshToken ? encryptSecret(input.refreshToken, { context: tokenContext(key, "refresh") }) : null;
    const metaEnc = input.metadata ? encryptSecret(JSON.stringify(input.metadata), { context: tokenContext(key, "metadata") }) : null;
    await execute(
        `INSERT INTO integration_connections
           (id, workspace_id, provider, external_account_id, display_name, connected_by_user_id, scopes, access_token_enc, refresh_token_enc, metadata_enc,
            access_token_expires_at, refresh_token_expires_at, status, connected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NOW(3))
         ON DUPLICATE KEY UPDATE
           display_name = VALUES(display_name), connected_by_user_id = VALUES(connected_by_user_id), scopes = VALUES(scopes),
           access_token_enc = VALUES(access_token_enc), refresh_token_enc = COALESCE(VALUES(refresh_token_enc), refresh_token_enc),
           refresh_token_expires_at = IF(VALUES(refresh_token_enc) IS NULL, refresh_token_expires_at, VALUES(refresh_token_expires_at)),
           metadata_enc = COALESCE(VALUES(metadata_enc), metadata_enc), access_token_expires_at = VALUES(access_token_expires_at),
           status = 'active', last_error = NULL, last_error_at = NULL, refresh_error_count = 0, next_attempt_at = NULL,
           health_error_count = 0, last_health_status = NULL, last_health_message = NULL, last_health_check_at = NULL, next_health_at = NULL,
           lock_owner = NULL, lock_until = NULL, revoked_at = NULL, connected_at = NOW(3)`,
        [
            randomUUID(), input.workspaceId, input.provider, input.externalAccountId, input.displayName?.slice(0, 255) ?? null,
            input.connectedByUserId ?? null, (input.scopes ?? []).join(" "), accessEnc, refreshEnc, metaEnc,
            input.accessTokenExpiresAt ?? null, input.refreshTokenExpiresAt ?? null,
        ],
    );
    const row = await queryOne<any>(
        `SELECT ${CONNECTION_COLS} FROM integration_connections WHERE workspace_id = ? AND provider = ? AND external_account_id = ?`,
        [input.workspaceId, input.provider, input.externalAccountId],
    );
    const conn = toConnection(row);
    await emitIntegrationEvent(conn, "integration.connected", { actorUserId: input.connectedByUserId, log });
    return conn;
}

export async function getConnection(workspaceId: string, id: string): Promise<ConnectionRecord | null> {
    const row = await queryOne<any>(`SELECT ${CONNECTION_COLS} FROM integration_connections WHERE workspace_id = ? AND id = ?`, [workspaceId, id]);
    return row ? toConnection(row) : null;
}

export async function listConnections(workspaceId: string, filter: { provider?: string; status?: ConnectionStatus } = {}): Promise<ConnectionRecord[]> {
    const where = ["workspace_id = ?"];
    const params: any[] = [workspaceId];
    if (filter.provider) { where.push("provider = ?"); params.push(filter.provider); }
    if (filter.status) { where.push("status = ?"); params.push(filter.status); }
    const rows = await query<any>(`SELECT ${CONNECTION_COLS} FROM integration_connections WHERE ${where.join(" AND ")} ORDER BY connected_at DESC, id LIMIT 500`, params);
    return rows.map(toConnection);
}

/** Decrypted tokens of one connection. Throws SecretBoxError when a column was tampered with or the key is gone. Only for the refresh service and provider modules. */
export async function readTokens(workspaceId: string, id: string): Promise<TokenSet | null> {
    const row = await queryOne<any>(
        `SELECT workspace_id, provider, external_account_id, status, access_token_enc, refresh_token_enc, metadata_enc, access_token_expires_at
           FROM integration_connections WHERE workspace_id = ? AND id = ?`,
        [workspaceId, id],
    );
    if (!row) return null;
    const key = { workspaceId: row.workspace_id, provider: row.provider, externalAccountId: row.external_account_id };
    let metadata: Record<string, unknown> | null = null;
    if (row.metadata_enc) {
        try { metadata = JSON.parse(decryptSecret(row.metadata_enc, { context: tokenContext(key, "metadata") })); } catch (err: any) { if (err?.name === "SecretBoxError") throw err; metadata = null; }
    }
    return {
        status: row.status,
        accessToken: row.access_token_enc ? decryptSecret(row.access_token_enc, { context: tokenContext(key, "access") }) : null,
        refreshToken: row.refresh_token_enc ? decryptSecret(row.refresh_token_enc, { context: tokenContext(key, "refresh") }) : null,
        accessTokenExpiresAt: asDate(row.access_token_expires_at),
        metadata,
    };
}

const WIPE = `access_token_enc = NULL, refresh_token_enc = NULL, metadata_enc = NULL, access_token_expires_at = NULL, refresh_token_expires_at = NULL,
              lock_owner = NULL, lock_until = NULL, next_attempt_at = NULL`;

/**
 * Ends a connection and deletes every credential in it. `revoked`: the provider (or a module) reports the grant is gone.
 * Idempotent: a connection that is already revoked or disconnected is left as it is and no second event is written.
 * Returns false when nothing changed (unknown id or already ended).
 */
export async function revokeConnection(workspaceId: string, id: string, reason: string, log?: Log): Promise<boolean> {
    return endConnection(workspaceId, id, "revoked", reason, null, log);
}

async function endConnection(workspaceId: string, id: string, status: "revoked" | "disconnected", reason: string, actorUserId: string | null, log?: Log): Promise<boolean> {
    const res = await execute(
        `UPDATE integration_connections SET status = ?, ${WIPE}, last_error = ?, last_error_at = NOW(3), revoked_at = NOW(3)
          WHERE workspace_id = ? AND id = ? AND status NOT IN ('revoked','disconnected')`,
        [status, reason.slice(0, 250), workspaceId, id],
    );
    if (res.affectedRows < 1) return false;
    const conn = await getConnection(workspaceId, id);
    if (conn) await emitIntegrationEvent(conn, status === "revoked" ? "integration.revoked" : "integration.disconnected", { actorUserId, payload: { reason: reason.slice(0, 100) }, log });
    return true;
}

const isAdminRole = (role: string) => role === "owner" || role === "admin";

/** True for roles that may change connections. Members and viewers read only. */
export const canWrite = (role: string) => isAdminRole(role);

/**
 * A person disconnects an account: revoke at the provider (best effort, a failure never blocks the disconnect), then delete every
 * credential and mark it disconnected. Owners and admins only. A foreign or unknown id is the same 404.
 */
export async function disconnectConnection(ctx: HubCtx, id: string): Promise<{ id: string; status: ConnectionStatus; provider_revoked: boolean }> {
    if (!canWrite(ctx.role)) throw new IntegrationError(403, "forbidden", "Only workspace owners and admins can disconnect an integration");
    const conn = await getConnection(ctx.workspaceId, id);
    if (!conn) throw new IntegrationError(404, "not_found", "Not found");
    if (conn.status === "disconnected" || conn.status === "revoked") return { id, status: conn.status, provider_revoked: false };
    let providerRevoked = false;
    const adapter = getAdapter(conn.provider);
    if (adapter?.revoke) {
        try {
            const tokens = await readTokens(ctx.workspaceId, id);
            if (tokens && (tokens.refreshToken || tokens.accessToken)) {
                providerRevoked = await adapter.revoke({ connection: conn, refreshToken: tokens.refreshToken, accessToken: tokens.accessToken, signal: AbortSignal.timeout(15_000) });
            }
        } catch (err) {
            ctx.log?.warn?.({ err: redactSecrets(err), connectionId: id }, "[integrations] provider revoke failed during disconnect");
        }
    }
    await endConnection(ctx.workspaceId, id, "disconnected", "user_disconnect", ctx.userId, ctx.log);
    const after = await getConnection(ctx.workspaceId, id);
    return { id, status: after?.status ?? "disconnected", provider_revoked: providerRevoked };
}

/** The public (API) shape of a connection: no token, no ciphertext, no lease. */
export function toPublicConnection(c: ConnectionRecord) {
    return {
        id: c.id,
        provider: c.provider,
        external_account_id: c.externalAccountId,
        display_name: c.displayName,
        connected_by_user_id: c.connectedByUserId,
        scopes: c.scopes,
        status: c.status,
        needs_reauth: c.status === "needs_reauth",
        connected_at: c.connectedAt.toISOString(),
        revoked_at: c.revokedAt?.toISOString() ?? null,
        access_token_expires_at: c.accessTokenExpiresAt?.toISOString() ?? null,
        last_refresh_at: c.lastRefreshAt?.toISOString() ?? null,
        refresh_error_count: c.refreshErrorCount,
        last_error: c.lastError,
        last_error_at: c.lastErrorAt?.toISOString() ?? null,
        health: {
            status: c.lastHealthStatus,
            message: c.lastHealthMessage,
            checked_at: c.lastHealthCheckAt?.toISOString() ?? null,
            error_count: c.healthErrorCount,
        },
    };
}
