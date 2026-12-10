/**
 * Outbound webhook endpoints (migration 220): CRUD, the signing secret and the delivery history.
 * The secret is shown once (create, rotate) and stored encrypted with lib/secret-box.ts, because it has to be recoverable to sign.
 * Every statement is scoped by workspace_id; an endpoint of another workspace is the same 404 as a missing one.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { decryptSecret, encryptSecret, isSecretBoxConfigured } from "../../lib/secret-box.js";
import { MAX_EVENT_TYPES, checkWebhookUrl, newSigningSecret, normaliseEventTypes } from "../../lib/webhook-signing.js";
import { PublicApiError, badRequest, notFound } from "../public-api/errors.js";

export const MAX_ENDPOINTS_PER_WORKSPACE = 20;

const secretContext = (id: string) => `webhook_endpoints/${id}/secret`;

const iso = (v: unknown): string | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export interface EndpointRow {
    id: string;
    workspace_id: string;
    url: string;
    description: string | null;
    secret_enc: string;
    event_types: string;
    active: number | boolean;
    consecutive_failures: number;
    disabled_reason: string | null;
    disabled_at: unknown;
    last_success_at: unknown;
    last_failure_at: unknown;
    created_at: unknown;
}

export const parseEventTypes = (raw: unknown): string[] => {
    try {
        const v = JSON.parse(String(raw));
        return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
        return [];
    }
};

/** What the routes send: never the secret (encrypted or not). */
export const endpointView = (r: EndpointRow) => ({
    id: r.id, url: r.url, description: r.description ?? null, event_types: parseEventTypes(r.event_types), active: !!r.active,
    consecutive_failures: Number(r.consecutive_failures ?? 0), disabled_reason: r.disabled_reason ?? null, disabled_at: iso(r.disabled_at),
    last_success_at: iso(r.last_success_at), last_failure_at: iso(r.last_failure_at), created_at: iso(r.created_at),
});

function requireEncryption(): void {
    // An ephemeral dev key would make every stored secret unreadable after a restart, so a configured key ring is required everywhere
    // except under test (NODE_ENV=test), where the per-process key is fine.
    if (!isSecretBoxConfigured() && process.env.NODE_ENV !== "test") {
        throw new PublicApiError(503, "encryption_unavailable", "Webhook signing secrets cannot be stored until APP_ENCRYPTION_KEYS is configured on the server.");
    }
}

function checkDescription(v: unknown): string | null {
    if (v === undefined || v === null || v === "") return null;
    if (typeof v !== "string" || v.length > 255) throw badRequest("description must be at most 255 characters");
    return v.trim() || null;
}

function checkUrl(v: unknown): string {
    const r = checkWebhookUrl(v);
    if (!r.ok) throw badRequest(r.reason);
    return r.url;
}

function checkEventTypes(v: unknown): string[] {
    const t = normaliseEventTypes(v);
    if (!t) throw badRequest(`event_types must be 1 to ${MAX_EVENT_TYPES} names like "deal.created", "form.*" or "*"`);
    return t;
}

export async function getEndpointRow(workspaceId: string, id: string): Promise<EndpointRow> {
    const row = await queryOne(`SELECT * FROM webhook_endpoints WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
    if (!row) throw notFound("Webhook endpoint");
    return row as EndpointRow;
}

export async function listEndpoints(workspaceId: string) {
    const rows = (await query(`SELECT * FROM webhook_endpoints WHERE workspace_id = ? ORDER BY created_at DESC, id LIMIT 100`, [workspaceId])) as EndpointRow[];
    return rows.map(endpointView);
}

export async function createEndpoint(
    ctx: { workspaceId: string; userId: string },
    input: { url: unknown; event_types: unknown; description?: unknown },
): Promise<{ endpoint: ReturnType<typeof endpointView>; secret: string }> {
    const url = checkUrl(input.url);
    const eventTypes = checkEventTypes(input.event_types);
    const description = checkDescription(input.description);
    requireEncryption();
    const count = (await queryOne(`SELECT COUNT(*) AS n FROM webhook_endpoints WHERE workspace_id = ?`, [ctx.workspaceId])) as { n: number } | null;
    if (Number(count?.n ?? 0) >= MAX_ENDPOINTS_PER_WORKSPACE) {
        throw new PublicApiError(409, "endpoint_limit", `A workspace can have at most ${MAX_ENDPOINTS_PER_WORKSPACE} webhook endpoints.`);
    }
    const id = randomUUID();
    const secret = newSigningSecret();
    await execute(
        `INSERT INTO webhook_endpoints (id, workspace_id, url, description, secret_enc, event_types, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, url, description, encryptSecret(secret, { context: secretContext(id) }), JSON.stringify(eventTypes), ctx.userId],
    );
    return { endpoint: endpointView(await getEndpointRow(ctx.workspaceId, id)), secret };
}

export async function updateEndpoint(
    workspaceId: string,
    id: string,
    input: { url?: unknown; event_types?: unknown; description?: unknown; active?: unknown },
) {
    const current = await getEndpointRow(workspaceId, id);
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (input.url !== undefined) { sets.push("url = ?"); params.push(checkUrl(input.url)); }
    if (input.event_types !== undefined) { sets.push("event_types = ?"); params.push(JSON.stringify(checkEventTypes(input.event_types))); }
    if (input.description !== undefined) { sets.push("description = ?"); params.push(checkDescription(input.description)); }
    if (input.active !== undefined) {
        if (typeof input.active !== "boolean") throw badRequest("active must be true or false");
        if (input.active) sets.push("active = 1", "consecutive_failures = 0", "disabled_reason = NULL", "disabled_at = NULL");
        else sets.push("active = 0", "disabled_reason = 'Turned off by a person'", "disabled_at = NOW(3)");
    }
    if (sets.length === 0) throw badRequest("Nothing to change");
    await execute(`UPDATE webhook_endpoints SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, current.id, workspaceId]);
    return endpointView(await getEndpointRow(workspaceId, id));
}

export async function deleteEndpoint(workspaceId: string, id: string): Promise<void> {
    await getEndpointRow(workspaceId, id);
    await execute(`DELETE FROM webhook_deliveries WHERE endpoint_id = ? AND workspace_id = ?`, [id, workspaceId]);
    await execute(`DELETE FROM webhook_endpoints WHERE id = ? AND workspace_id = ?`, [id, workspaceId]);
}

export async function rotateSecret(workspaceId: string, id: string): Promise<{ endpoint: ReturnType<typeof endpointView>; secret: string }> {
    await getEndpointRow(workspaceId, id);
    requireEncryption();
    const secret = newSigningSecret();
    await execute(`UPDATE webhook_endpoints SET secret_enc = ? WHERE id = ? AND workspace_id = ?`, [encryptSecret(secret, { context: secretContext(id) }), id, workspaceId]);
    return { endpoint: endpointView(await getEndpointRow(workspaceId, id)), secret };
}

/** The plain signing secret of a stored endpoint. Throws when it cannot be decrypted (the delivery then fails with a clear error). */
export const endpointSecret = (row: Pick<EndpointRow, "id" | "secret_enc">): string => decryptSecret(row.secret_enc, { context: secretContext(row.id) });

export async function listDeliveries(workspaceId: string, endpointId: string, limit = 50) {
    await getEndpointRow(workspaceId, endpointId);
    const rows = (await query(
        `SELECT id, event_id, event_type, status, attempt, last_status_code, last_error, next_attempt_at, delivered_at, created_at
       FROM webhook_deliveries WHERE workspace_id = ? AND endpoint_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        [workspaceId, endpointId, Math.min(Math.max(Math.trunc(limit), 1), 200)],
    )) as any[];
    return rows.map((r) => ({
        id: r.id, event_id: r.event_id, event_type: r.event_type, status: r.status, attempt: Number(r.attempt), status_code: r.last_status_code ?? null,
        error: r.last_error ?? null, next_attempt_at: r.status === "pending" ? iso(r.next_attempt_at) : null, delivered_at: iso(r.delivered_at), created_at: iso(r.created_at),
    }));
}
