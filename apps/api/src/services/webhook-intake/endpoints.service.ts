/**
 * Inbound webhook endpoints (migration 226, webhook_intake_endpoints): one row per workspace subscription to a provider.
 * The signing secret and Meta's verify token are envelope-encrypted (lib/secret-box.ts), each with its own context naming the row and the
 * column, so a ciphertext copied onto another row or column does not decrypt. A plaintext secret is never returned after creation.
 * Every statement that takes a workspace is scoped by it; the intake route looks an endpoint up by its random route key alone (that key IS
 * the address) and then uses the row's own workspace.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { decryptSecret, encryptSecret } from "../../lib/secret-box.js";
import { getProvider, type ProviderDef, type VerifyMaterial } from "./verifiers.js";

export type EndpointRow = {
    id: string;
    workspace_id: string;
    provider: string;
    route_key: string;
    label: string;
    secret_enc: string;
    prev_secret_enc: string | null;
    prev_secret_until: Date | string | null;
    verify_token_enc: string | null;
    config_json: string | null;
    enabled: number | boolean;
};

export const ROUTE_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_SECRET = 512;

const ctx = (id: string, column: "secret" | "prev_secret" | "verify_token") => `webhook_intake_endpoints/${id}/${column}`;

export type CreateEndpointInput = {
    workspaceId: string;
    provider: string;
    secret: string;
    verifyToken?: string | null;
    label?: string;
    config?: Record<string, unknown>;
    createdBy?: string | null;
};

function checkSecret(name: string, v: unknown): string {
    if (typeof v !== "string" || v.length < 8 || v.length > MAX_SECRET) throw new Error(`${name} must be a string of 8 to ${MAX_SECRET} characters`);
    return v;
}

/** Creates the endpoint. Returns the route key (the public address) once; the secret is only ever stored encrypted. */
export async function createIntakeEndpoint(input: CreateEndpointInput): Promise<{ id: string; route_key: string; provider: string }> {
    if (!input.workspaceId) throw new Error("workspace_id is required");
    const def = getProvider(input.provider);
    if (!def) throw new Error(`Unknown webhook provider: ${input.provider}`);
    const secret = checkSecret("secret", input.secret);
    const verifyToken = input.verifyToken == null ? null : checkSecret("verifyToken", input.verifyToken);
    const id = randomUUID();
    const routeKey = randomBytes(24).toString("base64url");
    await execute(
        `INSERT INTO webhook_intake_endpoints (id, workspace_id, provider, route_key, label, secret_enc, verify_token_enc, config_json, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id, input.workspaceId, def.name, routeKey, (input.label ?? "").slice(0, 120), encryptSecret(secret, { context: ctx(id, "secret") }),
            verifyToken ? encryptSecret(verifyToken, { context: ctx(id, "verify_token") }) : null,
            input.config ? JSON.stringify(input.config) : null, input.createdBy ?? null,
        ],
    );
    return { id, route_key: routeKey, provider: def.name };
}

/** The endpoint behind a public route key, enabled or not (the caller decides). */
export async function findEndpointByRouteKey(routeKey: string): Promise<EndpointRow | null> {
    if (!ROUTE_KEY_RE.test(routeKey)) return null;
    return queryOne<any>(`SELECT * FROM webhook_intake_endpoints WHERE route_key = ? LIMIT 1`, [routeKey]);
}

export async function getEndpoint(workspaceId: string, id: string): Promise<EndpointRow | null> {
    return queryOne<any>(`SELECT * FROM webhook_intake_endpoints WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
}

export async function listEndpoints(workspaceId: string): Promise<Array<Pick<EndpointRow, "id" | "provider" | "route_key" | "label" | "enabled">>> {
    return query(`SELECT id, provider, route_key, label, enabled FROM webhook_intake_endpoints WHERE workspace_id = ? ORDER BY created_at, id`, [workspaceId]);
}

export async function setEndpointEnabled(workspaceId: string, id: string, enabled: boolean): Promise<boolean> {
    const r = await execute(`UPDATE webhook_intake_endpoints SET enabled = ? WHERE id = ? AND workspace_id = ?`, [enabled ? 1 : 0, id, workspaceId]);
    return (r.affectedRows ?? 0) > 0;
}

/** Replaces the secret. The old one keeps working for `graceSeconds` (default 24 h, 0 = cut over at once) so a provider can switch over. */
export async function rotateEndpointSecret(workspaceId: string, id: string, newSecret: string, graceSeconds = 86_400): Promise<boolean> {
    const row = await getEndpoint(workspaceId, id);
    if (!row) return false;
    const secret = checkSecret("secret", newSecret);
    const grace = Math.min(Math.max(Math.trunc(graceSeconds), 0), 7 * 86_400);
    const keepPrev = grace > 0;
    // re-encrypted under the previous slot's own context: ciphertexts are bound to their column
    const prev = keepPrev ? encryptSecret(decryptSecret(row.secret_enc, { context: ctx(id, "secret") }), { context: ctx(id, "prev_secret") }) : null;
    const r = await execute(
        `UPDATE webhook_intake_endpoints SET secret_enc = ?, prev_secret_enc = ?, prev_secret_until = ${keepPrev ? "DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND)" : "NULL"}
       WHERE id = ? AND workspace_id = ?`,
        keepPrev ? [encryptSecret(secret, { context: ctx(id, "secret") }), prev, grace, id, workspaceId] : [encryptSecret(secret, { context: ctx(id, "secret") }), prev, id, workspaceId],
    );
    return (r.affectedRows ?? 0) > 0;
}

function parseConfig(json: string | null): Record<string, unknown> {
    if (!json) return {};
    try {
        const v = JSON.parse(json);
        return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
        return {};
    }
}

/** Decrypts what the provider's verifier needs. Throws a SecretBoxError when a key is missing or a value was tampered with. */
export function verifyMaterialOf(row: EndpointRow, nowMs = Date.now()): VerifyMaterial {
    const secrets = [decryptSecret(row.secret_enc, { context: ctx(row.id, "secret") })];
    if (row.prev_secret_enc && row.prev_secret_until && new Date(row.prev_secret_until as any).getTime() > nowMs) {
        secrets.push(decryptSecret(row.prev_secret_enc, { context: ctx(row.id, "prev_secret") }));
    }
    return {
        secrets,
        verifyToken: row.verify_token_enc ? decryptSecret(row.verify_token_enc, { context: ctx(row.id, "verify_token") }) : null,
        config: parseConfig(row.config_json),
    };
}

export function providerOf(row: EndpointRow): ProviderDef | null {
    return getProvider(row.provider);
}
