/**
 * Real-database checks for the funnel events (F2), the medians, the trend, the period comparison and the bot and booking
 * stages (F3).
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied (through
 * 51). Seeds 12,000 leads in one workspace and 2,500 in another (chains of dates that respect the funnel order, legacy rows,
 * ignored leads, hidden people, leads known only by status, boundary leads on local midnights of several time zones), plus
 * bookings, meeting types, deals, bot messages and qualified marks, then compares everything with an independent plain-JS
 * oracle written from the definitions (not from the SQL builders):
 *   - the events the backfill derives (stage, quality, time) against the lead, booking and deal rows,
 *   - every funnel number, with the bot and booking stages, for admins and members, and the Outreach drill-down for every stage and state,
 *   - median and 75th percentile between stages (exact events only), the coverage and the small-sample rules,
 *   - the trend buckets in DST and half hour zones, and the comparison with the previous period,
 *   - idempotent hooks, backfill and reconcile (replays, parallel writes), drift reporting, failing hooks, tenancy.
 * It prints the timings of the main queries (set F2_TIMINGS_FILE to also write them to a file). Never point it at a real database.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

type Row = Record<string, any>;
const BASE = ["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"] as const;
const EXT = ["qualified", "meeting_booked", "meeting_held", "deal_won"] as const;
const ALL = [...BASE, ...EXT] as const;
type Key = (typeof ALL)[number];
const STATES = ["reached", "moved_on", "waiting", "ended"] as const;
const PARENT: Record<string, string> = { profile_viewed: "added", request_sent: "profile_viewed", accepted: "request_sent", first_message: "accepted", replied: "first_message", qualified: "replied", meeting_booked: "replied", meeting_held: "meeting_booked", deal_won: "replied" };

describe.skipIf(!URL_)("Funnel events on a real database", () => {
    let execute: any, query: any, closePool: any;
    let funnel: any, outreach: any, period: any, reconcile: any, events: any, avail: any, qualify: any, health: any;

    const WS1 = "ws-fev-1", WS2 = "ws-fev-2";
    const admin = { workspaceId: WS1, userId: "u-fev-admin", role: "admin" };
    const member = { workspaceId: WS1, userId: "u-fev-member", role: "member" };
    const admin2 = { workspaceId: WS2, userId: "u-fev-admin2", role: "admin" };
    const N1 = 12_000, N2 = 2_500, HUMANS1 = 8_000;
    const WORKSPACES = [WS1, WS2];
    const FAR = "2031-01-01 00:00:00.000"; // hooks "go live" far in the future: every derived event is history (backfill)
    const timings: string[] = [];

    const leadId = (ws: number, i: number) => `00000000-0000-4${ws}00-9000-${String(i).padStart(12, "0")}`;
    const personId = (ws: number, h: number) => `00000000-0000-4${ws}00-a000-${String(h).padStart(12, "0")}`;
    const hash = (i: number, salt = 0) => {
        let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
        return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
    };
    const DAY = 86_400_000;
    const T0 = Date.UTC(2026, 8, 20); // 20 Sep 2026

    const cols = [
        "id", "workspace_id", "lead_sheet_id", "campaign_id", "person_id", "profile_id", "name", "status", "ignored_previous_status",
        "created_at", "updated_at", "profile_viewed_date", "sent_date", "accepted_date", "first_message_date", "inmail_sent_date",
        "sent_follow_up_indexes", "email_follow_up_indexes", "last_follow_up_date", "response_date", "first_response_date", "reply_count", "email_reply_count",
    ];

    /** A lead whose dates follow the funnel order (view, request, accept, message, reply), each a random distance after the one before. */
    function makeLead(wsNo: number, ws: string, i: number, humans: number): Row {
        const bucket = i % 3;
        const h = i % humans;
        const created = T0 - 3 * DAY + hash(i, 9) * 50 * DAY;
        const u = (s: number) => hash(i, 10 + s);
        const viewed = T0 + u(1) * 45 * DAY;
        const sent = viewed + (0.1 + u(2) * 2) * DAY;
        const accepted = sent + (0.2 + u(3) * 6) * DAY;
        const firstMsg = accepted + (0.05 + u(4) * 3) * DAY;
        const firstResp = firstMsg + (0.02 + u(5) * 4) * DAY;
        const lastResp = firstResp + u(6) * 3 * DAY;
        const d = (ms: number) => new Date(Math.floor(ms));
        const row: Row = {
            id: leadId(wsNo, i), workspace_id: ws,
            lead_sheet_id: bucket === 0 ? `esheet-a${wsNo}` : bucket === 1 ? `esheet-b${wsNo}` : `esheet-z${wsNo}`,
            campaign_id: bucket === 2 ? `ecamp-c${wsNo}` : null,
            person_id: i % 40 === 7 ? null : personId(wsNo, h),
            profile_id: `p-${wsNo}-${h}`, name: `Lead ${i}`, status: "pending", ignored_previous_status: null,
            created_at: d(created), updated_at: d(created), profile_viewed_date: null, sent_date: null, accepted_date: null,
            first_message_date: null, inmail_sent_date: null, sent_follow_up_indexes: null, email_follow_up_indexes: null,
            last_follow_up_date: null, response_date: null, first_response_date: null, reply_count: 0, email_reply_count: 0,
        };
        const view = () => { row.profile_viewed_date = d(viewed); };
        const send = () => { row.sent_date = d(sent); };
        const accept = () => { row.accepted_date = d(accepted); };
        const r = hash(i, 1);
        if (r < 0.12) row.status = i % 2 ? "pending" : "initialized";
        else if (r < 0.20) { row.status = "profile_viewed"; view(); }
        else if (r < 0.36) { row.status = "connection_sent"; view(); send(); }
        else if (r < 0.40) row.status = "connection_sent"; // legacy: no dates
        else if (r < 0.46) { row.status = "accepted"; view(); send(); accept(); }
        else if (r < 0.49) { row.status = "accepted"; view(); send(); accept(); row.profile_viewed_date = d(accepted + DAY); } // re-viewed: the view date is later than the acceptance
        else if (r < 0.52) row.status = "accepted"; // status only
        else if (r < 0.60) { row.status = "messaged"; view(); send(); accept(); row.first_message_date = d(firstMsg); row.sent_follow_up_indexes = "[0]"; row.last_follow_up_date = row.first_message_date; }
        else if (r < 0.64) { row.status = "messaged"; row.sent_follow_up_indexes = "[0,1]"; row.last_follow_up_date = d(firstMsg + DAY); } // no first_message_date: bound
        else if (r < 0.71) { row.status = "replied"; view(); send(); accept(); row.first_message_date = d(firstMsg); row.sent_follow_up_indexes = "[0]"; row.response_date = d(lastResp); row.first_response_date = d(firstResp); row.reply_count = 1 + (i % 3); }
        else if (r < 0.75) { row.status = "replied"; row.response_date = d(lastResp); } // legacy reply: response_date only
        else if (r < 0.78) { row.status = "completed"; view(); send(); accept(); row.sent_follow_up_indexes = "[0,1,2]"; row.last_follow_up_date = d(firstMsg + 2 * DAY); }
        else if (r < 0.81) { row.status = "failed"; view(); }
        else if (r < 0.83) { row.status = "declined"; view(); send(); }
        else if (r < 0.85) { row.status = "withdrawn"; view(); send(); }
        else if (r < 0.90) {
            row.status = "ignored";
            row.ignored_previous_status = ["pending", "connection_sent", "accepted", "messaged", "replied"][i % 5]!;
            if (i % 5 >= 1) { view(); send(); }
            if (i % 5 >= 2) accept();
            if (i % 5 === 4) { row.response_date = d(lastResp); row.reply_count = 1; }
        }
        else if (r < 0.93) { row.status = "accepted"; view(); send(); accept(); row.reply_count = 1; row.response_date = d(accepted + 0.01 * DAY); } // replied to the note
        else if (r < 0.95) { row.status = "initialized"; row.inmail_sent_date = d(sent); }
        else { row.status = "messaged"; view(); send(); accept(); row.email_follow_up_indexes = "[0]"; row.last_follow_up_date = d(firstMsg); row.email_reply_count = i % 2; }
        return row;
    }

    /** Leads sent exactly on, and one millisecond before, local midnights of several zones: they decide the bucket edges. */
    const EDGES = [
        "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z", // Amsterdam 25 Oct and 26 Oct
        "2026-10-09T18:30:00.000Z", // Kolkata 10 Oct
        "2026-10-09T18:15:00.000Z", // Kathmandu 10 Oct
        "2026-10-03T14:30:00.000Z", "2026-10-04T13:30:00.000Z", // Adelaide 4 Oct and 5 Oct
        "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", // New York 1 Nov and 2 Nov
    ];
    const edgeLead = (wsNo: number, ws: string, k: number, instant: number): Row => {
        const i = 900_000 + k;
        return {
            ...makeLead(wsNo, ws, 1, 100_000), id: leadId(wsNo, i), person_id: null, profile_id: `p-edge-${k}`, name: `Edge ${k}`, status: "connection_sent",
            profile_viewed_date: new Date(instant - 3600_000), sent_date: new Date(instant), accepted_date: null, first_message_date: null, first_response_date: null,
            response_date: null, sent_follow_up_indexes: null, email_follow_up_indexes: null, last_follow_up_date: null, inmail_sent_date: null, reply_count: 0,
            email_reply_count: 0, ignored_previous_status: null, created_at: new Date(T0 - DAY),
        };
    };

    async function seed(ws: string, wsNo: number, n: number, humans: number) {
        for (let h = 0; h < humans; h += 1000) {
            const people: any[] = [];
            for (let k = h; k < Math.min(humans, h + 1000); k++) people.push([personId(wsNo, k), ws, `Person ${k}`, k % 97 === 0 ? 1 : 0]);
            await execute(`INSERT INTO people (id, workspace_id, full_name, hidden) VALUES ${people.map(() => "(?,?,?,?)").join(",")}`, people.flat());
        }
        const all: Row[] = [];
        for (let i = 0; i < n; i++) all.push(makeLead(wsNo, ws, i, humans));
        EDGES.forEach((iso, k) => {
            all.push(edgeLead(wsNo, ws, k * 2, Date.parse(iso) - 1));
            all.push(edgeLead(wsNo, ws, k * 2 + 1, Date.parse(iso)));
        });
        for (let from = 0; from < all.length; from += 1000) {
            const chunk = all.slice(from, from + 1000);
            await execute(`INSERT INTO leads (${cols.join(",")}) VALUES ${chunk.map(() => `(${cols.map(() => "?").join(",")})`).join(",")}`, chunk.flatMap((r) => cols.map((c) => r[c])));
        }
    }

    // ---------------------------------------------------------------------------------------------- bookings, deals, bot (seed)
    const BOOKING_SOURCES = ["bot", "booking_page", "manual", "link_only"] as const;
    const bcols = ["id", "workspace_id", "meeting_type_id", "host_user_id", "lead_id", "attendee_name", "attendee_timezone", "starts_at", "ends_at", "status", "source", "idempotency_key", "location_kind", "ics_uid", "confirmed_at", "outcome", "outcome_at", "cancelled_at", "cancelled_by", "created_by_type", "created_at"];
    const bookingRows: Row[] = [];
    const dealRows: Row[] = [];
    const botLeadIdx = new Set<number>();
    const qualifiedMarks: string[] = [];

    async function seedMeetings(ws: string, wsNo: number, rows: Row[]) {
        const mt = `00000000-0000-4${wsNo}00-b000-000000000001`;
        await execute(`INSERT INTO meeting_types (id, workspace_id, name, slug, duration_min) VALUES (?, ?, 'Intro call', 'intro', 30)`, [mt, ws]);
        let b = 0;
        for (const r of rows) {
            const i = Number(r.id.slice(-12));
            if (i >= 900_000 || hash(i, 50) > 0.10) continue;
            const count = hash(i, 51) < 0.05 ? 2 : 1;
            for (let k = 0; k < count; k++) {
                const kind = hash(i * 3 + k, 52);
                const when = T0 + (10 + hash(i, 53) * 25 + k * 3) * DAY;
                const created = new Date(when - 4 * DAY);
                const row: Row = {
                    id: `00000000-0000-4${wsNo}00-c000-${String(b++).padStart(12, "0")}`, workspace_id: ws, meeting_type_id: mt, host_user_id: `host-${wsNo}-${b}`, lead_id: r.id,
                    attendee_name: r.name, attendee_timezone: "Europe/Berlin", starts_at: new Date(when), ends_at: new Date(when + 1_800_000), status: "confirmed",
                    source: BOOKING_SOURCES[Math.floor(hash(i, 54 + k) * 4)]!, idempotency_key: `idem-${wsNo}-${b}`, location_kind: "meet", ics_uid: `uid-${wsNo}-${b}`,
                    confirmed_at: new Date(when - 3 * DAY), outcome: "none", outcome_at: null, cancelled_at: null, cancelled_by: null, created_by_type: "user", created_at: created,
                };
                if (row.source === "booking_page") row.created_by_type = "contact";
                if (kind < 0.30) { /* confirmed */ }
                else if (kind < 0.55) Object.assign(row, { status: "completed", outcome: "held", outcome_at: new Date(when + 2_000_000) });
                else if (kind < 0.67) Object.assign(row, { status: "no_show", outcome: "no_show", outcome_at: new Date(when + 2_000_000) });
                else if (kind < 0.80) Object.assign(row, { status: "cancelled", cancelled_at: new Date(when - 2 * DAY), cancelled_by: k % 2 ? "attendee" : "host", active_start: null });
                else if (kind < 0.88) Object.assign(row, { status: "cancelled", confirmed_at: null, cancelled_at: new Date(when - 3.5 * DAY), cancelled_by: "host" }); // never confirmed
                else Object.assign(row, { status: "pending", confirmed_at: null });
                bookingRows.push(row);
            }
        }
        for (let from = 0; from < bookingRows.length; from += 500) {
            const chunk = bookingRows.slice(from, from + 500);
            await execute(`INSERT INTO bookings (${bcols.join(",")}) VALUES ${chunk.map(() => `(${bcols.map(() => "?").join(",")})`).join(",")}`, chunk.flatMap((r) => bcols.map((c) => r[c])));
        }
    }

    async function seedDeals(ws: string, wsNo: number, humans: number) {
        const pipe = `00000000-0000-4${wsNo}00-d000-000000000001`, stage = `00000000-0000-4${wsNo}00-d000-000000000002`;
        await execute(`INSERT INTO pipelines (id, workspace_id, name) VALUES (?, ?, 'Sales')`, [pipe, ws]);
        await execute(`INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, name) VALUES (?, ?, ?, 'Won')`, [stage, ws, pipe]);
        for (let k = 0; k < 500; k++) {
            const h = Math.floor(hash(k, 60) * humans);
            const s = hash(k, 61);
            const status = s < 0.35 ? "won" : s < 0.75 ? "open" : "lost";
            const closed = status === "open" ? null : new Date(T0 + (14 + hash(k, 62) * 30) * DAY);
            const row = { id: `00000000-0000-4${wsNo}00-e000-${String(k).padStart(12, "0")}`, workspace_id: ws, pipeline_id: pipe, stage_id: stage, title: `Deal ${k}`, person_id: k % 25 === 0 ? null : personId(wsNo, h), value: k % 7 === 0 ? null : Math.round(hash(k, 63) * 20000) / 100, currency: k % 3 === 0 ? "EUR" : "USD", status, closed_at: closed, created_by: "u-fev-admin" };
            dealRows.push(row);
            await execute(`INSERT INTO deals (id, workspace_id, pipeline_id, stage_id, title, person_id, value, currency, status, closed_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, Object.values(row));
        }
    }

    // ------------------------------------------------------------------------------------------------ the oracle
    const STATUS_REACHES: Record<string, number> = { profile_viewed: 1, connection_sent: 2, accepted: 3, sending_message: 3, messaged: 4, replied: 5 };
    const DEAD = new Set(["declined", "failed", "bounced", "withdrawn", "cancelled", "unavailable", "archived", "completed", "ignored"]);
    const hasIdx = (s: unknown) => typeof s === "string" && /[0-9]/.test(s);
    const eff = (r: Row) => (r.status === "ignored" ? r.ignored_previous_status ?? "pending" : r.status ?? "pending");
    const ms = (d: Date | null | undefined) => (d ? d.getTime() : null);

    type Ev = { lead: string; stage: string; quality: "exact" | "bound"; at: number; ref?: string };
    /** The events the lead columns justify, written from the rules in the migration notes. */
    function leadEvents(r: Row): Ev[] {
        const out: Ev[] = [];
        const push = (stage: string, quality: "exact" | "bound", d: Date | null) => d && out.push({ lead: r.id, stage, quality, at: d.getTime() });
        push("added", "exact", r.created_at);
        push("profile_viewed", r.accepted_date && r.profile_viewed_date && r.profile_viewed_date >= r.accepted_date ? "bound" : "exact", r.profile_viewed_date);
        push("request_sent", "exact", r.sent_date);
        push("accepted", "exact", r.accepted_date);
        if (r.first_message_date || r.inmail_sent_date) push("first_message", "exact", new Date(Math.min(...[ms(r.first_message_date), ms(r.inmail_sent_date)].filter((v): v is number => v !== null))));
        else if (r.last_follow_up_date && (hasIdx(r.sent_follow_up_indexes) || hasIdx(r.email_follow_up_indexes))) push("first_message", "bound", r.last_follow_up_date);
        if (r.first_response_date) push("replied", "exact", r.first_response_date);
        else if (r.response_date && (r.status === "replied" || (r.status === "ignored" && r.ignored_previous_status === "replied") || Number(r.reply_count) > 0 || Number(r.email_reply_count) > 0)) push("replied", "bound", r.response_date);
        return out;
    }
    const BOOKED_STATUS = new Set(["confirmed", "rescheduled", "completed", "no_show", "needs_attention"]);
    function bookingEvents(b: Row): Ev[] {
        const out: Ev[] = [];
        if (b.confirmed_at || BOOKED_STATUS.has(b.status)) out.push({ lead: b.lead_id, stage: "meeting_booked", quality: "exact", at: (b.confirmed_at ?? b.created_at).getTime(), ref: b.source });
        if (b.outcome === "held" && b.outcome_at) out.push({ lead: b.lead_id, stage: "meeting_held", quality: "exact", at: b.outcome_at.getTime(), ref: b.source });
        if (b.outcome === "no_show" && b.outcome_at) out.push({ lead: b.lead_id, stage: "meeting_no_show", quality: "exact", at: b.outcome_at.getTime(), ref: b.source });
        if (b.status === "cancelled" && b.cancelled_at) out.push({ lead: b.lead_id, stage: "meeting_canceled", quality: "exact", at: b.cancelled_at.getTime(), ref: b.source });
        return out;
    }

    type Ctx = { rows: Row[]; byId: Map<string, Row>; ev: Map<string, Ev[]>; bookedBy: Map<string, Set<string>>; qualified: Set<string>; wonDeals: Map<string, string[]> /* lead -> deal ids */ };
    /** The oracle for a workspace: lead rows, events by lead (leads, bookings, qualified) and the lead each won deal is attributed to. */
    function buildOracle(rows: Row[], bookings: Row[], deals: Row[], qualified: string[]): Ctx {
        const byId = new Map(rows.map((r) => [r.id, r]));
        const ev = new Map<string, Ev[]>();
        const add = (e: Ev) => ev.set(e.lead, [...(ev.get(e.lead) ?? []), e]);
        for (const r of rows) for (const e of leadEvents(r)) add(e);
        const bookedBy = new Map<string, Set<string>>();
        for (const b of bookings) {
            if (!byId.has(b.lead_id)) continue;
            for (const e of bookingEvents(b)) add(e);
            if (b.confirmed_at || BOOKED_STATUS.has(b.status)) bookedBy.set(b.lead_id, (bookedBy.get(b.lead_id) ?? new Set()).add(b.source));
        }
        const q = new Set(qualified);
        const wonDeals = new Map<string, string[]>();
        const byPerson = new Map<string, Row[]>();
        for (const r of rows) if (r.person_id) byPerson.set(r.person_id, [...(byPerson.get(r.person_id) ?? []), r]);
        for (const d of deals) {
            if (d.status !== "won" || !d.closed_at || !d.person_id) continue;
            const leads = (byPerson.get(d.person_id) ?? []).sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
            if (leads.length === 0) continue;
            const latest = (stage: string) => {
                let best: { lead: string; at: number } | null = null;
                for (const l of leads) for (const e of ev.get(l.id) ?? []) if (e.stage === stage && e.at <= d.closed_at.getTime() && (!best || e.at > best.at)) best = { lead: l.id, at: e.at };
                return best?.lead;
            };
            const lead = latest("replied") ?? latest("meeting_booked") ?? leads[0]!.id;
            wonDeals.set(lead, [...(wonDeals.get(lead) ?? []), d.id]);
            add({ lead, stage: "deal_won", quality: "exact", at: d.closed_at.getTime(), ref: d.id });
        }
        return { rows, byId, ev, bookedBy, qualified: q, wonDeals };
    }

    type Tracked = Set<Key>;
    const ALL_EXT: Tracked = new Set<Key>(EXT);
    function flags(o: Ctx, r: Row, tracked: Tracked) {
        const s = eff(r);
        const by = (k: number) => STATUS_REACHES[s] === k;
        const dBase = [
            true,
            !!r.profile_viewed_date || by(1),
            !!r.sent_date || by(2),
            !!r.accepted_date || by(3),
            !!r.first_message_date || !!r.inmail_sent_date || hasIdx(r.sent_follow_up_indexes) || hasIdx(r.email_follow_up_indexes) || by(4),
            !!r.first_response_date || !!r.response_date || Number(r.reply_count) > 0 || Number(r.email_reply_count) > 0 || by(5),
        ];
        const evs = o.ev.get(r.id) ?? [];
        const has = (stage: string) => evs.some((e) => e.stage === stage);
        const q = tracked.has("qualified") && o.qualified.has(r.id);
        const held = tracked.has("meeting_held") && has("meeting_held");
        const booked = tracked.has("meeting_booked") && (has("meeting_booked") || has("meeting_held"));
        const botBooked = tracked.has("meeting_booked") && (o.bookedBy.get(r.id)?.has("bot") ?? false);
        const deal = tracked.has("deal_won") && (o.wonDeals.get(r.id)?.length ?? 0) > 0;
        return { dBase, q, held, booked, botBooked, deal };
    }
    function reached(o: Ctx, r: Row, key: Key, tracked: Tracked): boolean {
        const f = flags(o, r, tracked);
        const k = BASE.indexOf(key as any);
        if (k >= 0) return k === 0 || f.dBase.slice(k).some(Boolean) || f.q || f.botBooked;
        return key === "qualified" ? f.q : key === "meeting_booked" ? f.booked : key === "meeting_held" ? f.held : f.deal;
    }
    function movedOn(o: Ctx, r: Row, key: Key, tracked: Tracked): boolean | null {
        const order: Key[] = [...BASE, ...EXT.filter((e) => tracked.has(e))];
        const i = order.indexOf(key);
        if (key === "replied") {
            const after = EXT.filter((e) => tracked.has(e));
            return after.length ? after.some((e) => reached(o, r, e, tracked)) : null;
        }
        if (BASE.includes(key as any)) return i < BASE.length - 1 ? reached(o, r, BASE[i + 1]!, tracked) : null;
        const later: Record<string, Key[]> = { qualified: ["meeting_booked", "meeting_held", "deal_won"], meeting_booked: ["meeting_held", "deal_won"], meeting_held: ["deal_won"], deal_won: [] };
        const set = later[key]!.filter((e) => tracked.has(e));
        return set.length ? set.some((e) => reached(o, r, e, tracked)) : null;
    }
    const dead = (r: Row) => DEAD.has(r.status ?? "pending");
    function inState(o: Ctx, r: Row, key: Key, state: string, tracked: Tracked) {
        if (!reached(o, r, key, tracked)) return false;
        if (state === "reached") return true;
        const moved = movedOn(o, r, key, tracked) ?? false;
        if (state === "moved_on") return moved;
        return !moved && (state === "ended" ? dead(r) : !dead(r));
    }
    const contacted = (r: Row) => {
        const a = r.sent_date as Date | null, b = r.inmail_sent_date as Date | null;
        return a && b ? new Date(Math.min(+a, +b)) : a ?? b;
    };
    const anchorOf = (r: Row, anchor: string) => (anchor === "added_in_period" ? r.created_at ?? null : contacted(r));
    const peopleCount = (rs: Row[]) => new Set(rs.map((r) => r.person_id ?? `lead:${r.id}`)).size;

    // ------------------------------------------------------------------------------------------------ selections
    let rows1: Row[] = [], rows2: Row[] = [];
    let O1: Ctx, O2: Ctx;
    const loadRows = async (ws: string) => (await query(`SELECT l.*, p.hidden AS person_hidden FROM leads l LEFT JOIN people p ON p.id = l.person_id AND p.workspace_id = l.workspace_id WHERE l.workspace_id = ?`, [ws])) as Row[];
    type Sel = { campaign?: string; sheet?: string; per?: { from: string; to: string; tz: string; anchor?: string } };
    const CAMPAIGN_SHEETS: Record<string, string | null> = { "ecamp-a1": "esheet-a1", "ecamp-b1": "esheet-b1", "ecamp-c1": null };
    const inScope = (r: Row, sel: Sel) => {
        if (sel.campaign) {
            const sheet = CAMPAIGN_SHEETS[sel.campaign];
            if (sheet ? r.lead_sheet_id !== sheet : r.campaign_id !== sel.campaign) return false;
        }
        if (sel.sheet && r.lead_sheet_id !== sel.sheet) return false;
        if (sel.per) {
            const b = period.periodBounds(sel.per.from, sel.per.to, sel.per.tz);
            const a = anchorOf(r, sel.per.anchor ?? "contacted_in_period");
            if (!a || a < b.from || a >= b.to) return false;
        }
        return true;
    };
    const selectedRows = (ctx: any, sel: Sel) => (ctx.workspaceId === WS1 ? rows1 : rows2).filter((r) => inScope(r, sel) && (ctx.role !== "member" || !r.person_hidden));
    const toInput = (sel: Sel) => ({
        scope: { ...(sel.campaign ? { campaign_id: sel.campaign } : {}), ...(sel.sheet ? { lead_sheet_id: sel.sheet } : {}) },
        ...(sel.per ? { from: sel.per.from, to: sel.per.to, tz: sel.per.tz, anchor: sel.per.anchor ?? "contacted_in_period" } : {}),
    });
    const toFilters = (sel: Sel, stage?: string, state?: string) => ({
        ...(sel.campaign ? { campaign_id: sel.campaign } : {}),
        ...(sel.sheet ? { lead_sheet_ids: [sel.sheet] } : {}),
        ...(sel.per || stage ? { funnel: { ...(stage ? { stage, state } : {}), ...(sel.per ? { from: sel.per.from, to: sel.per.to, tz: sel.per.tz, anchor: sel.per.anchor ?? "contacted_in_period" } : {}) } } : {}),
    });
    const BERLIN = { from: "2026-10-01", to: "2026-10-31", tz: "Europe/Berlin" };
    const LA = { from: "2026-10-05", to: "2026-11-02", tz: "America/Los_Angeles", anchor: "added_in_period" };
    const KOLKATA = { from: "2026-09-25", to: "2026-10-10", tz: "Asia/Kolkata" };
    const SELECTIONS: Array<[string, Sel]> = [
        ["workspace, all time", {}],
        ["workspace, Berlin October contacted", { per: BERLIN }],
        ["campaign A (sheet based), LA added", { campaign: "ecamp-a1", per: LA }],
        ["campaign C (no sheet), Kolkata", { campaign: "ecamp-c1", per: KOLKATA }],
        ["sheet z all time", { sheet: "esheet-z1" }],
    ];

    const time = async (label: string, fn: () => Promise<unknown>, runs = 5) => {
        const t: number[] = [];
        for (let i = 0; i < runs; i++) {
            const s = performance.now();
            await fn();
            t.push(performance.now() - s);
        }
        t.sort((a, b) => a - b);
        const line = `${label.padEnd(58)} median ${Math.round(t[Math.floor(t.length / 2)]!)} ms, max ${Math.round(t[t.length - 1]!)} ms (${runs} runs)`;
        timings.push(line);
        console.log(`[F2 timing] ${line}`);
    };

    const eventsOf = async (ws: string) => ((await query(`SELECT lead_id, stage, quality, source, step_ref, occurred_at FROM lead_stage_events WHERE workspace_id = ?`, [ws])) as Row[]).map((e: Row) => ({ ...e, at: +e.occurred_at }));
    const evKey = (e: { lead: string; stage: string; quality: string; at: number }) => `${e.lead}|${e.stage}|${e.quality}|${e.at}`;
    const countEvents = async (ws: string) => Number(((await query(`SELECT COUNT(*) AS c FROM lead_stage_events WHERE workspace_id = ?`, [ws])) as any[])[0].c);

    async function cleanup() {
        const mark = WORKSPACES.map(() => "?").join(",");
        for (const t of ["lead_stage_events", "bookings", "meeting_types", "deals", "pipeline_stages", "pipelines", "outbound_message_log", "bot_conversation_state", "activity_event_entities", "activity_events", "search_index", "leads", "person_identifiers", "company_identifiers", "people", "companies", "campaigns", "lead_sheets", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, WORKSPACES);
        }
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, WORKSPACES);
    }

    async function backfillAll(ws: string, batch = 1000, maxBatches = 4) {
        let cursor: string | null = null;
        const total: Record<string, number> = {};
        let calls = 0;
        for (;;) {
            const r: any = await reconcile.backfillWorkspace(ws, { cursor, batch, maxBatches });
            for (const [k, v] of Object.entries(r.inserted)) total[k] = (total[k] ?? 0) + (v as number);
            calls++;
            if (r.done) return { total, calls };
            cursor = r.cursor;
        }
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        funnel = await import("../services/funnel/funnel.service.js");
        outreach = await import("../services/crm/outreach.service.js");
        period = await import("../services/funnel/period.js");
        reconcile = await import("../services/funnel/reconcile.service.js");
        events = await import("../services/funnel/stage-events.js");
        avail = await import("../services/funnel/availability.js");
        qualify = await import("../services/funnel/qualify.service.js");
        health = await import("../services/funnel/health.service.js");
        await cleanup();
        await execute(`DELETE FROM search_watermark WHERE name LIKE 'funnel_%'`);
        await execute(`INSERT INTO search_watermark (name, last_ts, last_id, last_ws) VALUES ('funnel_hooks_live', ?, '', '')`, [FAR]);
        for (const [id, owner] of [[WS1, "u-fev-admin"], [WS2, "u-fev-admin2"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS1, "u-fev-admin", "admin"], [WS1, "u-fev-member", "member"], [WS2, "u-fev-admin2", "admin"]]) await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        for (const [no, ws] of [[1, WS1], [2, WS2]] as const) {
            for (const s of [`esheet-a${no}`, `esheet-b${no}`, `esheet-z${no}`]) await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, ?)`, [s, ws, s]);
            await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, created_at) VALUES (?, ?, ?, ?, NOW(3)), (?, ?, ?, ?, NOW(3)), (?, ?, ?, NULL, NOW(3))`, [
                `ecamp-a${no}`, "Campaign A", ws, `esheet-a${no}`, `ecamp-b${no}`, "Campaign B", ws, `esheet-b${no}`, `ecamp-c${no}`, "Campaign C", ws,
            ]);
        }
        await seed(WS1, 1, N1, HUMANS1);
        await seed(WS2, 2, N2, 2_000);
        rows1 = await loadRows(WS1);
        rows2 = await loadRows(WS2);
    }, 300_000);

    afterAll(async () => {
        if (process.env.F2_TIMINGS_FILE) writeFileSync(process.env.F2_TIMINGS_FILE, timings.join("\n") + "\n");
        if (!process.env.FUNNEL_KEEP_DATA) await cleanup();
        await closePool?.();
    });

    // ================================================================================== F2: events
    it("before anything is derived the event table is empty and no event stage is tracked", async () => {
        assert.equal(await countEvents(WS1), 0);
        avail.clearAvailabilityCache();
        const res = await funnel.runFunnel(admin, {});
        assert.deepEqual(res.stages.slice(6).map((s: any) => [s.key, s.tracked]), [["qualified", false], ["meeting_booked", false], ["meeting_held", false], ["deal_won", false]]);
        for (const s of res.stages.filter((x: any) => x.parent)) assert.equal(s.time_from_parent.n, 0, "no exact events yet, no times");
        assert.deepEqual(res.meta.tracking_since, {});
        const t = res.stages.find((s: any) => s.key === "accepted");
        assert.equal(t.time_from_parent.n, 0);
        assert.equal(t.time_from_parent.median_seconds, null);
        assert.equal(res.insights.find((i: any) => i.kind === "slowest_step"), undefined);
    });

    it("the backfill derives exactly the events the lead dates justify, with the right quality, and never invents a date", async () => {
        const t = performance.now();
        const { total, calls } = await backfillAll(WS1, 1000, 4);
        timings.push(`backfill of ${N1 + EDGES.length * 2} leads in ${calls} calls: ${Math.round(performance.now() - t)} ms`);
        const expected = new Map<string, Ev>();
        for (const r of rows1) for (const e of leadEvents(r)) expected.set(evKey(e), e);
        const got = (await eventsOf(WS1)).filter((e) => ["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"].includes(e.stage));
        assert.equal(got.length, expected.size, "event count");
        for (const e of got) {
            assert.ok(expected.has(evKey({ lead: e.lead_id, stage: e.stage, quality: e.quality, at: Number(e.at) })), `unexpected event ${e.lead_id} ${e.stage} ${e.quality} ${e.at}`);
            assert.equal(e.source, "backfill");
        }
        // the inserted counts the call reported are the same numbers
        for (const stage of ["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"]) {
            assert.equal(total[stage] ?? 0, [...expected.values()].filter((e) => e.stage === stage).length, `inserted ${stage}`);
        }
        // never invented: a lead with no date for a stage has no event for it; legacy sent leads have no request_sent event
        const legacy = rows1.filter((r) => r.status === "connection_sent" && !r.sent_date);
        assert.ok(legacy.length > 100);
        const evByLead = new Map<string, Row[]>();
        for (const e of got) evByLead.set(e.lead_id, [...(evByLead.get(e.lead_id) ?? []), e]);
        for (const r of legacy) assert.ok(!(evByLead.get(r.id) ?? []).some((e) => e.stage === "request_sent"));
        // quality: re-viewed leads are bound, last-reply-only leads are bound, followups without a first date are bound
        const q = (stage: string, quality: string) => got.filter((e) => e.stage === stage && e.quality === quality).length;
        assert.ok(q("profile_viewed", "bound") > 100 && q("replied", "bound") > 100 && q("first_message", "bound") > 100 && q("replied", "exact") > 100);
    }, 240_000);

    it("the backfill is re-runnable: a second run, the cron pass and a run from a stale cursor add nothing", async () => {
        const before = await countEvents(WS1);
        const again = await backfillAll(WS1, 700, 3);
        assert.deepEqual(again.total, {});
        const cron = await reconcile.runFunnelReconcile(null, { budgetMs: 120_000 });
        assert.equal(cron.drift, 0);
        assert.equal(await countEvents(WS1), before, "WS1 unchanged by the cron pass");
        const midway: any = await reconcile.backfillWorkspace(WS1, { cursor: leadId(1, 6000), batch: 500, maxBatches: 2 });
        assert.deepEqual(midway.inserted, {});
        assert.equal(await countEvents(WS1), before);
    }, 240_000);

    it("the cron's cursors catch up with every workspace and a pass over unchanged data is cheap and quiet", async () => {
        await reconcile.runFunnelReconcile(null, { budgetMs: 120_000 });
        await reconcile.runFunnelReconcile(null, { budgetMs: 120_000 }); // wraps the sweep over both workspaces
        assert.equal(await countEvents(WS2) > 0, true, "the sweep reached the other workspace");
        const second = await reconcile.runFunnelReconcile(null, { budgetMs: 120_000 });
        assert.deepEqual(second.inserted, {});
        assert.ok(second.sweep_scanned > 0);
    }, 240_000);

    it("hooks: the first exact write wins, parallel writes make one row, a bound and an exact event may coexist, failures never throw", async () => {
        const id = leadId(1, 700_001);
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, updated_at) VALUES (?, ?, 'esheet-a1', 'p-hook', 'Hook', 'pending', NOW(3), NOW(3))`, [id, WS1]);
        const at = new Date("2026-10-10T10:00:00.123Z");
        const results = await Promise.all(Array.from({ length: 25 }, (_, i) => events.recordLeadStage({ leadId: id, stage: "request_sent", occurredAt: new Date(at.getTime() + i), stepRef: "note" })));
        assert.equal(results.filter(Boolean).length, 1, "exactly one writer won");
        const rows = (await query(`SELECT * FROM lead_stage_events WHERE workspace_id = ? AND lead_id = ?`, [WS1, id])) as Row[];
        assert.equal(rows.length, 1);
        assert.equal(rows[0]!.source, "hook");
        assert.equal(rows[0]!.campaign_id, "ecamp-a1", "the campaign comes from the lead's sheet");
        assert.equal(rows[0]!.lead_sheet_id, "esheet-a1");
        // the backfill sees the same lead with a sent_date and the same key: nothing is added
        await execute(`UPDATE leads SET sent_date = ? WHERE id = ?`, [at, id]);
        await reconcile.reconcileLeadIds([id], new Date(FAR));
        assert.equal(Number(((await query(`SELECT COUNT(*) AS c FROM lead_stage_events WHERE workspace_id = ? AND lead_id = ? AND stage = 'request_sent'`, [WS1, id])) as any[])[0].c), 1);
        // a lead of another workspace, or an unknown lead, writes nothing
        assert.equal(await events.recordLeadStage({ leadId: "nope", stage: "accepted" }), false);
        // a bound event and an exact event of the same lead and stage are two facts
        assert.equal(await events.recordLeadStage({ leadId: id, stage: "accepted", quality: "bound", source: "backfill" }), true);
        assert.equal(await events.recordLeadStage({ leadId: id, stage: "accepted", quality: "exact" }), true);
        assert.equal(await events.recordLeadStage({ leadId: id, stage: "accepted", quality: "exact" }), false);
        // a failing write (the table is missing) is swallowed and the lead update next to it still lands
        await execute(`RENAME TABLE lead_stage_events TO lead_stage_events_gone`);
        try {
            assert.equal(await events.recordLeadStage({ leadId: id, stage: "first_message" }, { warn() {} }), false);
            await execute(`UPDATE leads SET status = 'accepted' WHERE id = ?`, [id]);
        } finally {
            await execute(`RENAME TABLE lead_stage_events_gone TO lead_stage_events`);
        }
        assert.equal(((await query(`SELECT status FROM leads WHERE id = ?`, [id])) as any[])[0].status, "accepted");
        // no event can be updated through the module: the written row is unchanged
        const after = (await query(`SELECT occurred_at FROM lead_stage_events WHERE id = ?`, [rows[0]!.id])) as Row[];
        assert.equal(+after[0]!.occurred_at, +rows[0]!.occurred_at);
        await execute(`DELETE FROM lead_stage_events WHERE workspace_id = ? AND lead_id = ?`, [WS1, id]);
        await execute(`DELETE FROM leads WHERE id = ?`, [id]);
    }, 180_000);

    it("drift: an event of a hooked stage that appears after the hooks went live without a hook is reported, history is not", async () => {
        const lateAt = new Date(Date.now() - 60_000);
        const id = leadId(1, 700_002);
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, updated_at, sent_date, accepted_date, profile_viewed_date, first_response_date, response_date) VALUES (?, ?, 'esheet-b1', 'p-drift', 'Drift', 'replied', NOW(3), NOW(3), ?, ?, ?, ?, ?)`, [id, WS1, new Date(lateAt.getTime() - 3000), lateAt, new Date(lateAt.getTime() - 5000), lateAt, lateAt]);
        const h0 = await health.eventHealth(WS1);
        const sent0 = h0.stages.find((s: any) => s.stage === "request_sent");
        assert.equal(sent0.missing, 1, "the health report sees the lead whose date has no event");
        await execute(`UPDATE search_watermark SET last_ts = ? WHERE name = 'funnel_hooks_live'`, [new Date(Date.now() - 3_600_000)]);
        const inserted = await reconcile.reconcileLeadIds([id], await reconcile.hooksLiveSince());
        assert.equal(inserted["request_sent:drift"], 1);
        assert.equal(inserted["accepted:drift"], 1);
        assert.equal(inserted["profile_viewed:drift"], 1);
        assert.equal(inserted["replied"], 1, "replies are derived by design, never drift");
        assert.equal(inserted["replied:drift"], undefined);
        const h1 = await health.eventHealth(WS1);
        assert.equal(h1.stages.find((s: any) => s.stage === "request_sent").missing, 0);
        assert.ok(h1.stages.find((s: any) => s.stage === "request_sent").drift_7d >= 1);
        assert.ok(h1.events_total > 0 && h1.last_event_at);
        // history (older than the go-live moment) is still backfill
        const old = leadId(1, 700_003);
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, sent_date) VALUES (?, ?, 'esheet-b1', 'p-old', 'Old', 'connection_sent', NOW(3), '2026-09-01 10:00:00.000')`, [old, WS1]);
        const ins = await reconcile.reconcileLeadIds([old], await reconcile.hooksLiveSince());
        assert.equal(ins["request_sent"], 1);
        assert.equal(ins["request_sent:drift"], undefined);
        await execute(`UPDATE search_watermark SET last_ts = ? WHERE name = 'funnel_hooks_live'`, [FAR]);
        await execute(`DELETE FROM lead_stage_events WHERE workspace_id = ? AND lead_id IN (?, ?)`, [WS1, id, old]);
        await execute(`DELETE FROM leads WHERE id IN (?, ?)`, [id, old]);
    }, 180_000);

    // ================================================================================== times, trend, compare (lead stages)
    const percentileOracle = (list: number[], p: number) => {
        const a = [...list].sort((x, y) => x - y);
        if (a.length === 0) return null;
        const idx = p * (a.length - 1);
        const lo = Math.floor(idx);
        return lo === idx ? a[lo]! : a[lo]! + (a[lo + 1]! - a[lo]!) * (idx - lo);
    };
    /** Exact-event durations in seconds from a stage to the next, per destination stage, for the leads of a selection. */
    function durationsOracle(o: Ctx, rs: Row[], tracked: Tracked) {
        const out: Record<string, number[]> = {};
        const firstExact = (id: string, stage: string, valid?: (e: Ev) => boolean) => {
            const times = (o.ev.get(id) ?? []).filter((e) => e.stage === stage && e.quality === "exact" && (!valid || valid(e))).map((e) => e.at);
            return times.length ? Math.min(...times) : null;
        };
        const keys = [...BASE, ...EXT.filter((e) => tracked.has(e))];
        for (const k of keys.slice(1)) out[k] = [];
        for (const r of rs) {
            const dealOk = (_e: Ev) => (o.wonDeals.get(r.id)?.length ?? 0) > 0;
            const t = (k: string) => firstExact(r.id, k, k === "deal_won" ? dealOk : undefined);
            for (const k of keys.slice(1)) {
                const a = t(PARENT[k]!);
                const b = t(k);
                if (a !== null && b !== null && b - a >= 0) out[k]!.push(Math.floor((b - a) ) / 1000);
            }
        }
        return out;
    }
    function assertTimes(res: any, o: Ctx, rs: Row[], tracked: Tracked, label: string) {
        const want = durationsOracle(o, rs, tracked);
        for (const s of res.stages.filter((x: any) => x.tracked && x.parent)) {
            const d = want[s.key]!;
            const block = s.time_from_parent;
            assert.ok(block, `${label}: ${s.key} has a time block`);
            assert.equal(block.from, PARENT[s.key], `${label}: ${s.key} parent`);
            assert.equal(block.n, d.length, `${label}: ${s.key} n`);
            assert.equal(block.coverage.n, d.length);
            assert.equal(block.coverage.of, s.reached, `${label}: ${s.key} coverage denominator`);
            assert.equal(block.counts_only, d.length < 5);
            assert.equal(block.directional, d.length < 20);
            if (d.length < 5) {
                assert.equal(block.median_seconds, null, `${label}: ${s.key} no median under 5`);
                assert.equal(block.p75_seconds, null);
            } else {
                assert.ok(Math.abs(block.median_seconds - percentileOracle(d, 0.5)!) < 1e-6, `${label}: ${s.key} median ${block.median_seconds} vs ${percentileOracle(d, 0.5)}`);
                assert.ok(Math.abs(block.p75_seconds - percentileOracle(d, 0.75)!) < 1e-6, `${label}: ${s.key} p75`);
            }
        }
    }
    const trackedOf = (res: any): Tracked => new Set<Key>(res.stages.filter((s: any) => s.tracked && (EXT as readonly string[]).includes(s.key)).map((s: any) => s.key));

    it("median and 75th percentile between stages equal the oracle (exact events only), with coverage; bound events are excluded", async () => {
        avail.clearAvailabilityCache();
        O1 = buildOracle(rows1, [], [], []);
        for (const ctx of [admin, member]) {
            for (const [name, sel] of SELECTIONS) {
                const res = await funnel.runFunnel(ctx, toInput(sel));
                assertTimes(res, O1, selectedRows(ctx, sel), new Set(), `${ctx.role} ${name}`);
            }
        }
        const res = await funnel.runFunnel(admin, {});
        const replied = res.stages.find((s: any) => s.key === "replied");
        // bound replies exist (last reply only) and are counted as reached but never enter the time
        assert.ok(replied.time_from_parent.coverage.n < replied.reached);
        assert.ok(replied.time_from_parent.coverage.n > 100);
        assert.ok(res.meta.tracking_since.accepted && res.meta.tracking_since.replied);
        assert.equal(res.meta.times_truncated, false);
        const slow = res.insights.find((i: any) => i.kind === "slowest_step");
        assert.ok(slow && slow.from_stage !== "added" && slow.n >= 20 && slow.directional === false);
        // times can be switched off
        const lean = await funnel.runFunnel(admin, { times: false });
        assert.ok(lean.stages.every((s: any) => !s.time_from_parent));
        assert.equal(lean.insights.find((i: any) => i.kind === "slowest_step"), undefined);
    }, 240_000);

    it("small samples: a stage with fewer than 5 exact pairs gives counts only, fewer than 20 is directional", async () => {
        const sheet = "esheet-tiny";
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, 'tiny')`, [sheet, WS1]);
        const mk = async (n: number) => {
            for (let i = 0; i < n; i++) {
                const id = leadId(1, 710_000 + i);
                await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, sent_date, accepted_date, profile_viewed_date) VALUES (?, ?, ?, ?, ?, 'accepted', NOW(3), ?, ?, ?)`, [id, WS1, sheet, `p-tiny-${i}`, `T${i}`, new Date(T0 + i * 1000), new Date(T0 + 3_600_000 + i * 60_000), new Date(T0 - 1000)]);
            }
            await reconcile.backfillWorkspace(WS1, { cursor: leadId(1, 709_999), batch: 100, maxBatches: 1 });
        };
        await mk(4);
        let res = await funnel.runFunnel(admin, { scope: { lead_sheet_id: sheet } });
        let acc = res.stages.find((s: any) => s.key === "accepted").time_from_parent;
        assert.deepEqual([acc.n, acc.median_seconds, acc.counts_only, acc.directional], [4, null, true, true]);
        await execute(`DELETE FROM lead_stage_events WHERE workspace_id = ? AND lead_id LIKE '00000000-0000-4100-9000-00000071%'`, [WS1]);
        await execute(`DELETE FROM leads WHERE workspace_id = ? AND lead_sheet_id = ?`, [WS1, sheet]);
        await mk(12);
        res = await funnel.runFunnel(admin, { scope: { lead_sheet_id: sheet } });
        acc = res.stages.find((s: any) => s.key === "accepted").time_from_parent;
        assert.equal(acc.n, 12);
        assert.equal(acc.directional, true);
        assert.equal(acc.counts_only, false);
        assert.equal(acc.median_seconds, 3600 + 59 * 5.5, "median of 3600 + 59 * i seconds over i 0..11");
        await execute(`DELETE FROM lead_stage_events WHERE workspace_id = ? AND lead_id LIKE '00000000-0000-4100-9000-00000071%'`, [WS1]);
        await execute(`DELETE FROM leads WHERE workspace_id = ? AND lead_sheet_id = ?`, [WS1, sheet]);
        await execute(`DELETE FROM lead_sheets WHERE id = ?`, [sheet]);
    });

    /** The local calendar date of an instant, by Intl only (independent of period.ts). */
    const localDay = (t: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
    const bucketOf = (day: string, bucket: string) => {
        if (bucket === "day") return day;
        if (bucket === "month") return `${day.slice(0, 7)}-01`;
        const [y, m, d] = day.split("-").map(Number) as [number, number, number];
        const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
        const t = new Date(Date.UTC(y, m - 1, d - dow));
        return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
    };

    const TREND_CASES: Array<[string, string, string, string, string]> = [
        ["Europe/Amsterdam", "2026-10-19", "2026-11-02", "day", "contacted_in_period"],
        ["Europe/Amsterdam", "2026-09-21", "2026-11-08", "week", "contacted_in_period"],
        ["America/New_York", "2026-10-26", "2026-11-04", "day", "contacted_in_period"],
        ["Asia/Kolkata", "2026-10-05", "2026-10-15", "day", "contacted_in_period"],
        ["Asia/Kathmandu", "2026-10-07", "2026-10-12", "day", "contacted_in_period"],
        ["Australia/Adelaide", "2026-10-01", "2026-10-08", "day", "contacted_in_period"],
        ["Australia/Adelaide", "2026-09-15", "2026-11-20", "month", "added_in_period"],
        ["Europe/Amsterdam", "2026-09-01", "2026-11-30", "month", "contacted_in_period"],
    ];
    for (const [tz, from, to, bucket, anchor] of TREND_CASES) {
        it(`trend ${bucket} buckets in ${tz} (${from} to ${to}, ${anchor}) equal the oracle and add up to the cohort`, async () => {
            const tracked = trackedOf(await funnel.runFunnel(admin, {}));
            const o = tracked.size ? O1 : O1;
            const res = await funnel.runFunnel(admin, { from, to, tz, anchor, trend: bucket, times: false });
            const trend = res.trend;
            assert.equal(trend.bucket, bucket);
            assert.equal(trend.tz, tz);
            const bounds = period.periodBounds(from, to, tz);
            const rs = rows1.filter((r) => {
                const a = anchorOf(r, anchor);
                return a && a >= bounds.from && a < bounds.to;
            });
            // the oracle puts each lead in the bucket of its LOCAL date
            const byBucket = new Map<string, Row[]>();
            for (const r of rs) {
                const label = bucketOf(localDay(anchorOf(r, anchor)!.getTime(), tz), bucket);
                byBucket.set(label, [...(byBucket.get(label) ?? []), r]);
            }
            const clipped = (label: string) => (label < from ? from : label);
            const wantLabels = [...new Set([...byBucket.keys(), ...trend.points.map((p: any) => p.label)])].map(clipped);
            assert.deepEqual(trend.points.map((p: any) => p.label), [...new Set(wantLabels)].sort(), "labels are the clipped bucket starts, empty buckets included");
            if (bucket === "day") assert.equal(trend.points.length, Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1, "one bucket per local day");
            let total = 0;
            for (const p of trend.points) {
                const key = [...byBucket.keys()].find((k) => clipped(k) === p.label);
                const want = key ? byBucket.get(key)! : [];
                assert.equal(p.leads, want.length, `${tz} ${bucket} ${p.label}: leads`);
                for (const [k, stage] of BASE.entries()) assert.equal(p.stages[stage].reached, want.filter((r) => reached(o, r, stage, new Set())).length, `${p.label}: ${stage}`);
                if (want.length > 0) {
                    const num = want.filter((r) => reached(o, r, "accepted", new Set())).length;
                    assert.equal(p.stages.accepted.step.numerator, num);
                }
                total += p.leads;
            }
            assert.equal(total, res.meta.total_leads, "the buckets add up to the cohort");
            assert.equal(total, rs.length);
            for (let i = 1; i < trend.points.length; i++) assert.equal(trend.points[i - 1]!.end_utc, trend.points[i]!.start_utc);
        }, 120_000);
    }

    it("the boundary leads land on the correct local day: one millisecond before midnight is the day before", async () => {
        const res = await funnel.runFunnel(admin, { from: "2026-10-24", to: "2026-10-26", tz: "Europe/Amsterdam", trend: "day", times: false });
        const day = Object.fromEntries(res.trend.points.map((p: any) => [p.label, p.leads]));
        const edge = (iso: string) => rows1.filter((r) => r.name.startsWith("Edge") && r.sent_date.toISOString() === iso).length;
        // Amsterdam 25 Oct: [24T22:00Z, 25T23:00Z). One edge lead at 24T21:59:59.999Z (24 Oct), 24T22:00Z (25 Oct), 25T22:59:59.999Z (25 Oct), 25T23:00Z (26 Oct)
        assert.equal(edge("2026-10-24T22:00:00.000Z"), 1);
        assert.ok(day["2026-10-25"] >= 2);
        const edgeInDay = (label: string) => rows1.filter((r) => r.name.startsWith("Edge") && localDay(r.sent_date.getTime(), "Europe/Amsterdam") === label).length;
        assert.equal(edgeInDay("2026-10-25"), 2);
        assert.ok(day["2026-10-25"] >= edgeInDay("2026-10-25"));
    });

    it("compare to the previous period: the same numbers as a separate run of that period, and a delta only when both samples are 20 or more", async () => {
        const cur = { from: "2026-10-01", to: "2026-10-14", tz: "Europe/Amsterdam" };
        const res = await funnel.runFunnel(admin, { ...cur, compare: "previous_period", times: false });
        assert.deepEqual(res.meta.previous && { from: res.meta.previous.from, to: res.meta.previous.to }, { from: "2026-09-17", to: "2026-09-30" });
        const prev = await funnel.runFunnel(admin, { from: "2026-09-17", to: "2026-09-30", tz: "Europe/Amsterdam", times: false });
        assert.equal(res.meta.previous.total_leads, prev.meta.total_leads);
        for (const [i, s] of res.stages.filter((x: any) => x.tracked).entries()) {
            const p = prev.stages[i];
            assert.equal(s.previous.reached, p.reached, `${s.key}: previous reached`);
            assert.deepEqual(s.previous.step, p.step);
            if (s.step && p.step) {
                const comparable = s.step.denominator >= 20 && p.step.denominator >= 20 && s.step.rate !== null && p.step.rate !== null;
                assert.equal(s.previous.comparable, comparable, `${s.key}: comparable`);
                assert.equal(s.previous.delta_points, comparable ? Math.round((s.step.rate - p.step.rate) * 1000) / 10 : null);
            }
        }
        assert.ok(res.stages.some((s: any) => s.previous?.comparable === true), "the seed gives at least one comparable step");
        // a tiny previous sample is never compared
        const small = await funnel.runFunnel(admin, { from: "2026-12-20", to: "2026-12-25", tz: "UTC", compare: "previous_period", times: false });
        for (const s of small.stages.filter((x: any) => x.tracked && x.previous)) assert.equal(s.previous.delta_points, null);
        await assert.rejects(funnel.runFunnel(admin, { compare: "previous_period" }), /needs a period/);
        await assert.rejects(funnel.runFunnel(admin, { trend: "hour" }), /trend must be/);
        await assert.rejects(funnel.runFunnel(admin, { from: "2025-01-01", to: "2026-10-31", tz: "UTC", trend: "day" }), /more than 400/);
    }, 120_000);

    it("the default trend (no period) covers the last 12 weeks ending today and the funnel numbers stay all time", async () => {
        const res = await funnel.runFunnel(admin, { trend: "week", times: false }, new Date("2026-11-01T12:00:00Z"));
        assert.ok(res.trend.points.length === 12 || res.trend.points.length === 13, "84 days are 12 or 13 Monday weeks");
        assert.equal(res.trend.points.reduce((n: number, p: any) => n + p.days, 0), 84);
        assert.equal(res.trend.to, "2026-11-01");
        assert.equal(res.meta.total_leads, rows1.length);
    });

    // ================================================================================== F3: bot and booking stages
    it("meetings, deals and qualified marks: nothing is tracked until a source exists; then the stages appear with real numbers", async () => {
        avail.clearAvailabilityCache();
        let res = await funnel.runFunnel(admin, {});
        assert.equal(res.stages.filter((s: any) => !s.tracked).length, 4);
        for (const u of res.stages.slice(6)) assert.deepEqual(Object.keys(u).sort(), ["key", "label", "reason", "tracked"]);
        await assert.rejects(outreach.listOutreach(admin, { filters: { funnel: { stage: "meeting_booked" } }, limit: 1 }), /not tracked yet/);

        await seedMeetings(WS1, 1, rows1);
        await seedDeals(WS1, 1, HUMANS1);
        // outbound bot messages for some leads (the bot-assisted split)
        const bot: any[] = [];
        for (const r of rows1) {
            const i = Number(r.id.slice(-12));
            if (i < 900_000 && r.first_message_date && hash(i, 70) < 0.35) {
                botLeadIdx.add(i);
                bot.push([`00000000-0000-4100-f000-${String(i).padStart(12, "0")}`, WS1, r.id, hash(i, 71) < 0.8 ? "bot" : "closing"]);
            }
        }
        for (let from = 0; from < bot.length; from += 1000) {
            const chunk = bot.slice(from, from + 1000);
            await execute(`INSERT INTO outbound_message_log (id, workspace_id, lead_id, origin) VALUES ${chunk.map(() => "(?,?,?,?)").join(",")}`, chunk.flat());
        }
        // a person marks replies as qualified
        const candidates = rows1.filter((r) => r.first_response_date && r.person_id).slice(0, 150);
        for (const r of candidates.slice(0, 120)) {
            const out = await qualify.markQualified(admin, r.id);
            assert.equal(out.newly_marked, true);
            qualifiedMarks.push(r.id);
        }
        const again = await qualify.markQualified(admin, candidates[0]!.id);
        assert.equal(again.newly_marked, false, "repeating the mark changes nothing");
        // the bot's own table: coded defensively, only used when the column exists
        const t = performance.now();
        const derived = await reconcile.deriveTableEvents(WS1);
        timings.push(`derive bookings, deals and bot events (${bookingRows.length} bookings, ${dealRows.length} deals): ${Math.round(performance.now() - t)} ms`);
        assert.ok((derived.meeting_booked ?? 0) > 100 && (derived.meeting_held ?? 0) > 50 && (derived.deal_won ?? 0) > 50, JSON.stringify(derived));

        // the events equal the oracle, from the booking and deal rows
        O1 = buildOracle(rows1, bookingRows, dealRows, qualifiedMarks);
        const gotEv = await eventsOf(WS1);
        const wantEv = new Map<string, Ev>();
        for (const [lead, evs] of O1.ev) for (const e of evs) if (!["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"].includes(e.stage)) wantEv.set(evKey(e), e);
        for (const [lead, deals] of O1.wonDeals) for (const id of deals) {
            const d = dealRows.find((x) => x.id === id)!;
            wantEv.set(evKey({ lead, stage: "deal_won", quality: "exact", at: d.closed_at.getTime() }), { lead, stage: "deal_won", quality: "exact", at: d.closed_at.getTime(), ref: id });
        }
        for (const lead of qualifiedMarks) {
            // a human mark is stamped with the moment it was made, so its time is read back; the oracle then knows the event
            const e = gotEv.find((x) => x.lead_id === lead && x.stage === "qualified")!;
            const ev = { lead, stage: "qualified", quality: "exact" as const, at: Number(e.at) };
            wantEv.set(evKey(ev), ev);
            O1.ev.set(lead, [...(O1.ev.get(lead) ?? []), ev]);
        }
        const gotExt = gotEv.filter((e) => !["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"].includes(e.stage));
        assert.equal(gotExt.length, wantEv.size, "bot and booking event count");
        for (const e of gotExt) assert.ok(wantEv.has(evKey({ lead: e.lead_id, stage: e.stage, quality: e.quality, at: Number(e.at) })), `unexpected ${e.stage} for ${e.lead_id}`);
        // booking source is carried on the event
        for (const e of gotExt.filter((x) => x.stage === "meeting_booked")) assert.ok(BOOKING_SOURCES.includes(e.step_ref as any));
        // a booking that was never confirmed and a pending one are not "booked"
        const pendingOnly = bookingRows.filter((b) => b.status === "pending" || (b.status === "cancelled" && !b.confirmed_at));
        assert.ok(pendingOnly.length > 20);

        avail.clearAvailabilityCache();
        res = await funnel.runFunnel(admin, {});
        assert.deepEqual(res.stages.filter((s: any) => s.tracked).map((s: any) => s.key), [...ALL]);
    }, 300_000);

    function assertExtStagesEqualOracle(res: any, o: Ctx, rs: Row[], tracked: Tracked, label: string) {
        const keys = [...BASE, ...EXT.filter((e) => tracked.has(e))];
        assert.deepEqual(res.stages.filter((s: any) => s.tracked).map((s: any) => s.key), keys);
        keys.forEach((key, k) => {
            const s = res.stages[k];
            const reachedRows = rs.filter((r) => reached(o, r, key, tracked));
            const direct = (r: Row) => {
                const f = flags(o, r, tracked);
                const bi = BASE.indexOf(key as any);
                if (bi >= 0) return bi === 0 || f.dBase[bi]!;
                return key === "qualified" ? f.q : key === "meeting_booked" ? f.booked : key === "meeting_held" ? f.held : f.deal;
            };
            const want = {
                reached: reachedRows.length,
                people: peopleCount(reachedRows),
                implied: reachedRows.filter((r) => !direct(r)).length,
                waiting: rs.filter((r) => inState(o, r, key, "waiting", tracked)).length,
                ended: rs.filter((r) => inState(o, r, key, "ended", tracked)).length,
                moved_on: movedKnownFor(key, tracked) ? rs.filter((r) => inState(o, r, key, "moved_on", tracked)).length : null,
            };
            assert.deepEqual({ reached: s.reached, people: s.people, implied: s.implied, waiting: s.waiting, ended: s.ended, moved_on: s.moved_on }, want, `${label}: stage ${key}`);
            assert.equal((s.moved_on ?? 0) + s.waiting + s.ended, s.reached, `${label}: ${key} split adds up`);
            if (k > 0) {
                const parent = PARENT[key]!;
                const ign = (r: Row) => r.status === "ignored";
                if ((BASE as readonly string[]).includes(key)) {
                    const stopped = rs.filter((r) => ign(r) && reached(o, r, parent as Key, tracked) && !reached(o, r, key, tracked)).length;
                    assert.equal(s.step.denominator, rs.filter((r) => reached(o, r, parent as Key, tracked)).length - stopped, `${label}: ${key} step denominator`);
                    assert.equal(s.step.numerator, reachedRows.length);
                } else {
                    const withParent = rs.filter((r) => reached(o, r, parent as Key, tracked));
                    const stopped = withParent.filter((r) => ign(r) && !reached(o, r, key, tracked)).length;
                    assert.equal(s.step.denominator, withParent.length - stopped, `${label}: ${key} step denominator (of ${parent})`);
                    assert.equal(s.step.numerator, reachedRows.filter((r) => reached(o, r, parent as Key, tracked)).length, `${label}: ${key} step numerator`);
                    assert.equal(s.outside_parent, reachedRows.filter((r) => !reached(o, r, parent as Key, tracked)).length, `${label}: ${key} outside parent`);
                    assert.equal(s.parent, parent);
                }
                const ignoredBefore = rs.filter((r) => ign(r) && !reached(o, r, key, tracked)).length;
                assert.equal(s.overall.denominator, rs.length - ignoredBefore, `${label}: ${key} overall denominator`);
            }
        });
    }
    const movedKnownFor = (key: Key, tracked: Tracked) => {
        if (key === "replied") return EXT.some((e) => tracked.has(e));
        const later: Record<string, Key[]> = { qualified: ["meeting_booked", "meeting_held", "deal_won"], meeting_booked: ["meeting_held", "deal_won"], meeting_held: ["deal_won"], deal_won: [] };
        if (later[key]) return later[key]!.some((e) => tracked.has(e));
        return true;
    };

    for (const ctxName of ["admin", "member"] as const) {
        for (const [name, sel] of SELECTIONS) {
            it(`${ctxName}: every funnel number, with the bot and booking stages, equals the oracle (${name})`, async () => {
                const ctx = ctxName === "admin" ? admin : member;
                avail.clearAvailabilityCache();
                const res = await funnel.runFunnel(ctx, { ...toInput(sel), times: false });
                const tracked = trackedOf(res);
                assert.equal(tracked.size, 4);
                assert.equal(res.meta.total_leads, selectedRows(ctx, sel).length);
                assertExtStagesEqualOracle(res, O1, selectedRows(ctx, sel), tracked, `${ctxName} ${name}`);
            }, 120_000);
        }
    }

    it("times with the bot and booking stages equal the oracle, deals only while they are still won", async () => {
        for (const [name, sel] of SELECTIONS.slice(0, 3)) {
            const res = await funnel.runFunnel(admin, toInput(sel));
            assertTimes(res, O1, selectedRows(admin, sel), ALL_EXT, name);
        }
        const res = await funnel.runFunnel(admin, {});
        for (const key of ["qualified", "meeting_booked", "meeting_held", "deal_won"]) assert.ok(res.stages.find((s: any) => s.key === key).time_from_parent.n > 0, `${key} has exact pairs`);
    }, 240_000);

    it("drill-down equality for every stage and state, including the bot and booking stages", async () => {
        const matrix: Array<[any, Sel]> = [[admin, {}], [member, { campaign: "ecamp-a1", per: BERLIN }], [admin, { sheet: "esheet-b1", per: LA }]];
        for (const [ctx, sel] of matrix) {
            const res = await funnel.runFunnel(ctx, { ...toInput(sel), times: false });
            const rs = selectedRows(ctx, sel);
            for (const [k, stage] of ALL.entries()) {
                for (const state of STATES) {
                    const s = res.stages[k];
                    if (state === "moved_on" && s.moved_on === null) {
                        await assert.rejects(outreach.listOutreach(ctx, { filters: toFilters(sel, stage, state), limit: 1 }), /Nothing after/);
                        continue;
                    }
                    const wantLeads = state === "reached" ? s.reached : state === "moved_on" ? s.moved_on : state === "waiting" ? s.waiting : s.ended;
                    const list = await outreach.listOutreach(ctx, { filters: toFilters(sel, stage, state), limit: 1 });
                    const summary = await outreach.outreachSummary(ctx, { filters: toFilters(sel, stage, state) });
                    const label = `${ctx.role} ${stage}/${state}`;
                    assert.equal(summary.totals.leads, wantLeads, `${label}: counters total = funnel`);
                    assert.equal(list.total, peopleCount(rs.filter((r) => inState(O1, r, stage as Key, state, ALL_EXT))), `${label}: list total = people`);
                    if (state === "reached") assert.equal(list.total, s.people, `${label}: list total = funnel people`);
                }
            }
        }
    }, 480_000);

    it("a deal that is reopened drops out of Deal won without deleting its event, and returns when it is won again", async () => {
        const [won] = (await query(`SELECT d.id, d.person_id FROM deals d WHERE d.workspace_id = ? AND d.status = 'won' AND d.person_id IS NOT NULL LIMIT 1`, [WS1])) as Row[];
        const base = (await funnel.runFunnel(admin, { times: false })).stages.find((s: any) => s.key === "deal_won");
        const eventsBefore = await countEvents(WS1);
        await execute(`UPDATE deals SET status = 'open' WHERE id = ?`, [won.id]);
        const open = (await funnel.runFunnel(admin, { times: false })).stages.find((s: any) => s.key === "deal_won");
        assert.equal(await countEvents(WS1), eventsBefore, "no event was removed");
        assert.ok(open.reached <= base.reached - 0 && open.reached >= base.reached - 1);
        await execute(`UPDATE deals SET status = 'won' WHERE id = ?`, [won.id]);
        const back = (await funnel.runFunnel(admin, { times: false })).stages.find((s: any) => s.key === "deal_won");
        assert.equal(back.reached, base.reached);
        assert.deepEqual(await reconcile.deriveDealEvents(WS1), {}, "re-deriving adds nothing");
    }, 180_000);

    it("deal value is summed per currency, never converted, and meeting details name sources, no-shows and cancellations", async () => {
        const res = await funnel.runFunnel(admin, { times: false });
        const deal = res.stages.find((s: any) => s.key === "deal_won");
        const dealsWon = new Map<string, number>();
        for (const [, ids] of O1.wonDeals) for (const id of ids) {
            const d = dealRows.find((x) => x.id === id)!;
            dealsWon.set(d.currency, (dealsWon.get(d.currency) ?? 0) + (d.value ?? 0));
        }
        for (const v of deal.detail.value) assert.ok(Math.abs(v.total - Math.round(dealsWon.get(v.currency)! * 100) / 100) < 0.011, `${v.currency} total`);
        assert.deepEqual(deal.detail.value.map((v: any) => v.currency).sort(), [...dealsWon.keys()].sort());
        const booked = res.stages.find((s: any) => s.key === "meeting_booked");
        const bySource = (src: string) => new Set(bookingRows.filter((b) => (b.confirmed_at || BOOKED_STATUS.has(b.status)) && b.source === src).map((b) => b.lead_id)).size;
        for (const src of BOOKING_SOURCES) assert.equal(booked.detail.sources[src] ?? 0, bySource(src), `booked by ${src}`);
        assert.equal(booked.detail.canceled, new Set(bookingRows.filter((b) => b.status === "cancelled" && b.cancelled_at).map((b) => b.lead_id)).size);
        assert.equal(res.stages.find((s: any) => s.key === "meeting_held").detail.no_show, new Set(bookingRows.filter((b) => b.outcome === "no_show" && b.outcome_at).map((b) => b.lead_id)).size);
    }, 180_000);

    it("bot versus human: the two groups add up to every stage, and bot-assisted means a bot message or a bot booking", async () => {
        const res = await funnel.runFunnel(admin, { breakdown: "actor", times: false });
        const base = await funnel.runFunnel(admin, { times: false });
        assert.deepEqual(res.breakdown.rows.map((r: any) => r.id).sort(), ["bot", "human"]);
        const isBot = (r: Row) => botLeadIdx.has(Number(r.id.slice(-12))) || (O1.bookedBy.get(r.id)?.has("bot") ?? false);
        const botRows = rows1.filter(isBot);
        const row = (id: string) => res.breakdown.rows.find((r: any) => r.id === id);
        assert.equal(row("bot").leads, botRows.length);
        for (const [k, key] of ALL.entries()) {
            assert.equal(row("bot").stages[key].reached + row("human").stages[key].reached, base.stages[k].reached, `${key} adds up`);
            assert.equal(row("bot").stages[key].reached, botRows.filter((r) => reached(O1, r, key as Key, ALL_EXT)).length, `${key} bot`);
        }
        assert.equal(row("bot").label, "Bot-assisted");
        assert.equal(row("human").label, "Human only");
    }, 180_000);

    it("breakdowns by campaign and lead sheet still add up with the bot and booking stages, and the best group is only called clear when it is", async () => {
        const base = await funnel.runFunnel(admin, { times: false });
        for (const dim of ["campaign", "lead_sheet", "account"] as const) {
            const res = await funnel.runFunnel(admin, { breakdown: dim, times: false });
            for (const [k, key] of ALL.entries()) assert.equal(res.breakdown.rows.reduce((n: number, r: any) => n + r.stages[key].reached, 0), base.stages[k].reached, `${dim}: ${key}`);
        }
        const res = await funnel.runFunnel(admin, { breakdown: "campaign", times: false });
        const best = res.insights.find((i: any) => i.kind === "best_group");
        assert.ok(best, "three campaigns with large samples give a best group");
        const byLabel = Object.fromEntries(res.breakdown.rows.map((r: any) => [r.label, r.stages.replied.step]));
        const top = Object.entries(byLabel).sort((a: any, b: any) => b[1].numerator / b[1].denominator - a[1].numerator / a[1].denominator)[0]!;
        assert.equal(best.label, top[0]);
        assert.equal(best.directional, false);
        assert.equal(typeof best.clear, "boolean");
        const sheet = await funnel.runFunnel(admin, { breakdown: "lead_sheet", times: false });
        assert.ok(sheet.insights.some((i: any) => i.kind === "best_group" && i.dimension === "lead_sheet"));
        const none = await funnel.runFunnel(admin, { times: false });
        assert.equal(none.insights.find((i: any) => i.kind === "best_group"), undefined, "no breakdown, no best group");
        const leak = res.insights.find((i: any) => i.kind === "biggest_leak");
        assert.ok(leak && leak.sample >= 20);
    }, 180_000);

    it("the bot's qualified_book and qualified_handoff transitions become qualified events; a person's earlier mark wins; replays add nothing", async () => {
        const ev = (lead: string, event: string, at: string, ws = WS1) =>
            execute(`INSERT INTO bot_conversation_events (id, workspace_id, lead_id, from_state, to_state, event, created_at) VALUES (UUID(), ?, ?, 'qualifying', 'scheduling', ?, ?)`, [ws, lead, event, new Date(at)]);
        const targets = rows1.filter((r) => r.first_response_date && !qualifiedMarks.includes(r.id)).slice(0, 30);
        try {
            for (const [i, r] of targets.entries()) {
                await ev(r.id, i % 2 ? "qualified_book" : "qualified_handoff", "2026-10-12T09:00:00.000Z");
                if (i < 5) await ev(r.id, "qualified_book", "2026-10-11T09:00:00.000Z"); // an earlier transition: the first one counts
            }
            await ev(targets[0]!.id, "lead_question", "2026-10-01T09:00:00.000Z"); // not a qualification
            await ev(qualifiedMarks[0]!, "qualified_book", "2026-10-13T09:00:00.000Z"); // already marked by a person
            await ev(leadId(2, 3), "qualified_book", "2026-10-13T09:00:00.000Z", WS2); // another workspace
            const got = await reconcile.deriveBotQualified(WS1);
            assert.equal(got.qualified, 30);
            assert.deepEqual(await reconcile.deriveBotQualified(WS1), {});
            const bots = (await query(`SELECT lead_id, occurred_at FROM lead_stage_events WHERE workspace_id = ? AND stage = 'qualified' AND actor_type = 'bot'`, [WS1])) as any[];
            assert.equal(bots.length, 30);
            const first = bots.find((b) => b.lead_id === targets[0]!.id);
            assert.equal(+first.occurred_at, Date.parse("2026-10-11T09:00:00.000Z"), "the first qualifying transition is the time");
            const human = (await query(`SELECT actor_type FROM lead_stage_events WHERE workspace_id = ? AND lead_id = ? AND stage = 'qualified'`, [WS1, qualifiedMarks[0]!])) as any[];
            assert.deepEqual(human.map((h) => h.actor_type), ["human"], "the first writer wins");
            // the other workspace was not touched by WS1's derivation (and its derivation only touches its own)
            assert.equal(Number(((await query(`SELECT COUNT(*) AS c FROM lead_stage_events WHERE workspace_id = ? AND stage = 'qualified'`, [WS2])) as any[])[0].c), 0);
            const all = await reconcile.deriveTableEvents();
            assert.equal(all.qualified ?? 0, 1, "the global pass picks up the one in workspace 2");
            avail.clearAvailabilityCache();
        } finally {
            await execute(`DELETE FROM lead_stage_events WHERE workspace_id IN (?, ?) AND stage = 'qualified' AND actor_type = 'bot'`, [WS1, WS2]);
            await execute(`DELETE FROM bot_conversation_events WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        }
    }, 180_000);

    // ================================================================================== tenancy
    it("tenancy: another workspace's ids are the shared 404, events never cross, and each workspace tracks only its own sources", async () => {
        await assert.rejects(funnel.runFunnel(admin, { scope: { campaign_id: "ecamp-a2" } }), (e: any) => e.status === 404);
        await assert.rejects(funnel.runFunnel(admin, { scope: { lead_sheet_id: "esheet-a2" } }), (e: any) => e.status === 404);
        await assert.rejects(funnel.runFunnel(admin2, { scope: { campaign_id: "ecamp-a1" } }), (e: any) => e.status === 404);
        await assert.rejects(qualify.markQualified(admin2, leadId(1, 5)), (e: any) => e.status === 404);
        await assert.rejects(qualify.markQualified(admin, leadId(2, 5)), (e: any) => e.status === 404);
        await assert.rejects(qualify.markQualified({ ...admin, role: "viewer" }, leadId(1, 5)), (e: any) => e.status === 403);
        await assert.rejects(outreach.listOutreach(admin, { filters: { campaign_id: "ecamp-a2", funnel: { stage: "replied" } }, limit: 1 }), (e: any) => e.status === 404);
        avail.clearAvailabilityCache();
        const w2 = await funnel.runFunnel(admin2, { times: false });
        assert.equal(w2.meta.total_leads, rows2.length);
        assert.deepEqual(w2.stages.filter((s: any) => !s.tracked).map((s: any) => s.key), ["qualified", "meeting_booked", "meeting_held", "deal_won"], "workspace 2 has no booking, deal or qualified source");
        for (const s of w2.stages.filter((x: any) => !x.tracked)) assert.ok(s.reason.length > 10);
        await assert.rejects(outreach.listOutreach(admin2, { filters: { funnel: { stage: "meeting_booked" } }, limit: 1 }), /not tracked yet/);
        // events of workspace 2 exist only for workspace 2 leads
        const foreign = (await query(`SELECT COUNT(*) AS c FROM lead_stage_events e JOIN leads l ON l.id = e.lead_id WHERE e.workspace_id <> l.workspace_id`)) as any[];
        assert.equal(Number(foreign[0].c), 0);
        // a backfill of workspace 2 touches nothing of workspace 1
        const before1 = await countEvents(WS1);
        await backfillAll(WS2, 500, 3);
        assert.equal(await countEvents(WS1), before1);
        // workspace 2 starts tracking meetings the moment it has a meeting type
        await execute(`INSERT INTO meeting_types (id, workspace_id, name, slug, duration_min) VALUES ('00000000-0000-4200-b000-000000000001', ?, 'Call', 'call', 30)`, [WS2]);
        avail.clearAvailabilityCache();
        const after = await funnel.runFunnel(admin2, { times: false });
        const booked = after.stages.find((s: any) => s.key === "meeting_booked");
        assert.equal(booked.tracked, true);
        assert.equal(booked.reached, 0, "tracked and really zero");
        assert.equal(after.stages.find((s: any) => s.key === "deal_won").tracked, false);
        // and the counts of workspace 1 never moved
        assert.equal((await funnel.runFunnel(admin, { times: false })).meta.total_leads, rows1.length);
        const h = await health.eventHealth(WS2);
        assert.ok(h.stages.every((s: any) => s.missing === 0));
    }, 240_000);

    // ================================================================================== timings
    it("prints the query timings at 12,000 leads", async () => {
        avail.clearAvailabilityCache();
        const per = { from: "2026-10-01", to: "2026-10-31", tz: "Europe/Amsterdam" };
        await time("funnel, all time (lead + bot + booking stages, no times)", () => funnel.runFunnel(admin, { times: false }));
        await time("funnel, all time, with medians and tracking-since", () => funnel.runFunnel(admin, {}));
        await time("funnel, October cohort, with medians", () => funnel.runFunnel(admin, per));
        await time("funnel, October cohort, compare previous period", () => funnel.runFunnel(admin, { ...per, compare: "previous_period" }));
        await time("funnel, weekly trend (default 12 weeks)", () => funnel.runFunnel(admin, { trend: "week", times: false }));
        await time("funnel, daily trend over October", () => funnel.runFunnel(admin, { ...per, trend: "day", times: false }));
        await time("funnel, by campaign breakdown", () => funnel.runFunnel(admin, { breakdown: "campaign", times: false }));
        await time("funnel, bot versus human breakdown", () => funnel.runFunnel(admin, { breakdown: "actor", times: false }));
        await time("funnel, everything at once (times, trend, compare, breakdown)", () => funnel.runFunnel(admin, { ...per, trend: "week", compare: "previous_period", breakdown: "campaign" }));
        await time("drill-down list, meeting_booked waiting", () => outreach.listOutreach(admin, { filters: { funnel: { stage: "meeting_booked", state: "waiting" } }, limit: 50 }));
        await time("drill-down counters, replied reached", () => outreach.outreachSummary(admin, { filters: { funnel: { stage: "replied", state: "reached" } } }));
        await time("drill-down counters, deal_won reached", () => outreach.outreachSummary(admin, { filters: { funnel: { stage: "deal_won", state: "reached" } } }));
        await time("reconcile pass over unchanged data (cron)", () => reconcile.runFunnelReconcile(null, { budgetMs: 60_000 }), 3);
        await time("backfill of the whole workspace, nothing new", () => backfillAll(WS1, 1000, 20), 2);
        await time("hook write (one INSERT IGNORE)", async () => events.recordLeadStage({ leadId: leadId(1, 3), stage: "accepted", quality: "bound", source: "backfill" }), 20);
        await time("event health report", () => health.eventHealth(WS1), 3);
        assert.ok(timings.length > 10);
    }, 600_000);
});
