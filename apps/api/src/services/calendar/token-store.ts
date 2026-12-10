/**
 * Persistence for calendar connections, their calendars and the OAuth state rows (migration 45).
 *
 * Everything that touches a token goes through here: tokens are envelope-encrypted (lib/secret-box.ts) before they reach
 * SQL and decrypted only by `readTokens`, whose result stays inside the provider. Every query carries workspace_id.
 * Each encrypted column is bound to the connection's natural key (workspace, user, provider, account email) and the
 * column name, so a ciphertext cannot be moved to another row or column.
 *
 * The interface exists so the Google provider and the routes can be tested against an in-memory store; the SQL
 * implementation is verified against a real MariaDB (calendar-realdb.test.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { canEncryptSecrets, decryptSecret, encryptSecret } from "../../lib/secret-box.js";
import type { ProviderCalendar, ProviderName } from "./provider.js";

export type ConnectionStatus = "active" | "revoked" | "error";
/** Why a connection is revoked: the user disconnected, or Google refused the refresh token (invalid_grant). */
export type RevokeReason = "user_disconnect" | "auth_revoked";

export interface ConnectionRecord {
    id: string;
    workspaceId: string;
    userId: string;
    provider: ProviderName;
    accountEmail: string;
    scopes: string[];
    status: ConnectionStatus;
    lastError: string | null;
    lastErrorAt: Date | null;
    connectedAt: Date;
    revokedAt: Date | null;
    accessTokenExpiresAt: Date | null;
    hasRefreshToken: boolean;
}

export interface TokenSet {
    status: ConnectionStatus;
    refreshToken: string | null;
    accessToken: string | null;
    accessTokenExpiresAt: Date | null;
}

export interface CalendarRecord {
    id: string;
    workspaceId: string;
    connectionId: string;
    externalId: string;
    summary: string;
    timeZone: string | null;
    accessRole: string;
    isPrimary: boolean;
    selectedForAvailability: boolean;
    selectedForBooking: boolean;
}

export interface OAuthStateInput {
    workspaceId: string;
    userId: string;
    stateHash: string;
    codeVerifier: string;
    binderHash: string | null;
    redirectOrigin: string | null;
    redirectPath: string;
    scopes: string[];
    ttlSeconds: number;
}

export interface OAuthStateRecord {
    id: string;
    workspaceId: string;
    userId: string;
    codeVerifier: string;
    binderHash: string | null;
    redirectOrigin: string | null;
    redirectPath: string;
    scopes: string[];
}

export type ClaimResult =
    | { ok: true; state: OAuthStateRecord }
    | { ok: false; reason: "unknown" | "used" | "expired" };

export interface UpsertConnectionInput {
    workspaceId: string;
    userId: string;
    provider: ProviderName;
    accountEmail: string;
    scopes: string[];
    refreshToken: string;
    accessToken: string;
    accessTokenExpiresAt: Date;
}

export interface CalendarStore {
    upsertConnection(input: UpsertConnectionInput): Promise<ConnectionRecord>;
    getConnection(workspaceId: string, id: string): Promise<ConnectionRecord | null>;
    listConnections(workspaceId: string, filter?: { userId?: string }): Promise<ConnectionRecord[]>;
    /** Decrypted tokens. Only the provider calls this. */
    readTokens(workspaceId: string, id: string): Promise<TokenSet | null>;
    /** Stores a refreshed access token (and a rotated refresh token when Google sent one) and clears a previous error. */
    saveAccessToken(workspaceId: string, id: string, input: { accessToken: string; expiresAt: Date; refreshToken?: string }): Promise<void>;
    /** Deletes every token and marks the row revoked. Returns false when the row does not exist. */
    markRevoked(workspaceId: string, id: string, reason: RevokeReason): Promise<boolean>;
    markError(workspaceId: string, id: string, message: string): Promise<void>;

    replaceCalendars(workspaceId: string, connectionId: string, calendars: ProviderCalendar[]): Promise<CalendarRecord[]>;
    listCalendars(workspaceId: string, connectionId: string): Promise<CalendarRecord[]>;
    deleteCalendars(workspaceId: string, connectionId: string): Promise<void>;
    getCalendar(workspaceId: string, calendarId: string): Promise<(CalendarRecord & { connectionUserId: string }) | null>;
    updateCalendarSelection(workspaceId: string, calendarId: string, patch: { selectedForAvailability?: boolean; selectedForBooking?: boolean }): Promise<CalendarRecord | null>;

    createState(input: OAuthStateInput): Promise<void>;
    /** Single use: the first caller wins, every other (including a replay) gets `used`. */
    claimState(stateHash: string): Promise<ClaimResult>;
    countOpenStates(workspaceId: string, userId: string): Promise<number>;
    purgeStates(): Promise<void>;
}

export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

/** The context an encrypted column of a connection is bound to. */
export function tokenContext(conn: { workspaceId: string; userId: string; provider: string; accountEmail: string }, column: "refresh" | "access" | "metadata"): string {
    return `calendar_connections/${conn.workspaceId}/${conn.userId}/${conn.provider}/${conn.accountEmail}/${column}`;
}

export const stateContext = (stateHash: string) => `calendar_oauth_states/${stateHash}/verifier`;

function requireEncryption() {
    if (!canEncryptSecrets()) throw new Error("Token encryption is not available: set APP_ENCRYPTION_KEYS");
}

const asDate = (v: any): Date | null => (v == null ? null : v instanceof Date ? v : new Date(v));
const splitScopes = (v: string | null | undefined) => (v ? v.split(/\s+/).filter(Boolean) : []);

function toConnection(r: any): ConnectionRecord {
    return {
        id: r.id,
        workspaceId: r.workspace_id,
        userId: r.user_id,
        provider: r.provider,
        accountEmail: r.account_email,
        scopes: splitScopes(r.scopes),
        status: r.status,
        lastError: r.last_error ?? null,
        lastErrorAt: asDate(r.last_error_at),
        connectedAt: asDate(r.connected_at) as Date,
        revokedAt: asDate(r.revoked_at),
        accessTokenExpiresAt: asDate(r.access_token_expires_at),
        hasRefreshToken: Boolean(r.refresh_token_enc),
    };
}

function toCalendar(r: any): CalendarRecord {
    return {
        id: r.id,
        workspaceId: r.workspace_id,
        connectionId: r.connection_id,
        externalId: r.external_id,
        summary: r.summary,
        timeZone: r.time_zone ?? null,
        accessRole: r.access_role,
        isPrimary: Boolean(r.is_primary),
        selectedForAvailability: Boolean(r.selected_for_availability),
        selectedForBooking: Boolean(r.selected_for_booking),
    };
}

const CONNECTION_COLS = `id, workspace_id, user_id, provider, account_email, scopes, status, last_error, last_error_at, connected_at, revoked_at, access_token_expires_at, refresh_token_enc`;
const CALENDAR_COLS = `id, workspace_id, connection_id, external_id, summary, time_zone, access_role, is_primary, selected_for_availability, selected_for_booking`;

export class SqlCalendarStore implements CalendarStore {
    async upsertConnection(input: UpsertConnectionInput): Promise<ConnectionRecord> {
        requireEncryption();
        const key = { workspaceId: input.workspaceId, userId: input.userId, provider: input.provider, accountEmail: input.accountEmail };
        const refreshEnc = encryptSecret(input.refreshToken, { context: tokenContext(key, "refresh") });
        const accessEnc = encryptSecret(input.accessToken, { context: tokenContext(key, "access") });
        // The row identity is the natural key, so two callbacks racing for the same account converge on one row.
        await execute(
            `INSERT INTO calendar_connections
               (id, workspace_id, user_id, provider, account_email, scopes, refresh_token_enc, access_token_enc, access_token_expires_at, status, connected_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NOW(3))
             ON DUPLICATE KEY UPDATE
               scopes = VALUES(scopes), refresh_token_enc = VALUES(refresh_token_enc), access_token_enc = VALUES(access_token_enc),
               access_token_expires_at = VALUES(access_token_expires_at), status = 'active', last_error = NULL, last_error_at = NULL,
               revoked_at = NULL, connected_at = NOW(3)`,
            [randomUUID(), input.workspaceId, input.userId, input.provider, input.accountEmail, input.scopes.join(" "), refreshEnc, accessEnc, input.accessTokenExpiresAt],
        );
        const row = await queryOne<any>(
            `SELECT ${CONNECTION_COLS} FROM calendar_connections WHERE workspace_id = ? AND user_id = ? AND provider = ? AND account_email = ?`,
            [input.workspaceId, input.userId, input.provider, input.accountEmail],
        );
        return toConnection(row);
    }

    async getConnection(workspaceId: string, id: string): Promise<ConnectionRecord | null> {
        const row = await queryOne<any>(`SELECT ${CONNECTION_COLS} FROM calendar_connections WHERE workspace_id = ? AND id = ?`, [workspaceId, id]);
        return row ? toConnection(row) : null;
    }

    async listConnections(workspaceId: string, filter: { userId?: string } = {}): Promise<ConnectionRecord[]> {
        const rows = await query<any>(
            `SELECT ${CONNECTION_COLS} FROM calendar_connections WHERE workspace_id = ? ${filter.userId ? "AND user_id = ?" : ""} ORDER BY connected_at DESC, id`,
            filter.userId ? [workspaceId, filter.userId] : [workspaceId],
        );
        return rows.map(toConnection);
    }

    async readTokens(workspaceId: string, id: string): Promise<TokenSet | null> {
        const row = await queryOne<any>(
            `SELECT workspace_id, user_id, provider, account_email, status, refresh_token_enc, access_token_enc, access_token_expires_at
               FROM calendar_connections WHERE workspace_id = ? AND id = ?`,
            [workspaceId, id],
        );
        if (!row) return null;
        const key = { workspaceId: row.workspace_id, userId: row.user_id, provider: row.provider, accountEmail: row.account_email };
        return {
            status: row.status,
            refreshToken: row.refresh_token_enc ? decryptSecret(row.refresh_token_enc, { context: tokenContext(key, "refresh") }) : null,
            accessToken: row.access_token_enc ? decryptSecret(row.access_token_enc, { context: tokenContext(key, "access") }) : null,
            accessTokenExpiresAt: asDate(row.access_token_expires_at),
        };
    }

    async saveAccessToken(workspaceId: string, id: string, input: { accessToken: string; expiresAt: Date; refreshToken?: string }): Promise<void> {
        requireEncryption();
        const row = await queryOne<any>(`SELECT user_id, provider, account_email, status FROM calendar_connections WHERE workspace_id = ? AND id = ?`, [workspaceId, id]);
        if (!row || row.status === "revoked") return; // never write a token back onto a revoked or deleted connection
        const key = { workspaceId, userId: row.user_id, provider: row.provider, accountEmail: row.account_email };
        const sets = ["access_token_enc = ?", "access_token_expires_at = ?", "status = 'active'", "last_error = NULL", "last_error_at = NULL"];
        const params: any[] = [encryptSecret(input.accessToken, { context: tokenContext(key, "access") }), input.expiresAt];
        if (input.refreshToken) {
            sets.push("refresh_token_enc = ?");
            params.push(encryptSecret(input.refreshToken, { context: tokenContext(key, "refresh") }));
        }
        await execute(`UPDATE calendar_connections SET ${sets.join(", ")} WHERE workspace_id = ? AND id = ? AND status <> 'revoked'`, [...params, workspaceId, id]);
    }

    async markRevoked(workspaceId: string, id: string, reason: RevokeReason): Promise<boolean> {
        const res = await execute(
            `UPDATE calendar_connections
                SET status = 'revoked', refresh_token_enc = NULL, access_token_enc = NULL, access_token_expires_at = NULL, metadata_enc = NULL,
                    last_error = ?, last_error_at = NOW(3), revoked_at = NOW(3)
              WHERE workspace_id = ? AND id = ?`,
            [reason, workspaceId, id],
        );
        return res.affectedRows > 0;
    }

    async markError(workspaceId: string, id: string, message: string): Promise<void> {
        await execute(
            `UPDATE calendar_connections SET status = 'error', last_error = ?, last_error_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status <> 'revoked'`,
            [message.slice(0, 250), workspaceId, id],
        );
    }

    async replaceCalendars(workspaceId: string, connectionId: string, calendars: ProviderCalendar[]): Promise<CalendarRecord[]> {
        for (const c of calendars) {
            const writable = c.accessRole === "owner" || c.accessRole === "writer";
            // New calendars start unselected except the primary one; existing rows keep the user's choices.
            await execute(
                `INSERT INTO calendars (id, workspace_id, connection_id, external_id, summary, time_zone, access_role, is_primary, selected_for_availability, selected_for_booking)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE summary = VALUES(summary), time_zone = VALUES(time_zone), access_role = VALUES(access_role), is_primary = VALUES(is_primary)`,
                [randomUUID(), workspaceId, connectionId, c.id, (c.summary || "").slice(0, 255), c.timeZone, String(c.accessRole).slice(0, 32), c.primary ? 1 : 0, c.primary ? 1 : 0, c.primary && writable ? 1 : 0],
            );
        }
        const keep = calendars.map((c) => c.id);
        if (keep.length > 0) {
            await execute(`DELETE FROM calendars WHERE workspace_id = ? AND connection_id = ? AND external_id NOT IN (${keep.map(() => "?").join(",")})`, [workspaceId, connectionId, ...keep]);
        }
        return this.listCalendars(workspaceId, connectionId);
    }

    async listCalendars(workspaceId: string, connectionId: string): Promise<CalendarRecord[]> {
        const rows = await query<any>(`SELECT ${CALENDAR_COLS} FROM calendars WHERE workspace_id = ? AND connection_id = ? ORDER BY is_primary DESC, summary, id`, [workspaceId, connectionId]);
        return rows.map(toCalendar);
    }

    async deleteCalendars(workspaceId: string, connectionId: string): Promise<void> {
        await execute(`DELETE FROM calendars WHERE workspace_id = ? AND connection_id = ?`, [workspaceId, connectionId]);
    }

    async getCalendar(workspaceId: string, calendarId: string) {
        const row = await queryOne<any>(
            `SELECT c.id, c.workspace_id, c.connection_id, c.external_id, c.summary, c.time_zone, c.access_role, c.is_primary, c.selected_for_availability, c.selected_for_booking, k.user_id AS connection_user_id
               FROM calendars c JOIN calendar_connections k ON k.workspace_id = c.workspace_id AND k.id = c.connection_id
              WHERE c.workspace_id = ? AND c.id = ?`,
            [workspaceId, calendarId],
        );
        return row ? { ...toCalendar(row), connectionUserId: row.connection_user_id as string } : null;
    }

    async updateCalendarSelection(workspaceId: string, calendarId: string, patch: { selectedForAvailability?: boolean; selectedForBooking?: boolean }): Promise<CalendarRecord | null> {
        const sets: string[] = [];
        const params: any[] = [];
        if (patch.selectedForAvailability !== undefined) { sets.push("selected_for_availability = ?"); params.push(patch.selectedForAvailability ? 1 : 0); }
        if (patch.selectedForBooking !== undefined) { sets.push("selected_for_booking = ?"); params.push(patch.selectedForBooking ? 1 : 0); }
        if (sets.length > 0) await execute(`UPDATE calendars SET ${sets.join(", ")} WHERE workspace_id = ? AND id = ?`, [...params, workspaceId, calendarId]);
        const row = await queryOne<any>(`SELECT ${CALENDAR_COLS} FROM calendars WHERE workspace_id = ? AND id = ?`, [workspaceId, calendarId]);
        return row ? toCalendar(row) : null;
    }

    async createState(input: OAuthStateInput): Promise<void> {
        requireEncryption();
        await execute(
            `INSERT INTO calendar_oauth_states (id, workspace_id, user_id, state_hash, code_verifier_enc, binder_hash, redirect_origin, redirect_path, scopes, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(3), INTERVAL ? SECOND))`,
            [randomUUID(), input.workspaceId, input.userId, input.stateHash, encryptSecret(input.codeVerifier, { context: stateContext(input.stateHash) }), input.binderHash, input.redirectOrigin, input.redirectPath, input.scopes.join(" "), input.ttlSeconds],
        );
    }

    async claimState(stateHash: string): Promise<ClaimResult> {
        // One atomic statement decides who owns the state: of two concurrent callbacks exactly one sees affectedRows = 1.
        const claimed = await execute(`UPDATE calendar_oauth_states SET used_at = NOW(3) WHERE state_hash = ? AND used_at IS NULL AND expires_at > NOW(3)`, [stateHash]);
        const row = await queryOne<any>(`SELECT id, workspace_id, user_id, code_verifier_enc, binder_hash, redirect_origin, redirect_path, scopes, used_at, expires_at FROM calendar_oauth_states WHERE state_hash = ?`, [stateHash]);
        if (!row) return { ok: false, reason: "unknown" };
        if (claimed.affectedRows !== 1) return { ok: false, reason: row.used_at ? "used" : "expired" };
        return {
            ok: true,
            state: {
                id: row.id,
                workspaceId: row.workspace_id,
                userId: row.user_id,
                codeVerifier: decryptSecret(row.code_verifier_enc, { context: stateContext(stateHash) }),
                binderHash: row.binder_hash ?? null,
                redirectOrigin: row.redirect_origin ?? null,
                redirectPath: row.redirect_path,
                scopes: splitScopes(row.scopes),
            },
        };
    }

    async countOpenStates(workspaceId: string, userId: string): Promise<number> {
        const row = await queryOne<any>(`SELECT COUNT(*) AS n FROM calendar_oauth_states WHERE workspace_id = ? AND user_id = ? AND used_at IS NULL AND expires_at > NOW(3)`, [workspaceId, userId]);
        return Number(row?.n ?? 0);
    }

    async purgeStates(): Promise<void> {
        await execute(`DELETE FROM calendar_oauth_states WHERE expires_at < DATE_SUB(NOW(3), INTERVAL 1 DAY)`);
    }
}

let store: CalendarStore = new SqlCalendarStore();
export const getCalendarStore = () => store;
/** Tests only. */
export function setCalendarStoreForTests(s: CalendarStore | null): void {
    store = s ?? new SqlCalendarStore();
}
