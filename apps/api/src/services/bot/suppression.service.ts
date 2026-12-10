/**
 * contact_suppressions (migration 44): permanent "never contact" rows.
 *
 * A person is keyed by their LinkedIn provider id and by each lead id of theirs, one row per key, unique per workspace and key hash.
 * Neither the bot nor any campaign can lift a suppression automatically; the only way out is `liftSuppression`, called by the admin
 * endpoint, which keeps the row (lifted_at, who) and writes an activity event. Every query carries the workspace id.
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { consentLedgerMirrorEnabled } from "../../lib/email-compliance.js";
import { recordActivity } from "../activity.service.js";
import { clearDoNotContact } from "./state-machine.service.js";

export type SuppressionReason = "stop_request" | "abuse" | "complaint" | "manual";
export type SuppressionKey = { kind: "provider_id" | "lead_id"; value: string };

export function suppressionKeyHash(workspaceId: string, kind: SuppressionKey["kind"], value: string): string {
    return createHash("sha256").update(`${workspaceId}:${kind}:${String(value).trim()}`).digest("hex");
}

export function keysFor(input: { providerId?: string | null; leadIds?: (string | null | undefined)[] }): SuppressionKey[] {
    const keys: SuppressionKey[] = [];
    if (input.providerId) keys.push({ kind: "provider_id", value: String(input.providerId) });
    for (const id of new Set((input.leadIds ?? []).filter(Boolean) as string[])) keys.push({ kind: "lead_id", value: id });
    return keys;
}

export type SuppressInput = {
    workspaceId: string;
    providerId?: string | null;
    leadIds?: string[];
    reason: SuppressionReason;
    language?: string | null;
    ruleId?: string | null;
    sourceMessageId?: string | null;
    createdByUserId?: string | null;
};

/** Writes one row per key. A row that exists stays as it is (first reason wins); a lifted one is switched back on. */
export async function suppressContact(input: SuppressInput): Promise<{ created: number; reactivated: number }> {
    let created = 0;
    let reactivated = 0;
    for (const key of keysFor(input)) {
        const hash = suppressionKeyHash(input.workspaceId, key.kind, key.value);
        const res = await execute(
            `INSERT IGNORE INTO contact_suppressions
         (id, workspace_id, key_kind, key_hash, provider_id, lead_id, reason, language, rule_id, source_message_id, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                randomUUID(), input.workspaceId, key.kind, hash,
                key.kind === "provider_id" ? key.value : null, key.kind === "lead_id" ? key.value : null,
                input.reason, input.language ?? null, input.ruleId ?? null, input.sourceMessageId ?? null, input.createdByUserId ?? null,
            ],
        );
        if ((res?.affectedRows ?? 0) > 0) {
            created++;
            continue;
        }
        const back = await execute(
            `UPDATE contact_suppressions SET lifted_at = NULL, lifted_by_user_id = NULL, reason = ?, source_message_id = COALESCE(?, source_message_id)
         WHERE workspace_id = ? AND key_hash = ? AND lifted_at IS NOT NULL`,
            [input.reason, input.sourceMessageId ?? null, input.workspaceId, hash],
        );
        if ((back?.affectedRows ?? 0) > 0) reactivated++;
    }
    return { created, reactivated };
}

export type SuppressionRow = { id: string; reason: SuppressionReason; created_at: Date | string; key_kind: string };

/** The active suppression for a person (provider id or any of the lead ids), or null. */
export async function findActiveSuppression(workspaceId: string, who: { providerId?: string | null; leadIds?: (string | null | undefined)[] }): Promise<SuppressionRow | null> {
    const hashes = keysFor({ providerId: who.providerId, leadIds: who.leadIds }).map((k) => suppressionKeyHash(workspaceId, k.kind, k.value));
    if (hashes.length === 0) return null;
    const row = await queryOne(
        `SELECT id, reason, created_at, key_kind FROM contact_suppressions
       WHERE workspace_id = ? AND lifted_at IS NULL AND key_hash IN (${hashes.map(() => "?").join(",")}) LIMIT 1`,
        [workspaceId, ...hashes],
    );
    return (row as SuppressionRow | null) ?? null;
}

export async function isSuppressed(workspaceId: string, who: { providerId?: string | null; leadIds?: (string | null | undefined)[] }): Promise<boolean> {
    return (await findActiveSuppression(workspaceId, who)) !== null;
}

/** All suppressions of a workspace, newest first (admin list). */
export async function listSuppressions(workspaceId: string, opts: { limit?: number; includeLifted?: boolean } = {}) {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
    return query(
        `SELECT id, key_kind, provider_id, lead_id, reason, language, rule_id, source_message_id, created_at, lifted_at, lifted_by_user_id
       FROM contact_suppressions WHERE workspace_id = ? ${opts.includeLifted ? "" : "AND lifted_at IS NULL"}
       ORDER BY created_at DESC LIMIT ${limit}`,
        [workspaceId],
    );
}

/**
 * Explicit, human-only release. Lifts every row of the person found through `leadId` (its own row, plus the provider id's row of that
 * lead) and, when `unignoreLeads` is true, puts the person's ignored leads back where they were. Records one activity event per lead.
 * Returns null when the lead is not in the workspace.
 */
export async function liftSuppression(input: { workspaceId: string; leadId: string; userId: string; unignoreLeads?: boolean; note?: string | null }): Promise<{ lifted: number; leads_restored: number } | null> {
    const lead = (await queryOne(`SELECT id, profile_id FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.leadId, input.workspaceId])) as { id: string; profile_id: string | null } | null;
    if (!lead) return null;
    const siblings = lead.profile_id
        ? ((await query(`SELECT id FROM leads WHERE workspace_id = ? AND profile_id = ?`, [input.workspaceId, lead.profile_id])) as { id: string }[]).map((r) => r.id)
        : [lead.id];
    const hashes = keysFor({ providerId: lead.profile_id, leadIds: siblings }).map((k) => suppressionKeyHash(input.workspaceId, k.kind, k.value));
    const res = await execute(
        `UPDATE contact_suppressions SET lifted_at = NOW(3), lifted_by_user_id = ?
       WHERE workspace_id = ? AND lifted_at IS NULL AND key_hash IN (${hashes.map(() => "?").join(",")})`,
        [input.userId, input.workspaceId, ...hashes],
    );
    const lifted = res?.affectedRows ?? 0;
    // consent ledger mirror (EMAIL_CONSENT_LEDGER, default off): release the mirrored email suppressions too; never fails the release
    if (consentLedgerMirrorEnabled()) {
        await import("../consent-mirror.service.js")
            .then((m) => m.mirrorReleaseToLedger({ workspaceId: input.workspaceId, leadIds: siblings, userId: input.userId, note: input.note }))
            .catch(() => undefined);
    }
    let restored = 0;
    if (input.unignoreLeads !== false && siblings.length > 0) {
        const r = await execute(
            `UPDATE leads SET status = COALESCE(ignored_previous_status, 'pending'), process_step = ignored_previous_step,
           ignored_previous_status = NULL, ignored_previous_step = NULL, updated_at = NOW(3)
         WHERE workspace_id = ? AND status = 'ignored' AND id IN (${siblings.map(() => "?").join(",")})`,
            [input.workspaceId, ...siblings],
        );
        restored = r?.affectedRows ?? 0;
    }
    for (const id of siblings) {
        try {
            await clearDoNotContact(input.workspaceId, id, input.userId);
        } catch {
            /* the state log is best effort */
        }
        try {
            await recordActivity(null, {
                workspace_id: input.workspaceId,
                actor_type: "user",
                actor_id: input.userId,
                entity: { type: "lead", id },
                action: "updated",
                payload: { change: "suppression_lifted", note: input.note ? String(input.note).slice(0, 300) : null, leads_restored: input.unignoreLeads !== false },
                source: "bot_suppression",
                source_ref: `lift:${id}:${Date.now()}`,
            });
        } catch {
            /* the ledger event is best effort: the lift itself is already stored with who and when */
        }
    }
    return { lifted, leads_restored: restored };
}
