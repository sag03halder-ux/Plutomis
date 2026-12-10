/**
 * Workspace API keys (migration 220): create, list, revoke, and the lookup the public API authenticates with.
 * Every statement is scoped by workspace_id except the lookup by hash, which is how a key finds its workspace.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { MAX_ACTIVE_KEYS_PER_WORKSPACE, MAX_KEY_LIFETIME_DAYS, MAX_KEY_NAME_LENGTH, generateApiKey, hashApiKey, normaliseScopes, scopeNames } from "../../lib/public-api-keys.js";
import { parseScopes } from "../../auth/mcp-oauth.js";
import { PublicApiError, badRequest, notFound } from "./errors.js";

export interface ApiKeyRecord {
    id: string;
    workspaceId: string;
    name: string;
    prefix: string;
    scopes: string[];
    createdBy: string;
    createdAt: string | null;
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
}

const iso = (v: unknown): string | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const record = (r: any): ApiKeyRecord => ({
    id: r.id, workspaceId: r.workspace_id, name: r.name, prefix: r.key_prefix, scopes: parseScopes(r.scopes), createdBy: r.created_by,
    createdAt: iso(r.created_at), lastUsedAt: iso(r.last_used_at), expiresAt: iso(r.expires_at), revokedAt: iso(r.revoked_at),
});

/** The shape the routes send: short scope names, never the hash. */
export const publicKeyView = (k: ApiKeyRecord) => ({
    id: k.id, name: k.name, prefix: k.prefix, scopes: scopeNames(k.scopes), created_at: k.createdAt, last_used_at: k.lastUsedAt, expires_at: k.expiresAt,
    revoked_at: k.revokedAt, status: k.revokedAt ? "revoked" : k.expiresAt && new Date(k.expiresAt).getTime() <= Date.now() ? "expired" : "active",
});

export async function createApiKey(
    ctx: { workspaceId: string; userId: string },
    input: { name: unknown; scopes?: unknown; expires_in_days?: unknown },
    env: NodeJS.ProcessEnv = process.env,
): Promise<{ key: ApiKeyRecord; secret: string }> {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > MAX_KEY_NAME_LENGTH) throw badRequest(`name is required (at most ${MAX_KEY_NAME_LENGTH} characters)`);
    const scopes = normaliseScopes(input.scopes);
    if (!scopes) throw badRequest('scopes must be a list of "read" and/or "write"');
    let days: number | null = null;
    if (input.expires_in_days !== undefined && input.expires_in_days !== null) {
        days = Number(input.expires_in_days);
        if (!Number.isInteger(days) || days < 1 || days > MAX_KEY_LIFETIME_DAYS) throw badRequest(`expires_in_days must be a whole number from 1 to ${MAX_KEY_LIFETIME_DAYS}`);
    }
    const active = (await queryOne(
        `SELECT COUNT(*) AS n FROM workspace_api_keys WHERE workspace_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW(3))`,
        [ctx.workspaceId],
    )) as { n: number } | null;
    if (Number(active?.n ?? 0) >= MAX_ACTIVE_KEYS_PER_WORKSPACE) {
        throw new PublicApiError(409, "key_limit", `A workspace can have at most ${MAX_ACTIVE_KEYS_PER_WORKSPACE} active API keys. Revoke one first.`);
    }
    const generated = generateApiKey(env);
    const id = randomUUID();
    await execute(
        `INSERT INTO workspace_api_keys (id, workspace_id, name, key_prefix, key_hash, scopes, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ${days === null ? "NULL" : "NOW(3) + INTERVAL ? DAY"})`,
        days === null
            ? [id, ctx.workspaceId, name, generated.displayPrefix, generated.hash, scopes.join(" "), ctx.userId]
            : [id, ctx.workspaceId, name, generated.displayPrefix, generated.hash, scopes.join(" "), ctx.userId, days],
    );
    const row = await queryOne(`SELECT * FROM workspace_api_keys WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]);
    return { key: record(row), secret: generated.key };
}

export async function listApiKeys(workspaceId: string): Promise<ApiKeyRecord[]> {
    const rows = (await query(`SELECT * FROM workspace_api_keys WHERE workspace_id = ? ORDER BY created_at DESC, id LIMIT 200`, [workspaceId])) as any[];
    return rows.map(record);
}

/** Revokes a key of this workspace. Revoking twice is fine; a key of another workspace (or none) is the same 404. */
export async function revokeApiKey(workspaceId: string, id: string, userId: string): Promise<ApiKeyRecord> {
    await execute(
        `UPDATE workspace_api_keys SET revoked_at = NOW(3), revoked_by = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL`,
        [userId, id, workspaceId],
    );
    const row = await queryOne(`SELECT * FROM workspace_api_keys WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
    if (!row) throw notFound("API key");
    return record(row);
}

/** The usable key for this secret, or null (unknown, revoked, expired). The only lookup that is not scoped by workspace: the key decides the workspace. */
export async function findUsableKey(secret: string): Promise<ApiKeyRecord | null> {
    const row = await queryOne(
        `SELECT * FROM workspace_api_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW(3)) LIMIT 1`,
        [hashApiKey(secret)],
    );
    return row ? record(row) : null;
}

/** Records the use. At most one write a minute per key, so a busy integration does not turn every call into a write. Never throws. */
export async function touchApiKey(id: string, ip: string | null, log?: { warn?: (...a: any[]) => void }): Promise<void> {
    try {
        await execute(
            `UPDATE workspace_api_keys SET last_used_at = NOW(3), last_used_ip = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < NOW(3) - INTERVAL 60 SECOND)`,
            [ip ? ip.slice(0, 64) : null, id],
        );
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[PUBLIC_API] could not record key use");
    }
}
