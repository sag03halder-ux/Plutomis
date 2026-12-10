/**
 * Token refresh with a lease, so two processes never refresh one connection at once and a rotated refresh token is never lost.
 *
 * Protocol (every step is one atomic SQL statement on the connection row, see migration 225):
 *   1. LEASE   UPDATE ... SET lock_owner = <uuid>, lock_until = now + 2 min WHERE status IN (active, error) AND (lock_until IS NULL OR
 *              lock_until < now). Zero rows changed means somebody else is refreshing: the outcome is `busy` and nothing is sent.
 *   2. RECHECK read the row again under the lease: another process may have refreshed between our decision and our lease. If the
 *              token is fresh now, release and stop (no second refresh request is ever sent for the same expiry).
 *   3. CALL    adapter.refresh() with the decrypted refresh token (30 s deadline, shorter than the lease).
 *   4. WRITE   UPDATE ... SET access token, the ROTATED refresh token (same statement), expiry, counters, lease cleared WHERE
 *              lock_owner = <our uuid>. Fenced by the lease owner: a disconnect, a revoke or a reconnect cleared the lease meanwhile,
 *              so a stale result can never resurrect a disconnected connection or overwrite fresher tokens. The write is retried
 *              on a database error because the provider has already invalidated the old refresh token.
 *   5. FAILURE invalid_grant -> needs_reauth (every credential deleted, event integration.needs_reauth); transient -> counters and
 *              exponential back-off (after ERROR_AFTER_FAILURES in a row the status shows `error`, event integration.degraded);
 *              our own configuration missing -> recorded, the grant is left alone.
 *
 * Failure window: if this process dies between the provider rotating the token (3) and our write (4), the new refresh token is
 * lost; the stored old one is then refused by the provider and the connection lands in needs_reauth. A provider that rotates
 * refresh tokens makes this unavoidable for any client; the lease only narrows it to a crash inside a ~100 ms window.
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { encryptSecret, redactSecrets, SecretBoxError } from "../../lib/secret-box.js";
import { getAdapter, type IntegrationAdapter } from "./adapter.js";
import { ERROR_AFTER_FAILURES, REFRESH_LEASE_MS, backoffMs, healthIntervalSeconds, refreshLeadSeconds } from "./config.js";
import { emitIntegrationEvent } from "./activity.js";
import { CONNECTION_COLS, getConnection, readTokens, requireEncryption, tokenContext, toConnection, type ConnectionRecord } from "./connections.service.js";
import { AdapterConfigError, GrantRevokedError, IntegrationError, TransientProviderError } from "./errors.js";
import { getRateLimiter } from "./rate-limiter.js";

type Log = { warn?: (...a: any[]) => void; info?: (...a: any[]) => void; error?: (...a: any[]) => void } | undefined;

export type RefreshOutcome =
    | { outcome: "refreshed"; expiresAt: Date; rotated: boolean }
    | { outcome: "fresh" }
    | { outcome: "busy" }
    | { outcome: "needs_reauth" }
    | { outcome: "failed"; reason: string; retryAt: Date }
    | { outcome: "skipped"; reason: "not_found" | "inactive" | "no_adapter" | "no_refresh_token" | "backoff" | "config" };

export interface RefreshOptions {
    force?: boolean;
    log?: Log;
    now?: () => Date;
    /** tests: use this adapter instead of the registry */
    adapter?: IntegrationAdapter;
    /** the adapter call is aborted after this many ms (default 30000) */
    timeoutMs?: number;
    /** TESTS ONLY: runs after the refresh decision and before the lease is taken, to reproduce a race with another process */
    beforeLease?: () => Promise<void>;
}

const isFresh = (conn: { accessTokenExpiresAt: Date | null; hasAccessToken: boolean }, leadMs: number, now: Date) =>
    conn.hasAccessToken && (conn.accessTokenExpiresAt === null || conn.accessTokenExpiresAt.getTime() - now.getTime() > leadMs);

async function releaseLease(workspaceId: string, id: string, owner: string): Promise<void> {
    await execute(`UPDATE integration_connections SET lock_owner = NULL, lock_until = NULL WHERE workspace_id = ? AND id = ? AND lock_owner = ?`, [workspaceId, id, owner]).catch(() => undefined);
}

const DEAD = `access_token_enc = NULL, refresh_token_enc = NULL, metadata_enc = NULL, access_token_expires_at = NULL, refresh_token_expires_at = NULL, next_attempt_at = NULL, lock_owner = NULL, lock_until = NULL`;

/** needs_reauth: every credential is deleted. `owner` fences the write to the lease holder (null when no lease is held). */
export async function markNeedsReauth(conn: ConnectionRecord, reason: string, owner: string | null, log?: Log): Promise<boolean> {
    const res = await execute(
        `UPDATE integration_connections SET status = 'needs_reauth', ${DEAD}, last_error = ?, last_error_at = NOW(3)
          WHERE workspace_id = ? AND id = ? AND status IN ('active','error') ${owner ? "AND lock_owner = ?" : ""}`,
        owner ? [reason.slice(0, 250), conn.workspaceId, conn.id, owner] : [reason.slice(0, 250), conn.workspaceId, conn.id],
    );
    if (res.affectedRows < 1) return false;
    await emitIntegrationEvent(conn, "integration.needs_reauth", { payload: { reason: reason.slice(0, 100) }, log });
    return true;
}

/**
 * A failure that belongs to the ROW, not to the provider (credentials that cannot be decrypted: tampered, or the key is gone; or any
 * unexpected exception). The row backs off like a failed refresh, shows `error` (never needs_reauth: a missing key must not make us
 * delete grants that are perfectly good), and raises `integration.degraded` once a day for as long as it stays in error, so a bad row can never be selected again and
 * again and crowd healthy ones out of a sweep batch. `owner` fences the write to a refresh lease we hold.
 */
export async function recordRowFailure(
    workspaceId: string,
    id: string,
    code: string,
    o: { owner?: string | null; toError?: boolean; once?: boolean; log?: Log; now?: () => Date } = {},
): Promise<Date | null> {
    const now = (o.now ?? (() => new Date()))();
    const conn = await getConnection(workspaceId, id);
    if (!conn || (conn.status !== "active" && conn.status !== "error")) return null;
    // `once`: callers that run on every request (ensureFreshAccessToken) must not write on every call. While the back-off of an earlier
    // mark is still running the call does nothing; once it has elapsed the row is selected again (by the sweep, which also passes `once`)
    // and takes the normal path below, so its back-off is extended on the same capped schedule and the daily event is raised. A skip
    // that left the back-off alone would hand the same bad rows to every sweep and starve healthy ones out of the batch.
    if (o.once && conn.status === "error" && conn.lastError === code.slice(0, 250) && conn.nextAttemptAt && conn.nextAttemptAt.getTime() > now.getTime()) return conn.nextAttemptAt;
    const failures = conn.refreshErrorCount + 1;
    const retryAt = new Date(now.getTime() + backoffMs(failures));
    // A row that just failed is also not health-due until its back-off is over and a normal health interval has passed. Its back-off alone is
    // shorter than a sweep interval after the first few failures, which would hand the same never-checked bad rows to every sweep.
    const healthAt = new Date(Math.max(retryAt.getTime(), now.getTime() + healthIntervalSeconds() * 1000));
    const toError = Boolean(o.toError) || failures >= ERROR_AFTER_FAILURES || conn.status === "error";
    const res = await execute(
        `UPDATE integration_connections SET refresh_error_count = ?, last_error = ?, last_error_at = NOW(3), next_attempt_at = ?, ${toError ? "status = 'error'," : ""}
                next_health_at = CASE WHEN next_health_at IS NULL OR next_health_at < ? THEN ? ELSE next_health_at END,
                lock_owner = NULL, lock_until = NULL
          WHERE workspace_id = ? AND id = ? AND status IN ('active','error') ${o.owner ? "AND lock_owner = ?" : ""}`,
        o.owner ? [failures, code.slice(0, 250), retryAt, healthAt, healthAt, workspaceId, id, o.owner] : [failures, code.slice(0, 250), retryAt, healthAt, healthAt, workspaceId, id],
    );
    // While the row stays in error the event repeats once per day (the day is in the event's source_ref, so repeats within a day are dropped).
    if (res.affectedRows > 0 && toError) {
        await emitIntegrationEvent(conn, "integration.degraded", { payload: { reason: code.slice(0, 100), failures }, refSuffix: `row:${now.toISOString().slice(0, 10)}`, log: o.log });
    }
    return retryAt;
}

/**
 * A read of the stored credentials just succeeded on a row that was marked `credentials_unreadable` (the key came back, or the ciphertext
 * was repaired): put it back to active, reset the count, clear the back-off and the health deferral, so it does not sit in `error` until
 * the next refresh, which can be days away. Only that mark is cleared, and only while the row has not ended. Returns true when a row changed.
 */
export async function clearUnreadableMark(workspaceId: string, id: string): Promise<boolean> {
    const res = await execute(
        `UPDATE integration_connections SET status = 'active', last_error = NULL, last_error_at = NULL, refresh_error_count = 0, next_attempt_at = NULL, next_health_at = NULL
          WHERE workspace_id = ? AND id = ? AND status IN ('active','error') AND last_error = 'credentials_unreadable'`,
        [workspaceId, id],
    );
    return res.affectedRows > 0;
}

export async function refreshConnection(workspaceId: string, id: string, opts: RefreshOptions = {}): Promise<RefreshOutcome> {
    const now = opts.now ?? (() => new Date());
    const conn = await getConnection(workspaceId, id);
    if (!conn) return { outcome: "skipped", reason: "not_found" };
    if (conn.status !== "active" && conn.status !== "error") return { outcome: "skipped", reason: "inactive" };
    const adapter = opts.adapter ?? getAdapter(conn.provider);
    if (!adapter) return { outcome: "skipped", reason: "no_adapter" };
    const leadMs = (adapter.refreshLeadSeconds ?? refreshLeadSeconds()) * 1000;
    if (!opts.force && isFresh(conn, leadMs, now())) return { outcome: "fresh" };
    if (!opts.force && conn.nextAttemptAt && conn.nextAttemptAt.getTime() > now().getTime()) return { outcome: "skipped", reason: "backoff" };
    if (!conn.hasRefreshToken) {
        // An expired access token with nothing to renew it with can only be fixed by the user.
        if (conn.accessTokenExpiresAt && conn.accessTokenExpiresAt.getTime() <= now().getTime()) {
            await markNeedsReauth(conn, "no_refresh_token", null, opts.log);
            return { outcome: "needs_reauth" };
        }
        return { outcome: "skipped", reason: "no_refresh_token" };
    }
    requireEncryption();

    // 1. LEASE
    if (opts.beforeLease) await opts.beforeLease();
    const owner = randomUUID();
    const taken = await execute(
        `UPDATE integration_connections SET lock_owner = ?, lock_until = ?
          WHERE workspace_id = ? AND id = ? AND status IN ('active','error') AND (lock_until IS NULL OR lock_until < ?)`,
        [owner, new Date(now().getTime() + REFRESH_LEASE_MS), workspaceId, id, now()],
    );
    if (taken.affectedRows < 1) return { outcome: "busy" };

    let leaseHeld = true;
    try {
        // 2. RECHECK under the lease
        const fresh = await queryOne<any>(`SELECT ${CONNECTION_COLS} FROM integration_connections WHERE workspace_id = ? AND id = ?`, [workspaceId, id]);
        if (!fresh) return { outcome: "skipped", reason: "not_found" };
        const current = toConnection(fresh);
        if (!opts.force && isFresh(current, leadMs, now())) return { outcome: "fresh" };
        let tokens;
        try {
            tokens = await readTokens(workspaceId, id);
        } catch (err) {
            if (!(err instanceof SecretBoxError)) throw err;
            // tampered ciphertext or a lost key: back the row off and show it, keep the grant (see recordRowFailure)
            const retryAt = await recordRowFailure(workspaceId, id, "credentials_unreadable", { owner, toError: true, log: opts.log, now });
            leaseHeld = false;
            opts.log?.error?.({ connectionId: id, provider: current.provider, code: err.code }, "[integrations] stored credentials cannot be decrypted");
            return { outcome: "failed", reason: "credentials_unreadable", retryAt: retryAt ?? new Date(now().getTime() + backoffMs(1)) };
        }
        if (!tokens?.refreshToken) return { outcome: "skipped", reason: "no_refresh_token" };

        // 3. CALL
        let result;
        try {
            result = await adapter.refresh({ connection: current, refreshToken: tokens.refreshToken, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
        } catch (err: any) {
            if (err instanceof GrantRevokedError) {
                const changed = await markNeedsReauth(current, "invalid_grant", owner, opts.log);
                leaseHeld = false;
                opts.log?.warn?.({ connectionId: id, provider: current.provider }, "[integrations] provider refused the refresh token (invalid_grant); connection needs reauth");
                return changed ? { outcome: "needs_reauth" } : { outcome: "skipped", reason: "inactive" };
            }
            if (err instanceof AdapterConfigError) {
                await execute(
                    `UPDATE integration_connections SET last_error = 'adapter_config', last_error_at = NOW(3), next_attempt_at = ?, lock_owner = NULL, lock_until = NULL
                      WHERE workspace_id = ? AND id = ? AND lock_owner = ?`,
                    [new Date(now().getTime() + 5 * 60_000), workspaceId, id, owner],
                );
                leaseHeld = false;
                opts.log?.warn?.({ connectionId: id, provider: current.provider, message: err.message }, "[integrations] adapter is not configured");
                return { outcome: "skipped", reason: "config" };
            }
            const transient = err instanceof TransientProviderError ? err : new TransientProviderError("refresh_failed");
            const failures = current.refreshErrorCount + 1;
            const retryAt = new Date(now().getTime() + Math.max(backoffMs(failures), transient.retryAfterMs ?? 0));
            const toError = current.status === "active" && failures >= ERROR_AFTER_FAILURES;
            const code = (err instanceof TransientProviderError ? err.message : "refresh_failed").slice(0, 250);
            await execute(
                `UPDATE integration_connections SET refresh_error_count = ?, last_error = ?, last_error_at = NOW(3), next_attempt_at = ?, ${toError || current.status === "error" ? "status = 'error'," : ""}
                        lock_owner = NULL, lock_until = NULL
                  WHERE workspace_id = ? AND id = ? AND lock_owner = ?`,
                [failures, code, retryAt, workspaceId, id, owner],
            );
            leaseHeld = false;
            if (transient.retryAfterMs) await getRateLimiter()?.penalize(current.provider, id, { retryAfterMs: transient.retryAfterMs }).catch(() => undefined);
            if (toError || current.status === "error") await emitIntegrationEvent(current, "integration.degraded", { payload: { reason: "refresh_failing", failures }, refSuffix: `refresh:${now().toISOString().slice(0, 10)}`, log: opts.log });
            opts.log?.warn?.({ connectionId: id, provider: current.provider, failures, err: redactSecrets(err) }, "[integrations] token refresh failed");
            return { outcome: "failed", reason: code, retryAt };
        }

        // 4. WRITE (fenced by the lease; retried because the provider already rotated)
        const key = { workspaceId, provider: current.provider, externalAccountId: current.externalAccountId };
        const expiresAt = new Date(now().getTime() + (result.expiresInSeconds && result.expiresInSeconds > 0 ? result.expiresInSeconds : 3600) * 1000);
        const sets = [
            "access_token_enc = ?", "access_token_expires_at = ?", "status = 'active'", "last_error = NULL", "last_error_at = NULL",
            "last_refresh_at = NOW(3)", "refresh_error_count = 0", "next_attempt_at = NULL", "next_health_at = NULL", "lock_owner = NULL", "lock_until = NULL",
        ];
        const params: any[] = [encryptSecret(result.accessToken, { context: tokenContext(key, "access") }), expiresAt];
        const rotated = Boolean(result.refreshToken && result.refreshToken !== tokens.refreshToken);
        if (result.refreshToken) {
            sets.push("refresh_token_enc = ?", "refresh_token_expires_at = ?");
            params.push(
                encryptSecret(result.refreshToken, { context: tokenContext(key, "refresh") }),
                result.refreshTokenExpiresInSeconds ? new Date(now().getTime() + result.refreshTokenExpiresInSeconds * 1000) : null,
            );
        }
        if (result.scopes && result.scopes.length > 0) { sets.push("scopes = ?"); params.push(result.scopes.join(" ")); }
        let written = 0;
        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                written = (await execute(`UPDATE integration_connections SET ${sets.join(", ")} WHERE workspace_id = ? AND id = ? AND lock_owner = ?`, [...params, workspaceId, id, owner])).affectedRows;
                lastErr = undefined;
                break;
            } catch (err) {
                lastErr = err;
                await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
            }
        }
        if (lastErr) {
            opts.log?.error?.({ connectionId: id, rotated, err: redactSecrets(lastErr) }, "[integrations] refreshed tokens could not be stored");
            return { outcome: "failed", reason: "store_failed", retryAt: new Date(now().getTime() + backoffMs(1)) };
        }
        leaseHeld = false;
        if (written < 1) {
            // A disconnect, revoke or reconnect cleared the lease while the request was in flight (or the lease expired and was taken). The result is discarded on purpose.
            opts.log?.warn?.({ connectionId: id, rotated }, "[integrations] refresh result discarded: the connection changed while the request was in flight");
            return { outcome: "skipped", reason: "inactive" };
        }
        return { outcome: "refreshed", expiresAt, rotated };
    } finally {
        if (leaseHeld) await releaseLease(workspaceId, id, owner);
    }
}

/**
 * The call a channel module makes before every provider request: a usable access token, refreshed first when it is inside the lead
 * window. Throws IntegrationError 409 `needs_reauth` / `not_connected` when the user has to act, 503 `token_unavailable` when a refresh
 * is failing or another process holds the refresh for longer than we wait.
 */
export async function ensureFreshAccessToken(workspaceId: string, id: string, opts: RefreshOptions & { waitMs?: number } = {}): Promise<string> {
    const now = opts.now ?? (() => new Date());
    const deadline = Date.now() + (opts.waitMs ?? 5000);
    for (;;) {
        const out = await refreshConnection(workspaceId, id, opts);
        let tokens;
        try {
            tokens = await readTokens(workspaceId, id);
        } catch (err) {
            if (err instanceof SecretBoxError) {
                // A fresh row never reaches the decrypt step of refreshConnection, so this is where an unreadable one gets marked.
                await recordRowFailure(workspaceId, id, "credentials_unreadable", { toError: true, once: true, log: opts.log, now }).catch(() => undefined);
                throw new IntegrationError(503, "credentials_unreadable", "The stored credentials cannot be read");
            }
            throw err;
        }
        if (!tokens) throw new IntegrationError(404, "not_found", "Not found");
        if (tokens.status === "needs_reauth") throw new IntegrationError(409, "needs_reauth", "This integration needs to be reconnected");
        if (tokens.status === "revoked" || tokens.status === "disconnected") throw new IntegrationError(409, "not_connected", "This integration is not connected");
        const current = await getConnection(workspaceId, id);
        // The credentials were readable just now: a leftover unreadable mark (from before the key came back) no longer applies.
        if (current?.lastError === "credentials_unreadable") await clearUnreadableMark(workspaceId, id).catch(() => undefined);
        const adapter = opts.adapter ?? getAdapter(current?.provider ?? "");
        const leadMs = ((adapter?.refreshLeadSeconds ?? 0) * 1000) || 5000;
        if (tokens.accessToken && (tokens.accessTokenExpiresAt === null || tokens.accessTokenExpiresAt.getTime() - now().getTime() > Math.min(leadMs, 5000))) return tokens.accessToken;
        if (out.outcome === "busy" && Date.now() < deadline) { await new Promise((r) => setTimeout(r, 250)); continue; }
        throw new IntegrationError(503, "token_unavailable", "The access token could not be refreshed right now");
    }
}
