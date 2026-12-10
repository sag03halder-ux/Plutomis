/**
 * The write side of `lead_stage_events` (migration 51): an APPEND-ONLY log of when a lead reached a funnel stage.
 *
 * This module only ever INSERTs (INSERT IGNORE, so a repeat is a no-op). There is no update and no delete here, and a test
 * scans the funnel sources to keep it that way. Rows are removed only when a workspace is deleted (routes/workspaces).
 *
 * `recordLeadStage` is what the small hooks at the stage-change write sites call (profile viewed, request sent, accepted,
 * first message). It is best effort and AFTER the lead UPDATE: it resolves the lead's workspace, person, campaign, sheet and
 * account in the same statement, never throws and never blocks a send. A missing table (migration 51 not applied yet) or a
 * database error is logged once in a while and swallowed. Setting FUNNEL_EVENTS_HOOKS=off turns the hooks off without a deploy.
 */
import { execute } from "@plutomis/db";

/** Every stage key an event can have. The first ten are the funnel chain, the last two are side outcomes of a meeting. */
export const EVENT_STAGES = [
    "added", "profile_viewed", "request_sent", "accepted", "first_message", "replied",
    "qualified", "meeting_booked", "meeting_held", "deal_won", "meeting_no_show", "meeting_canceled",
] as const;
export type EventStage = (typeof EVENT_STAGES)[number];
export const isEventStage = (v: string): v is EventStage => (EVENT_STAGES as readonly string[]).includes(v);

export type EventQuality = "exact" | "bound" | "inferred";
export type EventActor = "system" | "bot" | "human" | "contact";
/** hook: live writer. backfill: history from lead dates. drift: a hooked stage the reconcile job had to add. derived: from the booking, deal, reply or bot tables. human: marked by a person. */
export type EventSource = "hook" | "backfill" | "drift" | "derived" | "human";

/** A milestone happens once per lead, stage and quality: the first write wins. */
export const milestoneKey = (leadId: string, stage: EventStage, quality: EventQuality = "exact") => `m:${leadId}:${stage}:${quality}`;
export const bookingKey = (bookingId: string, kind: "booked" | "held" | "no_show" | "canceled") => `booking:${bookingId}:${kind}`;
export const dealKey = (dealId: string, closedAtMs: number) => `deal:${dealId}:won:${closedAtMs}`;

/** The campaign a lead is in: leads.campaign_id, else the campaign attached to its sheet (the oldest, as the funnel's campaign breakdown does). */
export const campaignSnapshotSql = (a = "l") =>
    `COALESCE(${a}.campaign_id, (SELECT cs.id FROM campaigns cs WHERE cs.workspace_id = ${a}.workspace_id AND ${a}.lead_sheet_id <> '' AND cs.lead_sheet_id = ${a}.lead_sheet_id ORDER BY cs.created_at, cs.id LIMIT 1))`;

export const EVENT_COLUMNS =
    "workspace_id, lead_id, person_id, campaign_id, lead_sheet_id, account_id, stage, occurred_at, quality, actor_type, actor_id, step_ref, payload_json, source, idempotency_key";

export type RecordInput = {
    leadId: string;
    stage: EventStage;
    occurredAt?: Date;
    quality?: EventQuality;
    source?: EventSource;
    actorType?: EventActor;
    actorId?: string | null;
    stepRef?: string | null;
    payload?: Record<string, unknown> | null;
    idempotencyKey?: string;
};

type Log = { warn?: (...a: any[]) => void } | null | undefined;
let lastWarn = 0;
const hooksOff = () => String(process.env.FUNNEL_EVENTS_HOOKS ?? "").toLowerCase() === "off";

/**
 * Inserts one event for a lead (one statement: the snapshot of person, campaign, sheet and account is read from the lead row).
 * Returns true when a row was written, false when it already existed, the lead is unknown or anything failed. Never throws.
 */
export async function recordLeadStage(input: RecordInput, log?: Log): Promise<boolean> {
    if (hooksOff() && (input.source ?? "hook") === "hook") return false;
    try {
        const quality = input.quality ?? "exact";
        const res: any = await execute(
            `INSERT IGNORE INTO lead_stage_events (${EVENT_COLUMNS})
             SELECT l.workspace_id, l.id, l.person_id, ${campaignSnapshotSql("l")}, l.lead_sheet_id, l.assigned_account_id, ?, ?, ?, ?, ?, ?, ?, ?, ?
               FROM leads l WHERE l.id = ? AND l.workspace_id IS NOT NULL AND l.workspace_id <> ''`,
            [
                input.stage,
                input.occurredAt ?? new Date(),
                quality,
                input.actorType ?? "system",
                input.actorId ?? null,
                input.stepRef ?? null,
                input.payload ? JSON.stringify(input.payload).slice(0, 4000) : null,
                input.source ?? "hook",
                input.idempotencyKey ?? milestoneKey(input.leadId, input.stage, quality),
                input.leadId,
            ],
        );
        return Number(res?.affectedRows ?? 0) > 0;
    } catch (err: any) {
        const now = Date.now();
        if (now - lastWarn > 60_000) {
            lastWarn = now;
            log?.warn?.({ lead_id: input.leadId, stage: input.stage, err: String(err?.message ?? err) }, "[FUNNEL] stage event not recorded");
        }
        return false;
    }
}
