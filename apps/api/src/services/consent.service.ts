/**
 * Consent ledger and channel suppressions (migration 221).
 *
 *  - consent_records is append-only: every grant, withdrawal and unsubscribe is a new row with its legal basis, source and evidence.
 *    A write is idempotent per (workspace, source, source_ref).
 *  - channel_suppressions is the "do not contact" list, one row per workspace + channel + address. A withdrawal or unsubscribe writes it;
 *    so do hard bounces, complaints and stop replies (suppress()). The send path reads it only when EMAIL_SUPPRESSION_ENFORCED is on.
 *  - Identity is not duplicated: person_id is people.id when it is known (found through leads.person_id or person_identifiers), and the
 *    identifier is normalised the way person_identifiers.value_norm is (lib/crm-identifiers.ts).
 *  - Events go to activity_events (consent.changed, email.unsubscribed, email.bounced, email.complained) through recordActivity. An event
 *    needs an object to hang on: the lead when known, else a lead found by the address, else the mailbox (entity type email_account).
 *
 * Every function here is workspace scoped. Event writing never fails the caller: the ledger / suppression row is the record that matters.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { createHash, randomUUID } from "node:crypto";
import { normaliseEmail, normalisePhone } from "../lib/crm-identifiers.js";
import { registerEntityResolver, tableEntityResolver, type EntityRef } from "../lib/entity-resolvers.js";
import { recordActivity } from "./activity.service.js";

registerEntityResolver("email_account", tableEntityResolver("email_accounts"));

export const CONSENT_CHANNELS = ["email", "sms", "whatsapp", "linkedin", "phone", "push"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
export const CONSENT_STATUSES = ["granted", "withdrawn", "unsubscribed"] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];
export const LEGAL_BASES = ["consent", "legitimate_interest", "contract", "legal_obligation", "vital_interests", "public_task", "unknown"] as const;
export type LegalBasis = (typeof LEGAL_BASES)[number];
export const SUPPRESSION_REASONS = ["unsubscribed", "withdrawn", "hard_bounce", "complaint", "stop_request", "abuse", "manual"] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

export class ConsentError extends Error {
    constructor(public code: "invalid", message: string) {
        super(message);
    }
}
const invalid = (m: string): never => {
    throw new ConsentError("invalid", m);
};

/** The key an address is stored and looked up under. Null when it is not a usable identifier for the channel. */
export function normaliseIdentifier(channel: string, raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    if (channel === "email") return normaliseEmail(raw);
    if (channel === "sms" || channel === "whatsapp" || channel === "phone") return normalisePhone(raw);
    const v = raw.trim().toLowerCase();
    return v.length > 0 && v.length <= 255 ? v : null;
}

function checkChannel(channel: string): asserts channel is ConsentChannel {
    if (!(CONSENT_CHANNELS as readonly string[]).includes(channel)) invalid(`Unknown channel: ${channel}`);
}

const json = (v: unknown): string | null => {
    if (v === undefined || v === null) return null;
    const s = JSON.stringify(v);
    if (Buffer.byteLength(s) > 16 * 1024) invalid("evidence is too large (16 KB at most)");
    return s;
};

/** people.id for a lead or an identifier, or null. Best effort: a missing CRM row never blocks a consent write. */
export async function resolvePersonId(workspaceId: string, channel: string, identifierNorm: string, leadId?: string | null): Promise<string | null> {
    try {
        if (leadId) {
            const lead = (await queryOne(`SELECT person_id FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [leadId, workspaceId])) as { person_id: string | null } | null;
            if (lead?.person_id) return lead.person_id;
        }
        const kind = channel === "email" ? "email" : channel === "sms" || channel === "whatsapp" || channel === "phone" ? "phone" : null;
        if (!kind) return null;
        const row = (await queryOne(`SELECT person_id FROM person_identifiers WHERE workspace_id = ? AND kind = ? AND value_norm = ? LIMIT 1`, [workspaceId, kind, identifierNorm])) as { person_id: string } | null;
        return row?.person_id ?? null;
    } catch {
        return null;
    }
}

export type ComplianceEventInput = {
    workspaceId: string;
    action: "consent.changed" | "email.unsubscribed" | "email.bounced" | "email.complained";
    actor: { type: "contact" | "system" | "user"; id?: string | null };
    leadId?: string | null;
    emailAccountId?: string | null;
    /** used to find a lead when leadId is not given (channel email only) */
    emailAddress?: string | null;
    payload: Record<string, unknown>;
    source: string;
    sourceRef: string;
    log?: any;
};

/** Writes one activity event; returns false (and logs) when it cannot, never throws. */
export async function emitComplianceEvent(input: ComplianceEventInput): Promise<boolean> {
    try {
        let leadId = input.leadId ?? null;
        if (!leadId && input.emailAddress) {
            const row = (await queryOne(`SELECT id FROM leads WHERE workspace_id = ? AND email = ? ORDER BY updated_at DESC LIMIT 1`, [input.workspaceId, input.emailAddress])) as { id: string } | null;
            leadId = row?.id ?? null;
        }
        const refs: EntityRef[] = [];
        if (leadId) refs.push({ type: "lead", id: leadId });
        if (input.emailAccountId) refs.push({ type: "email_account", id: input.emailAccountId });
        if (refs.length === 0) return false;
        await recordActivity(null, {
            workspace_id: input.workspaceId,
            actor_type: input.actor.type,
            actor_id: input.actor.type === "system" ? null : input.actor.id ?? null,
            entity: refs[0]!,
            also: refs.slice(1),
            action: input.action,
            payload: input.payload,
            source: input.source,
            source_ref: input.sourceRef.slice(0, 191),
        }, input.log);
        return true;
    } catch (err: any) {
        input.log?.warn?.({ err: err?.message, action: input.action }, "[CONSENT] activity event failed");
        return false;
    }
}

export type SuppressInput = {
    workspaceId: string;
    channel: string;
    identifier: string;
    reason: SuppressionReason;
    source: string;
    sourceRef?: string | null;
    personId?: string | null;
    leadId?: string | null;
    evidence?: unknown;
};
export type SuppressResult = { id: string; created: boolean; reactivated: boolean; identifier: string };

/**
 * Puts an address on the channel's suppression list. A row that is already active stays as it is (the first reason wins); a released one
 * is switched back on with the new reason.
 */
export async function suppress(input: SuppressInput): Promise<SuppressResult> {
    if (!input.workspaceId) invalid("workspaceId is required");
    checkChannel(input.channel);
    if (!(SUPPRESSION_REASONS as readonly string[]).includes(input.reason)) invalid(`Unknown suppression reason: ${input.reason}`);
    if (!input.source || input.source.length > 48) invalid("source is required (at most 48 characters)");
    const identifier = normaliseIdentifier(input.channel, input.identifier);
    if (!identifier) return invalid(`Not a valid ${input.channel} identifier`);
    const personId = input.personId ?? (await resolvePersonId(input.workspaceId, input.channel, identifier, input.leadId));
    const id = randomUUID();
    const res = await execute(
        `INSERT IGNORE INTO channel_suppressions (id, workspace_id, channel, identifier_norm, person_id, reason, source, source_ref, evidence_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.workspaceId, input.channel, identifier, personId, input.reason, input.source, input.sourceRef ?? null, json(input.evidence)],
    );
    if ((res?.affectedRows ?? 0) > 0) return { id, created: true, reactivated: false, identifier };
    const existing = (await queryOne(`SELECT id, lifted_at FROM channel_suppressions WHERE workspace_id = ? AND channel = ? AND identifier_norm = ? LIMIT 1`, [input.workspaceId, input.channel, identifier])) as { id: string; lifted_at: Date | null } | null;
    if (!existing) return { id, created: false, reactivated: false, identifier };
    if (existing.lifted_at) {
        await execute(
            `UPDATE channel_suppressions SET lifted_at = NULL, lifted_by_user_id = NULL, reason = ?, source = ?, source_ref = ?, evidence_json = ?, person_id = COALESCE(person_id, ?), created_at = NOW(3)
         WHERE id = ? AND workspace_id = ?`,
            [input.reason, input.source, input.sourceRef ?? null, json(input.evidence), personId, existing.id, input.workspaceId],
        );
        return { id: existing.id, created: false, reactivated: true, identifier };
    }
    return { id: existing.id, created: false, reactivated: false, identifier };
}

export type SuppressionRow = { id: string; reason: SuppressionReason; source: string; created_at: Date | string; person_id: string | null };

/** The active suppression of an address on a channel, or null. */
export async function findSuppression(workspaceId: string, channel: string, identifier: string): Promise<SuppressionRow | null> {
    const norm = normaliseIdentifier(channel, identifier);
    if (!workspaceId || !norm) return null;
    const row = await queryOne(
        `SELECT id, reason, source, created_at, person_id FROM channel_suppressions WHERE workspace_id = ? AND channel = ? AND identifier_norm = ? AND lifted_at IS NULL LIMIT 1`,
        [workspaceId, channel, norm],
    );
    return (row as SuppressionRow | null) ?? null;
}

export async function isSuppressed(workspaceId: string, channel: string, identifier: string): Promise<boolean> {
    return (await findSuppression(workspaceId, channel, identifier)) !== null;
}

/** Explicit, human-only release. Keeps the row (lifted_at, who). Returns false when there was no active row. */
export async function liftChannelSuppression(input: { workspaceId: string; channel: string; identifier: string; userId: string }): Promise<boolean> {
    const norm = normaliseIdentifier(input.channel, input.identifier);
    if (!norm) return false;
    const res = await execute(
        `UPDATE channel_suppressions SET lifted_at = NOW(3), lifted_by_user_id = ? WHERE workspace_id = ? AND channel = ? AND identifier_norm = ? AND lifted_at IS NULL`,
        [input.userId, input.workspaceId, input.channel, norm],
    );
    return (res?.affectedRows ?? 0) > 0;
}

/** Reasons only the contact can undo (a new `granted` consent, for example a re-subscribe); an admin lift refuses them. */
export const CONTACT_ONLY_REASONS: readonly SuppressionReason[] = ["unsubscribed", "withdrawn", "stop_request", "abuse", "complaint"];

export type AdminLiftResult = { status: "lifted"; reason: SuppressionReason } | { status: "not_found" } | { status: "refused"; reason: SuppressionReason };

/**
 * An admin releases one address. Refuses the reasons only the contact can undo (unless `allowedReasons` widens it: the bot's own release path lifts
 * its mirrored stop rows). Every lift keeps the suppression row, appends a `granted` consent_records row whose evidence says it is an admin release
 * (not an opt-in by the contact), and writes a consent.changed activity event.
 *
 * The event needs an entity (a lead found by the address, or the mailbox in `emailAccountId`). An address with neither has no entity to hang an
 * event on, and none is invented: the consent_records row is then the audit record (who, when, why, previous reason are all in its evidence).
 */
export async function adminLift(input: {
    workspaceId: string; channel: string; identifier: string; userId: string; note: string; source: string;
    allowedReasons?: readonly SuppressionReason[]; leadId?: string | null; emailAccountId?: string | null; log?: any;
}): Promise<AdminLiftResult> {
    const norm = normaliseIdentifier(input.channel, input.identifier);
    if (!norm) return invalid(`Not a valid ${input.channel} identifier`);
    const row = (await queryOne(`SELECT id, reason FROM channel_suppressions WHERE workspace_id = ? AND channel = ? AND identifier_norm = ? AND lifted_at IS NULL LIMIT 1`, [input.workspaceId, input.channel, norm])) as { id: string; reason: SuppressionReason } | null;
    if (!row) return { status: "not_found" };
    const allowed = input.allowedReasons ?? (SUPPRESSION_REASONS.filter((r) => !CONTACT_ONLY_REASONS.includes(r)) as SuppressionReason[]);
    if (!allowed.includes(row.reason)) return { status: "refused", reason: row.reason };
    const res = await execute(`UPDATE channel_suppressions SET lifted_at = NOW(3), lifted_by_user_id = ? WHERE id = ? AND workspace_id = ? AND lifted_at IS NULL`, [input.userId, row.id, input.workspaceId]);
    if ((res?.affectedRows ?? 0) === 0) return { status: "not_found" };
    await recordConsent({
        workspaceId: input.workspaceId, channel: input.channel, identifier: norm, status: "granted", legalBasis: "unknown", source: input.source,
        sourceRef: `lift:${row.id}:${Date.now()}`, leadId: input.leadId ?? null, emailAccountId: input.emailAccountId ?? null,
        evidence: { admin_release: true, released_by: input.userId, previous_reason: row.reason, note: input.note.slice(0, 300) },
        actor: { type: "user", id: input.userId }, log: input.log,
    });
    return { status: "lifted", reason: row.reason };
}

export async function listChannelSuppressions(workspaceId: string, opts: { channel?: string; includeLifted?: boolean; limit?: number } = {}) {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
    const params: (string | number)[] = [workspaceId];
    let where = "workspace_id = ?";
    if (opts.channel) {
        where += " AND channel = ?";
        params.push(opts.channel);
    }
    if (!opts.includeLifted) where += " AND lifted_at IS NULL";
    return query(
        `SELECT id, channel, identifier_norm, person_id, reason, source, created_at, lifted_at, lifted_by_user_id FROM channel_suppressions
       WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`,
        params,
    );
}

export type ConsentInput = {
    workspaceId: string;
    channel: string;
    identifier: string;
    status: ConsentStatus;
    legalBasis?: LegalBasis;
    source: string;
    /** the producer's own id; with `source` it makes the call idempotent */
    sourceRef?: string | null;
    personId?: string | null;
    leadId?: string | null;
    emailAccountId?: string | null;
    evidence?: unknown;
    recordedAt?: Date;
    actor?: { type: "contact" | "system" | "user"; id?: string | null };
    /** reason stored on the suppression a withdrawal or unsubscribe writes (default: unsubscribed / withdrawn by status) */
    suppressionReason?: SuppressionReason;
    /** a `granted` record (the contact's own re-subscribe) releases an unsubscribed, withdrawn, stop, abuse, complaint or manual suppression only when this is true; never a hard bounce */
    liftsSuppression?: boolean;
    /** skip the consent.changed event (the caller writes its own, for example email.unsubscribed) */
    skipEvent?: boolean;
    log?: any;
};
export type ConsentResult = { id: string; created: boolean; identifier: string; suppressed: boolean };

/** Appends one ledger row. A withdrawal or unsubscribe also suppresses the address. Returns created=false for a repeated source_ref. */
export async function recordConsent(input: ConsentInput): Promise<ConsentResult> {
    if (!input.workspaceId) invalid("workspaceId is required");
    checkChannel(input.channel);
    if (!(CONSENT_STATUSES as readonly string[]).includes(input.status)) invalid(`Unknown consent status: ${input.status}`);
    const legalBasis = input.legalBasis ?? "unknown";
    if (!(LEGAL_BASES as readonly string[]).includes(legalBasis)) invalid(`Unknown legal basis: ${legalBasis}`);
    if (!input.source || input.source.length > 48) invalid("source is required (at most 48 characters)");
    if (input.sourceRef && input.sourceRef.length > 191) invalid("sourceRef is too long (191 characters at most)");
    const identifier = normaliseIdentifier(input.channel, input.identifier);
    if (!identifier) return invalid(`Not a valid ${input.channel} identifier`);

    const personId = input.personId ?? (await resolvePersonId(input.workspaceId, input.channel, identifier, input.leadId));
    const id = randomUUID();
    const recordedAt = input.recordedAt ?? new Date();
    // a caller without its own id still gets an idempotent write: the same address, status and source on the same day is one row (a NULL source_ref would never conflict)
    const sourceRef: string = input.sourceRef ?? `auto:${createHash("sha256").update([input.channel, identifier, input.status, input.source, recordedAt.toISOString().slice(0, 10)].join("|")).digest("hex").slice(0, 40)}`;
    const ins = await execute(
        `INSERT IGNORE INTO consent_records (id, workspace_id, person_id, channel, identifier_norm, status, legal_basis, source, source_ref, evidence_json, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.workspaceId, personId, input.channel, identifier, input.status, legalBasis, input.source, sourceRef, json(input.evidence), recordedAt],
    );
    const created = (ins?.affectedRows ?? 0) > 0;
    let rowId: string = id;
    if (!created) {
        const existing = (await queryOne(`SELECT id FROM consent_records WHERE workspace_id = ? AND source = ? AND source_ref = ? LIMIT 1`, [input.workspaceId, input.source, sourceRef])) as { id: string } | null;
        if (existing?.id) rowId = existing.id;
    }

    let suppressed = false;
    if (input.status !== "granted") {
        const s = await suppress({
            workspaceId: input.workspaceId, channel: input.channel, identifier, personId, leadId: input.leadId,
            reason: input.suppressionReason ?? (input.status === "unsubscribed" ? "unsubscribed" : "withdrawn"),
            source: input.source, sourceRef, evidence: input.evidence,
        });
        suppressed = true;
        void s;
    } else if (input.liftsSuppression) {
        await execute(
            `UPDATE channel_suppressions SET lifted_at = NOW(3), lifted_by_user_id = ?
         WHERE workspace_id = ? AND channel = ? AND identifier_norm = ? AND lifted_at IS NULL AND reason IN ('unsubscribed','withdrawn','stop_request','abuse','complaint','manual')`,
            [input.actor?.type === "user" ? input.actor.id ?? null : null, input.workspaceId, input.channel, identifier],
        );
    }

    if (created && !input.skipEvent) {
        await emitComplianceEvent({
            workspaceId: input.workspaceId, action: "consent.changed",
            actor: input.actor ?? { type: "system" },
            leadId: input.leadId, emailAccountId: input.emailAccountId, emailAddress: input.channel === "email" ? identifier : null,
            payload: { channel: input.channel, status: input.status, legal_basis: legalBasis, source: input.source, person_id: personId },
            source: `consent:${input.source}`.slice(0, 48), sourceRef, log: input.log,
        });
    }
    return { id: rowId, created, identifier, suppressed };
}

/** The ledger of one address on one channel, newest first. */
export async function listConsentHistory(workspaceId: string, channel: string, identifier: string, limit = 50) {
    const norm = normaliseIdentifier(channel, identifier);
    if (!norm) return [];
    return query(
        `SELECT id, person_id, channel, identifier_norm, status, legal_basis, source, source_ref, evidence_json, recorded_at FROM consent_records
       WHERE workspace_id = ? AND channel = ? AND identifier_norm = ? ORDER BY recorded_at DESC, created_at DESC LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 200)}`,
        [workspaceId, channel, norm],
    );
}
