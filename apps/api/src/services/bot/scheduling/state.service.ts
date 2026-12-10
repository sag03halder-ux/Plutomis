/**
 * bot_scheduling_state (migration 53): per lead, where the scheduling conversation stands. The pure machine lives in lib/bot-scheduling.ts;
 * this file loads and saves it. Every statement carries the workspace id.
 *
 * The address of a lead is written to the lead and person records ONLY here, in `recordConfirmedEmail`, which is called when the lead has
 * confirmed it back (never from a typed candidate).
 */
import { execute, queryOne } from "@plutomis/db";
import { freshSchedState, isSchedPhase, type OfferedSlot, type SchedState } from "../../../lib/bot-scheduling.js";
import type { DateConstraint } from "../../../lib/bot-dates.js";
import { isoOrNull } from "../../booking/common.js";

const parse = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try {
        return JSON.parse(v) as T;
    } catch {
        return fallback;
    }
};
const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

export function rowToState(r: any | null): SchedState {
    if (!r) return freshSchedState();
    const s = freshSchedState();
    return {
        ...s,
        phase: isSchedPhase(r.phase) ? r.phase : "none",
        intent: r.intent === "reschedule" ? "reschedule" : "book",
        email_candidate: r.email_candidate ?? null,
        email_typed: r.email_typed ?? null,
        hint_declined: !!Number(r.hint_declined ?? 0),
        email: r.email ?? null,
        email_asked: !!Number(r.email_asked ?? 0),
        confirm_sent: !!Number(r.confirm_sent ?? 0),
        ask_rounds: Number(r.ask_rounds ?? 0),
        confirm_rounds: Number(r.confirm_rounds ?? 0),
        timezone: r.timezone ?? null,
        timezone_source: r.timezone_source === "profile" || r.timezone_source === "stated" || r.timezone_source === "host" ? r.timezone_source : null,
        language: r.language ?? null,
        constraint: parse<DateConstraint | null>(r.constraint_json, null),
        offered: parse<OfferedSlot[]>(r.offered_json, []),
        offered_shown: !!Number(r.offered_shown ?? 0),
        offer_round: Number(r.offer_round ?? 0),
        chosen: parse<OfferedSlot | null>(r.chosen_json, null),
        booking_id: r.booking_id ?? null,
        meeting_type_id: r.meeting_type_id ?? null,
    };
}

export async function loadSchedulingState(workspaceId: string, leadId: string): Promise<SchedState> {
    return rowToState(await queryOne(`SELECT * FROM bot_scheduling_state WHERE workspace_id = ? AND lead_id = ? LIMIT 1`, [workspaceId, leadId]));
}

const COLUMN_FOR: Record<keyof SchedState, string> = {
    phase: "phase", intent: "intent", email_candidate: "email_candidate", email_typed: "email_typed", hint_declined: "hint_declined", email: "email", email_asked: "email_asked",
    confirm_sent: "confirm_sent", ask_rounds: "ask_rounds", confirm_rounds: "confirm_rounds", timezone: "timezone", timezone_source: "timezone_source", language: "language",
    constraint: "constraint_json", offered: "offered_json", offered_shown: "offered_shown", offer_round: "offer_round", chosen: "chosen_json", booking_id: "booking_id", meeting_type_id: "meeting_type_id",
};
const JSON_KEYS = new Set<keyof SchedState>(["constraint", "offered", "chosen"]);
const BOOL_KEYS = new Set<keyof SchedState>(["hint_declined", "email_asked", "confirm_sent", "offered_shown"]);

function columnValue(key: keyof SchedState, value: unknown): any {
    if (value === undefined) return null;
    if (JSON_KEYS.has(key)) return value === null ? null : JSON.stringify(value);
    if (BOOL_KEYS.has(key)) return value ? 1 : 0;
    return value;
}

/** Merges a partial state into the stored row (creating it). Unknown keys are ignored. */
export async function patchSchedulingState(workspaceId: string, leadId: string, campaignId: string | null, patch: Partial<SchedState>): Promise<void> {
    const keys = (Object.keys(patch) as (keyof SchedState)[]).filter((k) => k in COLUMN_FOR && patch[k] !== undefined);
    await execute(`INSERT IGNORE INTO bot_scheduling_state (workspace_id, lead_id, campaign_id) VALUES (?, ?, ?)`, [workspaceId, leadId, campaignId]);
    if (keys.length === 0 && !campaignId) return;
    const sets = keys.map((k) => `${COLUMN_FOR[k]} = ?`);
    const params: any[] = keys.map((k) => columnValue(k, patch[k]));
    if (campaignId) {
        sets.push("campaign_id = COALESCE(?, campaign_id)");
        params.push(campaignId);
    }
    if (patch.email !== undefined && patch.email !== null) sets.push("email_confirmed_at = COALESCE(email_confirmed_at, NOW(3))");
    if (patch.email === null) sets.push("email_confirmed_at = NULL");
    sets.push("version = version + 1");
    await execute(`UPDATE bot_scheduling_state SET ${sets.join(", ")} WHERE workspace_id = ? AND lead_id = ?`, [...params, workspaceId, leadId]);
}

/** The lead's upcoming meeting (any source), for reschedule and cancel. */
export async function findActiveBooking(workspaceId: string, leadId: string): Promise<{ id: string; starts_at: string } | null> {
    const row = (await queryOne(
        `SELECT id, starts_at FROM bookings WHERE workspace_id = ? AND lead_id = ? AND status IN ('confirmed','needs_attention','pending') AND starts_at > NOW(3) ORDER BY starts_at ASC LIMIT 1`,
        [workspaceId, leadId],
    )) as any;
    return row ? { id: row.id, starts_at: isoOrNull(row.starts_at)! } : null;
}

/**
 * The lead confirmed this address back: now (and only now) it goes onto the lead and, when the lead is linked to a person, onto the person
 * (primary email when empty, plus an email identifier unless another person already owns that address). Returns what was written.
 */
export async function recordConfirmedEmail(workspaceId: string, leadId: string, email: string): Promise<{ lead: boolean; person: boolean }> {
    const lead = (await queryOne(`SELECT id, email, contact_emails, person_id FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [leadId, workspaceId])) as any;
    if (!lead) return { lead: false, person: false };
    let contacts: string[] = [];
    try {
        contacts = lead.contact_emails ? JSON.parse(lead.contact_emails) : [];
    } catch {
        contacts = [];
    }
    if (lead.email && lead.email !== email && !contacts.includes(lead.email)) contacts.push(lead.email);
    // given by the lead in chat and confirmed back: the best source we have, so it becomes the lead's address
    await execute(`UPDATE leads SET email = ?, email_source = 'chat_confirmed', contact_emails = ? WHERE id = ? AND workspace_id = ?`, [email, contacts.length ? JSON.stringify(contacts) : null, leadId, workspaceId]);
    let person = false;
    if (lead.person_id) {
        const p = (await queryOne(`SELECT id, primary_email FROM people WHERE id = ? AND workspace_id = ? LIMIT 1`, [lead.person_id, workspaceId])) as any;
        if (p) {
            if (!p.primary_email) await execute(`UPDATE people SET primary_email = ? WHERE id = ? AND workspace_id = ?`, [email, p.id, workspaceId]);
            const owner = (await queryOne(`SELECT person_id FROM person_identifiers WHERE workspace_id = ? AND kind = 'email' AND value_norm = ? LIMIT 1`, [workspaceId, email])) as any;
            if (!owner) {
                await execute(`INSERT IGNORE INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (UUID(), ?, ?, 'email', ?)`, [workspaceId, p.id, email]);
                person = true;
            } else person = owner.person_id === p.id;
        }
    }
    return { lead: true, person };
}

export type SchedulingView = {
    phase: string;
    intent: string;
    email: { status: string; address: string | null; candidate: string | null; confirmed_at: string | null };
    timezone: string | null;
    offered: { starts_at: string; label: string }[];
    chosen: { starts_at: string; label: string } | null;
    booking_id: string | null;
    updated_at: string | null;
};

export async function getSchedulingView(workspaceId: string, leadId: string): Promise<SchedulingView | null> {
    const r = (await queryOne(`SELECT * FROM bot_scheduling_state WHERE workspace_id = ? AND lead_id = ? LIMIT 1`, [workspaceId, leadId])) as any;
    if (!r) return null;
    const s = rowToState(r);
    return {
        phase: s.phase, intent: s.intent,
        email: { status: s.email ? "confirmed" : s.email_candidate ? "needs_confirmation" : s.email_asked ? "asked" : "not_asked", address: s.email, candidate: s.email_candidate, confirmed_at: iso(r.email_confirmed_at) },
        timezone: s.timezone, offered: s.offered_shown ? s.offered.map((o) => ({ starts_at: o.starts_at, label: o.label })) : [], chosen: s.chosen ? { starts_at: s.chosen.starts_at, label: s.chosen.label } : null,
        booking_id: s.booking_id, updated_at: iso(r.updated_at),
    };
}
