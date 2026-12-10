/**
 * Finding trigger instances. The app already writes the facts (lead replies, funnel events, bookings and their outcomes, deal moves in the activity log,
 * the ledger of quotes, Brain check findings); this scanner reads them from a cursor per workspace and source and turns them into PlaybookEvents. It
 * never sits in a send path and never writes to the tables it reads. Reading a window twice is harmless: the engine dedupes by fingerprint.
 *
 *   lead_replied          leads.response_date (every new reply is a new instance)
 *   lead_interested       a reply marked qualified (lead_stage_events) or a bot turn classified "interest"
 *   meeting_booked        bookings created
 *   meeting_reminder_due  confirmed bookings starting within the longest reminder window of a live rule (offered every tick until the rule's time comes)
 *   meeting_no_show       bookings whose outcome is no_show, or whose call notes say nobody came
 *   meeting_held_*        a held meeting judged by its call notes (lib/playbooks judgeHeldMeeting); a person can also say how it went (markMeetingResult)
 *   deal_*                the activity log of deals (status_changed)
 *   quote_created         quote documents made from a meeting note (the ledger); quotes a playbook made itself never start a rule (no chains)
 *   deal_stalled          once a day: open deals with no activity for as long as a live rule says
 *   brain_check_high      new high priority Brain check findings
 */
import { execute, query, queryOne } from "@plutomis/db";
import { judgeHeldMeeting, runFingerprint, type Trigger } from "../../lib/playbooks.js";
import { dbTime, ms, parseJson } from "./common.js";
import { dropIdleCursors, readCursor, writeCursor, type Source } from "./cursors.js";
import { enqueueEvent, enqueueRelease, type PlaybookEvent } from "./events.js";
import { dueRunIds, processEvent, releaseRun, stuckPendingRuns, type EngineDeps } from "./engine.js";

const OVERLAP_MS = 2 * 60_000;
const DAY = 86_400_000;
const LIMIT = 300;

type Base = Pick<PlaybookEvent, "workspaceId">;
const ev = (b: Base, e: Omit<PlaybookEvent, "workspaceId" | "leadId" | "personId" | "dealId" | "bookingId" | "campaignId"> & Partial<Pick<PlaybookEvent, "leadId" | "personId" | "dealId" | "bookingId" | "campaignId">>): PlaybookEvent => ({
    workspaceId: b.workspaceId, leadId: null, personId: null, dealId: null, bookingId: null, campaignId: null, ...e,
});

async function scanLeads(ws: string, from: number, to: number): Promise<PlaybookEvent[]> {
    const rows = (await query(`SELECT id, person_id, campaign_id, response_date FROM leads WHERE workspace_id = ? AND response_date >= ? AND response_date <= ? ORDER BY response_date LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
    return rows.map((r) => ev({ workspaceId: ws }, { trigger: "lead_replied", ref: `reply:${r.id}:${ms(r.response_date)}`, occurredAt: ms(r.response_date), entityType: "lead", entityId: String(r.id), leadId: String(r.id), personId: r.person_id ?? null, campaignId: r.campaign_id ?? null }));
}

async function scanInterested(ws: string, from: number, to: number): Promise<PlaybookEvent[]> {
    const q = (await query(`SELECT lead_id, person_id, campaign_id, occurred_at, idempotency_key FROM lead_stage_events WHERE workspace_id = ? AND stage = 'qualified' AND recorded_at >= ? AND recorded_at <= ? ORDER BY recorded_at LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
    const t = (await query(`SELECT id, lead_id, campaign_id, created_at FROM bot_turns WHERE workspace_id = ? AND intent = 'interest' AND created_at >= ? AND created_at <= ? ORDER BY created_at LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
    return [
        ...q.map((r) => ev({ workspaceId: ws }, { trigger: "lead_interested", ref: String(r.idempotency_key).slice(0, 180), occurredAt: ms(r.occurred_at), entityType: "lead", entityId: String(r.lead_id), leadId: String(r.lead_id), personId: r.person_id ?? null, campaignId: r.campaign_id ?? null })),
        ...t.map((r) => ev({ workspaceId: ws }, { trigger: "lead_interested", ref: `turn:${r.id}`, occurredAt: ms(r.created_at), entityType: "lead", entityId: String(r.lead_id), leadId: String(r.lead_id), campaignId: r.campaign_id ?? null })),
    ];
}

const bookingEvent = (ws: string, trigger: Trigger, b: any, ref: string, at: number, facts?: PlaybookEvent["facts"]): PlaybookEvent =>
    ev({ workspaceId: ws }, { trigger, ref, occurredAt: at, entityType: "booking", entityId: String(b.id), bookingId: String(b.id), leadId: b.lead_id ?? null, personId: b.person_id ?? null, facts });

async function scanBookings(ws: string, from: number, to: number, want: Set<Trigger>): Promise<PlaybookEvent[]> {
    const out: PlaybookEvent[] = [];
    if (want.has("meeting_booked")) {
        const rows = (await query(`SELECT id, lead_id, person_id, created_at FROM bookings WHERE workspace_id = ? AND created_at >= ? AND created_at <= ? AND status IN ('confirmed','completed','no_show','needs_attention') ORDER BY created_at LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
        for (const b of rows) out.push(bookingEvent(ws, "meeting_booked", b, `booked:${b.id}`, ms(b.created_at)));
    }
    if (want.has("meeting_no_show")) {
        const rows = (await query(`SELECT id, lead_id, person_id, outcome_at FROM bookings WHERE workspace_id = ? AND outcome = 'no_show' AND outcome_at >= ? AND outcome_at <= ? ORDER BY outcome_at LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
        for (const b of rows) out.push(bookingEvent(ws, "meeting_no_show", b, `noshow:${b.id}`, ms(b.outcome_at)));
        // an extra signal: the call notes say nobody came, and nobody has recorded an outcome yet
        const notes = (await query(
            `SELECT b.id, b.lead_id, b.person_id, s.generated_at FROM bookings b JOIN meeting_recordings r ON r.workspace_id = b.workspace_id AND r.booking_id = b.id
               JOIN meeting_summaries s ON s.workspace_id = r.workspace_id AND s.recording_id = r.id
              WHERE b.workspace_id = ? AND b.outcome = 'none' AND b.ends_at < UTC_TIMESTAMP(3) AND s.suggested_outcome = 'no_show' AND s.generated_at >= ? AND s.generated_at <= ? LIMIT ${LIMIT}`,
            [ws, dbTime(from), dbTime(to)],
        )) as any[];
        for (const b of notes) out.push(bookingEvent(ws, "meeting_no_show", b, `noshow:${b.id}`, ms(b.generated_at), { verdictBy: "notes" }));
    }
    return out;
}

/** Another verdict on the same meeting is never added: one meeting went well or it did not. */
export async function hasHeldVerdict(ws: string, bookingId: string): Promise<boolean> {
    return !!(await queryOne(`SELECT id FROM playbook_runs WHERE workspace_id = ? AND entity_id = ? AND trigger_event IN ('meeting_held_positive','meeting_held_negative') LIMIT 1`, [ws, bookingId]));
}

async function scanHeld(ws: string, from: number, to: number, want: Set<Trigger>): Promise<PlaybookEvent[]> {
    if (!want.has("meeting_held_positive") && !want.has("meeting_held_negative")) return [];
    const rows = (await query(
        `SELECT b.id, b.lead_id, b.person_id, b.outcome_at, s.brief_json, s.suggested_outcome, s.generated_at FROM bookings b
           JOIN meeting_recordings r ON r.workspace_id = b.workspace_id AND r.booking_id = b.id AND r.state = 'ready'
           JOIN meeting_summaries s ON s.workspace_id = r.workspace_id AND s.recording_id = r.id
          WHERE b.workspace_id = ? AND b.outcome = 'held' AND ((b.outcome_at >= ? AND b.outcome_at <= ?) OR (s.generated_at >= ? AND s.generated_at <= ?)) LIMIT ${LIMIT}`,
        [ws, dbTime(from), dbTime(to), dbTime(from), dbTime(to)],
    )) as any[];
    const out: PlaybookEvent[] = [];
    for (const b of rows) {
        const brief = parseJson<any>(b.brief_json, {});
        const verdict = judgeHeldMeeting({
            hasNote: true, nextSteps: (brief.next_steps ?? []).length, theirCommitments: (brief.commitments?.theirs ?? []).length, ourCommitments: (brief.commitments?.ours ?? []).length,
            risks: (brief.risks ?? []).length, objections: (brief.objections ?? []).length, suggestedOutcome: b.suggested_outcome ?? null,
        });
        if (!verdict) continue;
        if (await hasHeldVerdict(ws, String(b.id))) continue;
        out.push(bookingEvent(ws, verdict === "positive" ? "meeting_held_positive" : "meeting_held_negative", b, `held:${b.id}`, Math.max(ms(b.outcome_at) || 0, ms(b.generated_at) || 0), { verdictBy: "notes" }));
    }
    return out;
}

async function scanReminders(ws: string, now: number): Promise<PlaybookEvent[]> {
    const rules = (await query(`SELECT r.id, r.delay_minutes FROM playbook_rules r JOIN playbooks p ON p.workspace_id = r.workspace_id AND p.id = r.playbook_id WHERE r.workspace_id = ? AND r.trigger_event = 'meeting_reminder_due' AND r.enabled = 1 AND r.review_state = 'accepted' AND r.autonomy <> 'off' AND p.status = 'on'`, [ws])) as any[];
    if (rules.length === 0) return [];
    const horizon = Math.max(...rules.map((r) => Number(r.delay_minutes))) * 60_000;
    const rows = (await query(`SELECT id, lead_id, person_id, starts_at FROM bookings WHERE workspace_id = ? AND status = 'confirmed' AND starts_at > ? AND starts_at <= ? ORDER BY starts_at LIMIT ${LIMIT}`, [ws, dbTime(now), dbTime(now + horizon)])) as any[];
    const out: PlaybookEvent[] = [];
    for (const b of rows) {
        const start = ms(b.starts_at);
        const ref = `rem:${b.id}:${start}`;
        const due = rules.filter((r) => now >= start - Number(r.delay_minutes) * 60_000);
        if (due.length === 0) continue;
        const have = new Set(((await query(`SELECT fingerprint FROM playbook_runs WHERE workspace_id = ? AND entity_id = ? AND trigger_event = 'meeting_reminder_due'`, [ws, String(b.id)])) as any[]).map((x) => String(x.fingerprint)));
        if (due.every((r) => have.has(runFingerprint(String(r.id), String(b.id), "meeting_reminder_due", ref)))) continue;
        out.push(bookingEvent(ws, "meeting_reminder_due", b, ref, now, { startsAt: start }));
    }
    return out;
}

async function scanDeals(ws: string, from: number, to: number, want: Set<Trigger>): Promise<PlaybookEvent[]> {
    const rows = (await query(`SELECT id, entity_id, payload_json, occurred_at FROM activity_events WHERE workspace_id = ? AND entity_type = 'deal' AND action = 'status_changed' AND occurred_at >= ? AND occurred_at <= ? ORDER BY occurred_at LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
    const out: PlaybookEvent[] = [];
    for (const r of rows) {
        const p = parseJson<any>(r.payload_json, {});
        const base = { occurredAt: ms(r.occurred_at), entityType: "deal" as const, entityId: String(r.entity_id), dealId: String(r.entity_id), facts: { stageName: typeof p.to === "string" ? p.to : undefined } };
        if (want.has("deal_stage_changed")) out.push(ev({ workspaceId: ws }, { ...base, trigger: "deal_stage_changed", ref: `act:${r.id}` }));
        if (p.status === "won" && want.has("deal_won")) out.push(ev({ workspaceId: ws }, { ...base, trigger: "deal_won", ref: `won:${r.id}` }));
        if (p.status === "lost" && want.has("deal_lost")) out.push(ev({ workspaceId: ws }, { ...base, trigger: "deal_lost", ref: `lost:${r.id}` }));
    }
    return out;
}

async function scanQuotes(ws: string, from: number, to: number): Promise<PlaybookEvent[]> {
    const rows = (await query(`SELECT id, entity_id, created_at FROM agent_actions WHERE workspace_id = ? AND tool = 'meeting_notes.quotation' AND status = 'done' AND created_at >= ? AND created_at <= ? AND entity_type = 'doc' ORDER BY created_at LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)])) as any[];
    const out: PlaybookEvent[] = [];
    for (const r of rows) {
        const link = (await queryOne(`SELECT from_type, from_id FROM entity_links WHERE workspace_id = ? AND to_type = 'doc' AND to_id = ? AND kind = 'attachment' AND from_type IN ('deal','person') ORDER BY FIELD(from_type, 'deal', 'person') LIMIT 1`, [ws, r.entity_id])) as any;
        if (!link) continue;
        out.push(ev({ workspaceId: ws }, { trigger: "quote_created", ref: `quote:${r.id}`, occurredAt: ms(r.created_at), entityType: "deal", entityId: String(r.entity_id), dealId: link.from_type === "deal" ? String(link.from_id) : null, personId: link.from_type === "person" ? String(link.from_id) : null }));
    }
    return out;
}

async function scanBrain(ws: string, from: number, to: number): Promise<PlaybookEvent[]> {
    const rows = (await query(`SELECT id, first_seen_at FROM brain_check_findings WHERE workspace_id = ? AND severity = 'high' AND status = 'open' AND first_seen_at >= ? AND first_seen_at <= ? LIMIT ${LIMIT}`, [ws, dbTime(from), dbTime(to)]).catch(() => [])) as any[];
    return rows.map((r) => ev({ workspaceId: ws }, { trigger: "brain_check_high", ref: `finding:${r.id}`, occurredAt: ms(r.first_seen_at), entityType: "workspace", entityId: String(r.id) }));
}

async function scanStalled(ws: string, now: number): Promise<PlaybookEvent[]> {
    const cur = (await queryOne(`SELECT cursor_at FROM playbook_cursors WHERE workspace_id = ? AND source = 'stalled'`, [ws])) as any;
    if (cur && now - ms(cur.cursor_at) < 20 * 3_600_000) return [];
    const rules = (await query(`SELECT r.conditions_json FROM playbook_rules r JOIN playbooks p ON p.workspace_id = r.workspace_id AND p.id = r.playbook_id WHERE r.workspace_id = ? AND r.trigger_event = 'deal_stalled' AND r.enabled = 1 AND r.review_state = 'accepted' AND r.autonomy <> 'off' AND p.status = 'on'`, [ws])) as any[];
    const hours = rules.map((r) => Number(parseJson<any>(r.conditions_json, {}).hours_since_last_touch_min)).filter((h) => Number.isFinite(h) && h > 0);
    await writeCursor(ws, "stalled", now);
    if (hours.length === 0) return [];
    const cutoff = now - Math.min(...hours) * 3_600_000;
    const rows = (await query(
        `SELECT d.id, d.person_id, GREATEST(d.updated_at, COALESCE((SELECT MAX(e.occurred_at) FROM activity_event_entities ee JOIN activity_events e ON e.id = ee.event_id AND e.workspace_id = ee.workspace_id
              WHERE ee.workspace_id = d.workspace_id AND ee.entity_type = 'deal' AND ee.entity_id = d.id AND NOT (e.actor_type = 'agent' AND e.source = 'playbook_action')), d.updated_at),
              COALESCE((SELECT MAX(b.starts_at) FROM bookings b WHERE b.workspace_id = d.workspace_id AND b.person_id = d.person_id AND b.starts_at <= UTC_TIMESTAMP(3) AND b.status IN ('confirmed','completed')), d.updated_at)) AS last_touch
           FROM deals d WHERE d.workspace_id = ? AND d.status = 'open' HAVING last_touch <= ? ORDER BY last_touch LIMIT ${LIMIT}`,
        [ws, dbTime(cutoff)],
    )) as any[];
    return rows.map((r) => {
        const last = ms(r.last_touch);
        return ev({ workspaceId: ws }, { trigger: "deal_stalled", ref: `stalled:${r.id}:${new Date(last).toISOString().slice(0, 10)}`, occurredAt: now, entityType: "deal", entityId: String(r.id), dealId: String(r.id), personId: r.person_id ?? null, facts: { daysSilent: Math.floor((now - last) / DAY) } });
    });
}

const SOURCE_OF: Partial<Record<Trigger, Source>> = {
    lead_replied: "leads", lead_interested: "stage_events", meeting_booked: "bookings", meeting_no_show: "bookings", meeting_held_positive: "held", meeting_held_negative: "held",
    deal_stage_changed: "deal_activity", deal_won: "deal_activity", deal_lost: "deal_activity", quote_created: "quotes", brain_check_high: "brain",
};

/** Reads everything new for one workspace and the triggers its live rules listen to. Cursors advance only for the sources a live rule needs. */
export async function scanWorkspace(ws: string, live: Set<Trigger>, now: number): Promise<PlaybookEvent[]> {
    const events: PlaybookEvent[] = [];
    const sources = new Set<Source>([...live].map((t) => SOURCE_OF[t]).filter((s): s is Source => !!s));
    if (live.has("lead_interested")) sources.add("bot_turns");
    for (const source of sources) {
        if (source === "bot_turns") continue; // read together with stage_events
        const cursor = await readCursor(ws, source, now);
        // a window is read again a little (the engine dedupes); a source that was just switched on starts exactly at the switch-on
        const from = cursor.fresh ? cursor.at : cursor.at - OVERLAP_MS;
        const to = now;
        if (source === "leads") events.push(...(await scanLeads(ws, from, to)));
        else if (source === "stage_events") events.push(...(await scanInterested(ws, from, to)));
        else if (source === "bookings") events.push(...(await scanBookings(ws, from, to, live)));
        else if (source === "held") events.push(...(await scanHeld(ws, from, to, live)));
        else if (source === "deal_activity") events.push(...(await scanDeals(ws, from, to, live)));
        else if (source === "quotes") events.push(...(await scanQuotes(ws, from, to)));
        else if (source === "brain") events.push(...(await scanBrain(ws, from, to)));
        await writeCursor(ws, source, now);
    }
    if (live.has("meeting_reminder_due")) events.push(...(await scanReminders(ws, now)));
    if (live.has("deal_stalled")) events.push(...(await scanStalled(ws, now)));
    return events;
}

export type ScanSummary = { workspaces: number; events: number; processed_inline: number; released: number; expired: number };

/** The sweeper behind cron:playbooks (every minute): scan, hand the events to the queue (or process them here when there is none), release due runs. */
export async function runScan(deps0: EngineDeps = {}, now = Date.now()): Promise<ScanSummary> {
    const deps: EngineDeps = { ...deps0, now: deps0.now ?? (() => now) };
    const sum: ScanSummary = { workspaces: 0, events: 0, processed_inline: 0, released: 0, expired: 0 };
    const rows = (await query(
        `SELECT DISTINCT r.workspace_id, r.trigger_event FROM playbook_rules r JOIN playbooks p ON p.workspace_id = r.workspace_id AND p.id = r.playbook_id
          WHERE r.enabled = 1 AND r.review_state = 'accepted' AND r.autonomy <> 'off' AND p.status = 'on'
            AND NOT EXISTS (SELECT 1 FROM playbook_settings s WHERE s.workspace_id = r.workspace_id AND s.kill_switch = 1) LIMIT 2000`,
    )) as any[];
    const byWs = new Map<string, Set<Trigger>>();
    for (const r of rows) byWs.set(String(r.workspace_id), (byWs.get(String(r.workspace_id)) ?? new Set()).add(r.trigger_event as Trigger));
    for (const [ws, live] of byWs) {
        try {
            const events = await scanWorkspace(ws, live, now);
            sum.workspaces++;
            sum.events += events.length;
            for (const e of events) {
                if (!(await enqueueEvent(e))) {
                    await processEvent(e, deps);
                    sum.processed_inline++;
                }
            }
        } catch (err: any) {
            deps.log?.warn?.({ err: String(err?.message ?? err), workspace: ws }, "[PLAYBOOKS] scan failed for a workspace");
        }
    }
    for (const r of await dueRunIds(50, now)) {
        if (await enqueueRelease(r.workspace_id, r.id)) sum.released++;
        else if (await releaseRun(r.workspace_id, r.id, deps)) sum.released++;
    }
    for (const r of await stuckPendingRuns(20, now)) if (r.event) await processEvent(r.event, deps).catch(() => undefined);
    const exp: any = await execute(`UPDATE playbook_actions SET status = 'expired' WHERE status IN ('proposed','failed') AND expires_at IS NOT NULL AND expires_at < ?`, [dbTime(now)]);
    sum.expired = Number(exp?.affectedRows ?? 0);
    await dropIdleCursors();
    return sum;
}

/** A person says how a held meeting went when the call notes cannot tell. One verdict per meeting; the rules for it start from here. */
export async function emitMeetingResult(ws: string, b: { id: string; lead_id: string | null; person_id: string | null }, result: "went_well" | "not_now", now = Date.now()): Promise<PlaybookEvent> {
    return bookingEvent(ws, result === "went_well" ? "meeting_held_positive" : "meeting_held_negative", b, `held:${b.id}`, now, { verdictBy: "person" });
}
