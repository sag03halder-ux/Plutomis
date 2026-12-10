/**
 * Everything a rule is judged and filled in with, read from RECORDS: the lead, the person, the booking, the deal, the owner, the pricing items, the
 * voice. Template variables come from here and nowhere else (never from a message or a transcript), and the facts that conditions look at are
 * read here too. Workspace scoped on every query; a record that is not in the workspace is simply absent.
 */
import { query, queryOne } from "@plutomis/db";
import { matchLeadToSegment } from "../../lib/business-profile.js";
import { cleanVar, neededFacts, type Conditions, type PlaybookFacts, type TemplateVar } from "../../lib/playbooks.js";
import { getWorkspaceRole } from "../../lib/workspace-role.js";
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { buildActionContext, type ActionContext } from "../meeting-notes/actions/context.js";
import { loadOwnerVoice } from "../bot/voice.service.js";
import type { PlaybookEvent } from "./events.js";
import { ms } from "./common.js";

export type EventContext = {
    event: PlaybookEvent;
    lead: any | null;
    person: { id: string; full_name: string; hidden: boolean } | null;
    booking: any | null;
    deal: any | null;
    c: ActionContext;
    ownerUserId: string;
    ownerFirstName: string | null;
    vars: Partial<Record<TemplateVar, string>>;
    ids: { lead_id: string | null; person_id: string | null; deal_id: string | null; booking_id: string | null };
};

const one = (sql: string, p: unknown[]) => queryOne<any>(sql, p as any);

/** The person who owns this: the deal's owner, the meeting's host, the campaign's owner, else the playbook's author. Always someone who can still work in the workspace. */
async function resolveOwner(ws: string, candidates: (string | null | undefined)[], fallback: string): Promise<string> {
    for (const u of candidates) {
        if (!u) continue;
        const role = await getWorkspaceRole(null, ws, u);
        if (role && role !== "viewer") return u;
    }
    return fallback;
}

export async function loadEventContext(ws: string, event: PlaybookEvent, fallbackOwner: string): Promise<EventContext | null> {
    let booking = event.bookingId ? await one(`SELECT * FROM bookings WHERE workspace_id = ? AND id = ?`, [ws, event.bookingId]) : null;
    const deal = event.dealId ? await one(`SELECT * FROM deals WHERE workspace_id = ? AND id = ?`, [ws, event.dealId]) : null;
    if (event.bookingId && !booking) return null;
    if (event.dealId && !deal) return null;
    let leadId = event.leadId ?? booking?.lead_id ?? null;
    const lead = leadId ? await one(`SELECT * FROM leads WHERE workspace_id = ? AND id = ?`, [ws, leadId]) : null;
    if (leadId && !lead) return null;
    leadId = lead?.id ?? null;
    const personId: string | null = event.personId ?? lead?.person_id ?? booking?.person_id ?? deal?.person_id ?? null;
    const person = personId ? await one(`SELECT id, full_name, hidden FROM people WHERE workspace_id = ? AND id = ? AND merged_into IS NULL`, [ws, personId]) : null;
    if (!booking && (leadId || person)) {
        // the lead's latest meeting that is not cancelled: it carries the confirmed email address, the time zone and the host
        booking = await one(
            `SELECT * FROM bookings WHERE workspace_id = ? AND status IN ('confirmed','completed','no_show','needs_attention') AND (${leadId ? "lead_id = ?" : "1=0"} ${person ? "OR person_id = ?" : ""}) ORDER BY starts_at DESC LIMIT 1`,
            [ws, ...(leadId ? [leadId] : []), ...(person ? [person.id] : [])],
        ).catch(() => null);
    }
    const campaignId: string | null = lead?.campaign_id ?? event.campaignId ?? null;
    const campaign = campaignId ? await one(`SELECT id, user_id FROM campaigns WHERE workspace_id = ? AND id = ?`, [ws, campaignId]) : null;
    const ownerUserId = await resolveOwner(ws, [deal?.owner_user_id, booking?.host_user_id, campaign?.user_id], fallbackOwner);
    const c = await buildActionContext(ws, {
        id: event.ref.slice(0, 64), deal_id: deal?.id ?? null, title: null, created_by: ownerUserId, lead_id: leadId, person_id: person?.id ?? null, booking_id: booking?.id ?? null, started_at: new Date(event.occurredAt), duration_ms: 0,
    });
    // a message goes out as the person who owns the record: their own voice, then the workspace default
    c.voice = (await loadOwnerVoice(ws, ownerUserId).catch(() => null)) ?? c.voice;
    const owner = await one(`SELECT first_name FROM users WHERE id = ?`, [ownerUserId]);
    const stage = deal ? await one(`SELECT name FROM pipeline_stages WHERE workspace_id = ? AND id = ?`, [ws, deal.stage_id]) : null;
    const mt = booking ? await one(`SELECT name FROM meeting_types WHERE workspace_id = ? AND id = ?`, [ws, booking.meeting_type_id]) : null;

    const fullName = person?.full_name ?? lead?.name ?? booking?.attendee_name ?? "";
    const tz = booking?.attendee_timezone || "UTC";
    const startsMs = booking ? ms(booking.starts_at) : NaN;
    let date = "";
    let time = "";
    if (Number.isFinite(startsMs)) {
        try {
            date = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(new Date(startsMs));
            time = `${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date(startsMs))} (${tz})`;
        } catch {
            date = new Date(startsMs).toISOString().slice(0, 10);
            time = `${new Date(startsMs).toISOString().slice(11, 16)} UTC`;
        }
    }
    const vars: Partial<Record<TemplateVar, string>> = {
        first_name: cleanVar(String(lead?.first_name || fullName.split(/\s+/)[0] || ""), 40), full_name: cleanVar(fullName, 80), company: cleanVar(lead?.current_company ?? "", 80), deal_title: cleanVar(deal?.title ?? "", 120),
        meeting_type: cleanVar(mt?.name ?? "", 80), meeting_date: date, meeting_time: time, owner_first_name: cleanVar(owner?.first_name ?? "", 40), stage_name: cleanVar(stage?.name ?? "", 60),
        days_silent: event.facts?.daysSilent !== undefined ? String(Math.max(0, Math.round(event.facts.daysSilent))) : "",
    };
    return {
        event, lead, person: person ? { id: person.id, full_name: person.full_name, hidden: Number(person.hidden) === 1 } : null, booking, deal, c, ownerUserId, ownerFirstName: owner?.first_name ?? null, vars,
        ids: { lead_id: leadId, person_id: person?.id ?? null, deal_id: deal?.id ?? null, booking_id: booking?.id ?? null },
    };
}

/** The time of the last thing that happened with this lead or deal, in ms (null when nothing is known). */
export async function lastTouchMs(ws: string, ec: Pick<EventContext, "lead" | "deal" | "person" | "ids">): Promise<number | null> {
    const times: number[] = [];
    const push = (v: unknown) => { const t = ms(v); if (Number.isFinite(t)) times.push(t); };
    const l = ec.lead;
    if (l) for (const k of ["last_engagement_at", "response_date", "last_follow_up_date", "sent_date", "accepted_date"]) push(l[k]);
    if (ec.deal) push(ec.deal.updated_at);
    const refs: { t: string; id: string }[] = [];
    if (ec.ids.lead_id) refs.push({ t: "lead", id: ec.ids.lead_id });
    if (ec.ids.deal_id) refs.push({ t: "deal", id: ec.ids.deal_id });
    for (const r of refs) {
        const row = await one(
            `SELECT MAX(e.occurred_at) AS t FROM activity_event_entities ee JOIN activity_events e ON e.id = ee.event_id AND e.workspace_id = ee.workspace_id
              WHERE ee.workspace_id = ? AND ee.entity_type = ? AND ee.entity_id = ? AND NOT (e.actor_type = 'agent' AND e.source = 'playbook_action')`,
            [ws, r.t, r.id],
        );
        push(row?.t);
    }
    if (ec.ids.person_id) {
        const b = await one(`SELECT MAX(starts_at) AS t FROM bookings WHERE workspace_id = ? AND person_id = ? AND starts_at <= UTC_TIMESTAMP(3) AND status IN ('confirmed','completed')`, [ws, ec.ids.person_id]);
        push(b?.t);
    }
    return times.length ? Math.max(...times) : null;
}

export async function loadFacts(ws: string, ec: EventContext, conditions: Conditions, now: number): Promise<PlaybookFacts> {
    const need = new Set(neededFacts(conditions));
    const f: PlaybookFacts = { segmentId: null, campaignId: ec.lead?.campaign_id ?? ec.event.campaignId ?? null, dealStageId: ec.deal?.stage_id ?? null, dealValue: ec.deal?.value === null || ec.deal?.value === undefined ? null : Number(ec.deal.value), source: null, hasMeetingNotes: false, hoursSinceLastTouch: null, ownerUserId: ec.ownerUserId };
    if (need.has("segmentId") && ec.lead) {
        const profile = await loadProfile(realDb, ws);
        const r = matchLeadToSegment({ occupation: ec.lead.occupation, headline: ec.lead.headline, industry: ec.lead.industry, company: ec.lead.current_company, location: ec.lead.location }, profile.segments);
        f.segmentId = r.segment_id;
    }
    if (need.has("source")) f.source = ec.booking?.source ? String(ec.booking.source) : ec.lead?.campaign_id ? "campaign" : ec.lead?.lead_sheet_id ? "lead_sheet" : ec.lead ? "manual" : null;
    if (need.has("hasMeetingNotes")) {
        const conds: string[] = [];
        const params: unknown[] = [ws];
        if (ec.ids.booking_id) { conds.push("booking_id = ?"); params.push(ec.ids.booking_id); }
        if (ec.ids.lead_id) { conds.push("lead_id = ?"); params.push(ec.ids.lead_id); }
        if (ec.ids.person_id) { conds.push("person_id = ?"); params.push(ec.ids.person_id); }
        f.hasMeetingNotes = conds.length > 0 && !!(await one(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND state = 'ready' AND (${conds.join(" OR ")}) LIMIT 1`, params));
    }
    if (need.has("hoursSinceLastTouch")) {
        const t = await lastTouchMs(ws, ec);
        f.hoursSinceLastTouch = t === null ? null : Math.max(0, Math.floor((now - t) / 3_600_000));
    }
    return f;
}

export { query };
