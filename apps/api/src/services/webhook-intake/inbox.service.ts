/**
 * The inbox (migration 226, webhook_intake_inbox): store first, process later.
 *
 *  - storeVerifiedDelivery(): the one durable insert the route makes before answering 2xx. UNIQUE (endpoint_id, dedupe_key) turns a provider
 *    retry into a no-op (returns duplicate: true). Only VERIFIED deliveries are stored.
 *  - claimBatch() / startAttempt() / markDone() / markFailed() / markSkipped(): the drain's state machine. A claim is an atomic UPDATE that
 *    stamps a token, so two drains never take the same row; a claim older than the lease is taken over (a crashed worker).
 *    An ATTEMPT is counted when a row actually starts processing (startAttempt), not when it is claimed: a batch [poison, a, b, c] whose
 *    process dies on the poison row charges the attempt to the poison row alone, so a, b and c are not killed with it. startAttempt also
 *    re-checks that the claim is still ours (and renews its lease), so a batch that outlives the lease never runs a row a second drain took.
 *    A delivery that crashes the process every time still ends up dead: its attempts reach the maximum.
 *  - purgeFinished(): retention, counted from the time the row reached its final state.
 */
import { randomInt, randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import { sha256Hex, type Headers } from "./verifiers.js";

export type InboxStatus = "pending" | "processing" | "done" | "failed" | "dead" | "skipped";

export type InboxRow = {
    id: string;
    endpoint_id: string;
    workspace_id: string;
    provider: string;
    dedupe_key: string;
    received_at: Date | string;
    verified: number;
    body: Buffer | null;
    body_bytes: number;
    content_type: string | null;
    headers_json: string | null;
    status: InboxStatus;
    attempts: number;
    claim_token: string | null;
};

const ALWAYS_AUDIT = ["user-agent", "content-type", "content-length", "x-request-id"];
const MAX_HEADER_VALUE = 512;

/** The audit subset of the headers: a fixed list plus the provider's signature headers. Never authorization, cookies or anything else. */
export function auditHeaders(headers: Headers, providerHeaders: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of [...ALWAYS_AUDIT, ...providerHeaders.map((h) => h.toLowerCase())]) {
        const v = headers[name];
        const s = Array.isArray(v) ? v[0] : v;
        if (typeof s === "string") out[name] = s.slice(0, MAX_HEADER_VALUE);
    }
    return out;
}

export type StoreInput = {
    endpoint: { id: string; workspace_id: string; provider: string };
    dedupeKey: string;
    rawBody: Buffer;
    headers: Record<string, string>;
    contentType: string | null;
    sourceIp: string | null;
    receivedAt?: Date;
};

const isDuplicate = (err: any) => err?.code === "ER_DUP_ENTRY" || err?.errno === 1062;

export async function storeVerifiedDelivery(input: StoreInput): Promise<{ id: string; duplicate: boolean }> {
    const id = randomUUID();
    const now = input.receivedAt ?? new Date();
    try {
        await execute(
            `INSERT INTO webhook_intake_inbox
         (id, endpoint_id, workspace_id, provider, dedupe_key, received_at, verified, body, body_bytes, body_sha256, content_type, headers_json,
          source_ip, status, attempts, next_attempt_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
            [
                id, input.endpoint.id, input.endpoint.workspace_id, input.endpoint.provider, input.dedupeKey, now, input.rawBody, input.rawBody.length,
                sha256Hex(input.rawBody), input.contentType?.slice(0, 120) ?? null, JSON.stringify(input.headers), input.sourceIp?.slice(0, 64) ?? null, now,
            ],
        );
        return { id, duplicate: false };
    } catch (err) {
        if (isDuplicate(err)) return { id, duplicate: true };
        throw err;
    }
}

/**
 * Takes up to `limit` deliveries that are due (pending, or claimed longer ago than the lease) and returns them. Rows are only taken when
 * verified = 1. Taking a row is NOT an attempt: see startAttempt.
 */
export async function claimBatch(limit: number, leaseSeconds: number, now: Date = new Date()): Promise<InboxRow[]> {
    const token = randomUUID();
    const staleBefore = new Date(now.getTime() - leaseSeconds * 1000);
    await execute(
        `UPDATE webhook_intake_inbox
       SET status = 'processing', claim_token = ?, claimed_at = ?
       WHERE verified = 1 AND ((status = 'pending' AND next_attempt_at <= ?) OR (status = 'processing' AND claimed_at < ?))
       ORDER BY next_attempt_at, id LIMIT ?`,
        [token, now, now, staleBefore, Math.max(1, Math.trunc(limit))],
    );
    return query<InboxRow>(`SELECT * FROM webhook_intake_inbox WHERE claim_token = ? AND status = 'processing' ORDER BY next_attempt_at, id`, [token]);
}

/**
 * Called right before a claimed row is processed: counts the attempt and renews the lease, only if the claim is still this drain's.
 * False means the claim was lost (the batch outlived the lease and another drain took the row): the caller must skip the row.
 */
export async function startAttempt(row: InboxRow, now: Date = new Date()): Promise<boolean> {
    const r = await execute(
        `UPDATE webhook_intake_inbox SET attempts = attempts + 1, claimed_at = ? WHERE id = ? AND claim_token = ? AND status = 'processing'`,
        [now, row.id, row.claim_token],
    );
    if ((r.affectedRows ?? 0) === 0) return false;
    row.attempts += 1;
    return true;
}

/** Seconds to wait after the nth failed attempt: 30 s doubling to a 1 h ceiling, with +-20% jitter so a burst does not retry in lockstep. */
export function backoffSeconds(attempts: number, rand: () => number = () => randomInt(0, 1_000_000) / 1_000_000): number {
    const base = Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
    return Math.round(base * (0.8 + rand() * 0.4));
}

const MAX_ERROR = 1000;
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, MAX_ERROR);

export async function markDone(row: InboxRow, now: Date = new Date()): Promise<void> {
    await execute(
        `UPDATE webhook_intake_inbox SET status = 'done', processed_at = ?, error = NULL, claim_token = NULL WHERE id = ? AND claim_token = ?`,
        [now, row.id, row.claim_token],
    );
}

export async function markSkipped(row: InboxRow, reason: string, now: Date = new Date()): Promise<void> {
    await execute(
        `UPDATE webhook_intake_inbox SET status = 'skipped', processed_at = ?, error = ?, claim_token = NULL WHERE id = ? AND claim_token = ?`,
        [now, reason.slice(0, MAX_ERROR), row.id, row.claim_token],
    );
}

/** Back to pending with a back-off, or dead once `maxAttempts` attempts have failed. Returns the new status. */
export async function markFailed(row: InboxRow, error: unknown, maxAttempts: number, now: Date = new Date(), rand?: () => number): Promise<"pending" | "dead"> {
    const dead = row.attempts >= maxAttempts;
    const next = new Date(now.getTime() + backoffSeconds(row.attempts, rand) * 1000);
    await execute(
        `UPDATE webhook_intake_inbox SET status = ?, error = ?, next_attempt_at = ?, claim_token = NULL, processed_at = ? WHERE id = ? AND claim_token = ?`,
        [dead ? "dead" : "pending", errText(error), next, dead ? now : null, row.id, row.claim_token],
    );
    return dead ? "dead" : "pending";
}

/**
 * Retention: finished rows (done, skipped, dead) that reached their final state more than `days` ago go, in bounded batches. Counted from
 * processed_at, not received_at: a delivery that waited a long time for its turn is not purged the moment it finishes.
 * Returns how many were deleted.
 */
export async function purgeFinished(days: number, now: Date = new Date(), batch = 1000, maxBatches = 20): Promise<number> {
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
        const r = await execute(`DELETE FROM webhook_intake_inbox WHERE status IN ('done','skipped','dead') AND processed_at < ? LIMIT ?`, [cutoff, batch]);
        const n = r.affectedRows ?? 0;
        total += n;
        if (n < batch) break;
    }
    return total;
}
