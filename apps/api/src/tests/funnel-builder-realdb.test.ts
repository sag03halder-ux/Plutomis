/**
 * Real-database checks for saved funnels (phase F4): the engine against an independent plain-JS oracle, the drill-down equality,
 * versions that cannot change, tenancy, roles and timings.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (through 55).
 * Seeds 12,000 leads in one workspace (people, companies with headcounts, tags, deals, bookings, bot states and a lead_stage_events
 * log with exact times) and 3,000 in another, then compares every custom funnel number with an oracle written from the rules'
 * meaning, reading the raw tables. Never point it at a real database.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
type Row = Record<string, any>;
const BASE = ["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied"] as const;
const STATES = ["reached", "moved_on", "waiting", "ended"] as const;
const DEAD = new Set(["declined", "failed", "bounced", "withdrawn", "cancelled", "unavailable", "archived", "completed", "ignored"]);

describe.skipIf(!URL_)("Saved funnels on a real database", () => {
    let execute: any, query: any, closePool: any;
    let custom: any, runs: any, saved: any, outreach: any, period: any, funnel: any, avail: any, stats: any, defn: any;

    const WS1 = "ws-fb-1", WS2 = "ws-fb-2";
    const admin = { workspaceId: WS1, userId: "u-fb-admin", role: "admin" };
    const admin2 = { workspaceId: WS1, userId: "u-fb-admin-b", role: "admin" };
    const member = { workspaceId: WS1, userId: "u-fb-member", role: "member" };
    const member2 = { workspaceId: WS1, userId: "u-fb-member-b", role: "member" };
    const viewer = { workspaceId: WS1, userId: "u-fb-viewer", role: "viewer" };
    const owner2 = { workspaceId: WS2, userId: "u-fb-owner2", role: "owner" };
    const N1 = 12_000, N2 = 3_000, HUMANS1 = 8_000;
    const WORKSPACES = [WS1, WS2];

    const leadId = (ws: number, i: number) => `0fb00000-0000-4${ws}00-9000-${String(i).padStart(12, "0")}`;
    const personId = (ws: number, h: number) => `0fb00000-0000-4${ws}00-a000-${String(h).padStart(12, "0")}`;
    const hash = (i: number, salt = 0) => {
        let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
        x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
        return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
    };
    const DAY = 86_400_000;
    const T0 = Date.UTC(2026, 8, 20);
    const SIZES = ["1-10", "11-50 employees", "51-200", "201-500", "501-1,000", "1001-5000", "5,001-10,000", "10,001+", null];
    const INDUSTRIES = ["Software", "Banking", "Retail & 100% Sales", "Health_care", "Media", "Software Consulting", null];

    const leadCols = [
        "id", "workspace_id", "lead_sheet_id", "campaign_id", "person_id", "profile_id", "name", "status", "ignored_previous_status", "email", "industry",
        "created_at", "updated_at", "profile_viewed_date", "sent_date", "accepted_date", "first_message_date", "inmail_sent_date",
        "sent_follow_up_indexes", "email_follow_up_indexes", "last_follow_up_date", "response_date", "first_response_date", "reply_count", "email_reply_count",
    ];

    function makeLead(wsNo: number, ws: string, i: number, humans: number): Row {
        const bucket = i % 3;
        const h = i % humans;
        const created = T0 + i * 60_000 * 3;
        const day = (offset: number) => new Date(T0 + (offset + hash(i, 3) * 20) * DAY);
        const r = hash(i, 1);
        const row: Row = {
            id: leadId(wsNo, i), workspace_id: ws,
            lead_sheet_id: bucket === 0 ? `fb-sheet-a${wsNo}` : bucket === 1 ? `fb-sheet-b${wsNo}` : `fb-sheet-z${wsNo}`,
            campaign_id: bucket === 2 ? `fb-camp-c${wsNo}` : null,
            person_id: i % 40 === 7 ? null : personId(wsNo, h),
            profile_id: `fbp-${wsNo}-${h}`, name: `Lead ${i}`, status: "pending", ignored_previous_status: null,
            email: hash(i, 21) < 0.4 ? `lead${i}@example.com` : hash(i, 22) < 0.1 ? "   " : null,
            industry: INDUSTRIES[Math.floor(hash(i, 23) * 7 * 1.3) % 7] ?? null,
            created_at: new Date(created), updated_at: new Date(created), profile_viewed_date: null, sent_date: null, accepted_date: null,
            first_message_date: null, inmail_sent_date: null, sent_follow_up_indexes: null, email_follow_up_indexes: null,
            last_follow_up_date: null, response_date: null, first_response_date: null, reply_count: 0, email_reply_count: 0,
        };
        const viewed = () => { row.profile_viewed_date = day(0); };
        const sent = () => { row.sent_date = day(2); };
        const accepted = () => { row.accepted_date = day(5); };
        if (r < 0.14) row.status = i % 2 ? "pending" : "initialized";
        else if (r < 0.22) { row.status = "profile_viewed"; viewed(); }
        else if (r < 0.40) { row.status = "connection_sent"; viewed(); sent(); }
        else if (r < 0.44) row.status = "connection_sent";
        else if (r < 0.52) { row.status = "accepted"; viewed(); sent(); accepted(); }
        else if (r < 0.56) row.status = "accepted";
        else if (r < 0.64) { row.status = "messaged"; viewed(); sent(); accepted(); row.first_message_date = day(7); row.sent_follow_up_indexes = "[0]"; row.last_follow_up_date = row.first_message_date; }
        else if (r < 0.68) { row.status = "messaged"; row.sent_follow_up_indexes = "[0,1]"; row.last_follow_up_date = day(9); }
        else if (r < 0.73) { row.status = "replied"; viewed(); sent(); accepted(); row.first_message_date = day(7); row.sent_follow_up_indexes = "[0]"; row.response_date = day(9); row.first_response_date = day(8); row.reply_count = 1 + (i % 3); }
        else if (r < 0.77) { row.status = "replied"; row.response_date = day(9); }
        else if (r < 0.80) { row.status = "completed"; viewed(); sent(); accepted(); row.sent_follow_up_indexes = "[0,1,2]"; row.last_follow_up_date = day(12); }
        else if (r < 0.83) { row.status = "failed"; viewed(); }
        else if (r < 0.85) { row.status = "declined"; viewed(); sent(); }
        else if (r < 0.87) { row.status = "withdrawn"; viewed(); sent(); }
        else if (r < 0.92) {
            row.status = "ignored";
            row.ignored_previous_status = ["pending", "connection_sent", "accepted", "messaged", "replied"][i % 5]!;
            if (i % 5 >= 1) { viewed(); sent(); }
            if (i % 5 >= 2) accepted();
        } else if (r < 0.95) { row.status = "accepted"; viewed(); sent(); accepted(); row.reply_count = 1; row.response_date = day(6); }
        else if (r < 0.97) { row.status = "initialized"; row.inmail_sent_date = day(3); }
        else { row.status = "messaged"; viewed(); sent(); accepted(); row.email_follow_up_indexes = "[0]"; row.last_follow_up_date = day(8); row.email_reply_count = i % 2; }
        return row;
    }

    const insertMany = async (table: string, cols: string[], rows: any[][]) => {
        for (let from = 0; from < rows.length; from += 800) {
            const chunk = rows.slice(from, from + 800);
            await execute(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${chunk.map(() => `(${cols.map(() => "?").join(",")})`).join(",")}`, chunk.flat());
        }
    };

    async function seedBase(ws: string, wsNo: number, n: number, humans: number, extras: boolean) {
        const people: any[][] = [];
        for (let h = 0; h < humans; h++) {
            people.push([personId(wsNo, h), ws, `Person ${h}`, h % 97 === 0 ? 1 : 0, extras && h % 10 < 7 ? `fb-co-${h % 200}` : null, extras && h % 11 === 0 ? `p${h}@example.com` : null]);
        }
        if (extras) {
            await insertMany("companies", ["id", "workspace_id", "name", "size", "industry"], Array.from({ length: 200 }, (_, c) => [`fb-co-${c}`, ws, `Company ${c}`, SIZES[c % 9], INDUSTRIES[(c * 3) % 7] ?? null]));
        }
        await insertMany("people", ["id", "workspace_id", "full_name", "hidden", "company_id", "primary_email"], people);
        const leads: any[][] = [];
        for (let i = 0; i < n; i++) {
            const row = makeLead(wsNo, ws, i, humans);
            leads.push(leadCols.map((c) => row[c]));
        }
        await insertMany("leads", leadCols, leads);
    }

    async function seedExtras() {
        const ws = WS1;
        // tags on people
        await insertMany("tags", ["id", "workspace_id", "name"], [1, 2, 3].map((t) => [`fb-tag-${t}`, ws, `Tag ${t}`]));
        const et: any[][] = [];
        for (let h = 0; h < HUMANS1; h++) {
            if (h % 5 === 0) et.push([ws, "fb-tag-1", "person", personId(1, h)]);
            if (h % 9 === 0) et.push([ws, "fb-tag-2", "person", personId(1, h)]);
            if (h % 13 === 0) et.push([ws, "fb-tag-3", "person", personId(1, h)]);
        }
        await insertMany("entity_tags", ["workspace_id", "tag_id", "object_type", "object_id"], et);
        // CRM pipeline and deals
        await execute(`INSERT INTO pipelines (id, workspace_id, name, is_default) VALUES ('fb-pipe', ?, 'Sales', 1)`, [ws]);
        await insertMany("pipeline_stages", ["id", "workspace_id", "pipeline_id", "name", "sort", "kind"], [
            ["fb-st-open", ws, "fb-pipe", "Lead", 1, "open"], ["fb-st-qual", ws, "fb-pipe", "Qualified", 2, "open"], ["fb-st-won", ws, "fb-pipe", "Won", 3, "won"], ["fb-st-lost", ws, "fb-pipe", "Lost", 4, "lost"],
        ]);
        const deals: any[][] = [];
        const kinds = ["open", "open", "won", "lost", "won"] as const;
        for (let h = 0; h < HUMANS1; h += 6) {
            for (let d = 0; d < (h % 30 === 0 ? 2 : 1); d++) {
                const status = kinds[(h / 6 + d) % 5]!;
                const stage = status === "won" ? "fb-st-won" : status === "lost" ? "fb-st-lost" : (h / 6) % 2 ? "fb-st-open" : "fb-st-qual";
                deals.push([`fb-deal-${h}-${d}`, ws, "fb-pipe", stage, `Deal ${h}`, personId(1, h), status, status === "open" ? null : new Date(T0 + 30 * DAY)]);
            }
        }
        await insertMany("deals", ["id", "workspace_id", "pipeline_id", "stage_id", "title", "person_id", "status", "closed_at"], deals);
        // meeting type, bookings, bot states
        await execute(`INSERT INTO meeting_types (id, workspace_id, name, slug, duration_min) VALUES ('fb-mt-1', ?, 'Intro', 'fb-intro', 30)`, [ws]);
        const bookings: any[][] = [];
        const events: any[][] = [];
        const bstates = ["new_reply", "answering", "qualifying", "objection", "scheduling", "booked", "handed_off", "human_active", "closed_lost", "closed_won", "do_not_contact", "paused"];
        const bot: any[][] = [];
        const statuses = ["pending", "confirmed", "confirmed", "completed", "cancelled", "no_show", "rescheduled", "needs_attention"] as const;
        const dealByPerson = new Map<number, { won: string | null; lost: string | null }>();
        for (const d of deals) {
            const h = Number(String(d[0]).split("-")[2]);
            const cur = dealByPerson.get(h) ?? { won: null, lost: null };
            if (d[6] === "won") cur.won = d[0]; else if (d[6] === "lost") cur.lost = d[0];
            dealByPerson.set(h, cur);
        }
        const ev = (i: number, lead: Row, stage: string, at: Date, quality: string, stepRef: string | null, actor = "system", payload: string | null = null) => {
            events.push([ws, leadId(1, i), lead.person_id, null, lead.lead_sheet_id, null, stage, at, quality, actor, null, stepRef, payload, "backfill", `m:${leadId(1, i)}:${stage}:${quality}:${stepRef ?? ""}`]);
        };
        for (let i = 0; i < N1; i++) {
            const lead = makeLead(1, ws, i, HUMANS1);
            const h = i % HUMANS1;
            // exact base events (times)
            if (lead.sent_date && hash(i, 31) < 0.7) ev(i, lead, "request_sent", lead.sent_date, "exact", null);
            if (lead.accepted_date && hash(i, 32) < 0.7) ev(i, lead, "accepted", lead.accepted_date, "exact", null);
            if (lead.first_response_date && hash(i, 33) < 0.8) ev(i, lead, "replied", lead.first_response_date, "exact", null);
            if (lead.response_date && hash(i, 34) < 0.3) ev(i, lead, "replied", lead.response_date, "bound", null);
            if (hash(i, 35) < 0.06) {
                const base = (lead.first_response_date ?? lead.created_at).getTime();
                ev(i, lead, "qualified", new Date(base + (1 + hash(i, 36) * 4) * DAY), "exact", null, "human", hash(i, 37) < 0.5 ? JSON.stringify({ note: "Interested" }) : null);
            }
            if (i % 5 === 0) {
                const status = statuses[Math.floor(hash(i, 40) * statuses.length)]!;
                const outcome = status === "completed" ? "held" : status === "no_show" ? "no_show" : status === "rescheduled" ? "rescheduled" : "none";
                const source = (["bot", "booking_page", "manual"] as const)[Math.floor(hash(i, 41) * 3)]!;
                const start = new Date(T0 + 40 * DAY + i * 60_000);
                bookings.push([`fb-bk-${i}`, ws, "fb-mt-1", "u-fb-admin", leadId(1, i), lead.person_id, "Attendee", "UTC", start, new Date(start.getTime() + 1_800_000), status, source, `fb-bk-key-${i}`, "meet", `fb-ics-${i}`, outcome]);
                const base = (lead.first_response_date ?? lead.created_at).getTime();
                if (["confirmed", "completed", "no_show", "rescheduled"].includes(status)) ev(i, lead, "meeting_booked", new Date(base + 2 * DAY + hash(i, 42) * DAY), "exact", source);
                if (outcome === "held") ev(i, lead, "meeting_held", new Date(base + 5 * DAY + hash(i, 43) * DAY), "exact", source);
            }
            if (hash(i, 50) < 0.25) bot.push([ws, leadId(1, i), bstates[Math.floor(hash(i, 51) * 12)]]);
            const dp = dealByPerson.get(h);
            if (dp && lead.person_id) {
                if (dp.won && i % 3 === 0) ev(i, lead, "deal_won", new Date(T0 + 30 * DAY + (i % 7) * DAY), "exact", dp.won);
                if (dp.lost && i % 3 === 1) ev(i, lead, "deal_won", new Date(T0 + 30 * DAY), "exact", dp.lost);
            }
        }
        await insertMany("bookings", ["id", "workspace_id", "meeting_type_id", "host_user_id", "lead_id", "person_id", "attendee_name", "attendee_timezone", "starts_at", "ends_at", "status", "source", "idempotency_key", "location_kind", "ics_uid", "outcome"], bookings);
        await insertMany("bot_conversation_state", ["workspace_id", "lead_id", "state"], bot);
        await insertMany("lead_stage_events", ["workspace_id", "lead_id", "person_id", "campaign_id", "lead_sheet_id", "account_id", "stage", "occurred_at", "quality", "actor_type", "actor_id", "step_ref", "payload_json", "source", "idempotency_key"], events);
    }

    // ------------------------------------------------------------------------------------------------ the oracle
    type Facts = {
        row: Row; person: Row | null; company: Row | null; tags: Set<string>; deals: Row[]; bookings: Row[]; bot: string[]; ev: Row[];
        direct: boolean[]; ext: { qualified: boolean; booked: boolean; held: boolean; deal: boolean; botBooked: boolean }; exact: Record<string, number>;
    };
    let facts1: Facts[] = [];
    const CAMPAIGN_SHEETS: Record<string, string | null> = { "fb-camp-a1": "fb-sheet-a1", "fb-camp-b1": "fb-sheet-b1", "fb-camp-c1": null };
    let TRACKED = new Set<string>();

    const STATUS_REACHES: Record<string, number> = { profile_viewed: 1, connection_sent: 2, accepted: 3, sending_message: 3, messaged: 4, replied: 5 };
    const hasIdx = (s: unknown) => typeof s === "string" && /[0-9]/.test(s);
    const eff = (r: Row) => (r.status === "ignored" ? r.ignored_previous_status ?? "pending" : r.status ?? "pending");
    function directFlags(r: Row): boolean[] {
        const s = eff(r);
        const by = (k: number) => STATUS_REACHES[s] === k;
        return [
            true,
            !!r.profile_viewed_date || by(1),
            !!r.sent_date || by(2),
            !!r.accepted_date || by(3),
            !!r.first_message_date || !!r.inmail_sent_date || hasIdx(r.sent_follow_up_indexes) || hasIdx(r.email_follow_up_indexes) || by(4),
            !!r.first_response_date || !!r.response_date || Number(r.reply_count) > 0 || Number(r.email_reply_count) > 0 || by(5),
        ];
    }
    const recorded = (r: Row, k: number) => [!!r.created_at, !!r.profile_viewed_date, !!r.sent_date, !!r.accepted_date, !!r.first_message_date || !!r.inmail_sent_date, !!r.first_response_date][k]!;

    async function loadFacts(ws: string): Promise<Facts[]> {
        const [leads, people, companies, tags, deals, bookings, bots, events] = await Promise.all([
            query(`SELECT * FROM leads WHERE workspace_id = ?`, [ws]),
            query(`SELECT * FROM people WHERE workspace_id = ?`, [ws]),
            query(`SELECT * FROM companies WHERE workspace_id = ?`, [ws]),
            query(`SELECT * FROM entity_tags WHERE workspace_id = ? AND object_type = 'person'`, [ws]),
            query(`SELECT * FROM deals WHERE workspace_id = ?`, [ws]),
            query(`SELECT * FROM bookings WHERE workspace_id = ?`, [ws]),
            query(`SELECT * FROM bot_conversation_state WHERE workspace_id = ?`, [ws]),
            query(`SELECT * FROM lead_stage_events WHERE workspace_id = ?`, [ws]),
        ]) as Row[][];
        const by = <T,>(rows: Row[], key: string, f: (r: Row) => T) => { const m = new Map<string, T[]>(); for (const r of rows) { const k = r[key]; if (k == null) continue; (m.get(k) ?? m.set(k, []).get(k)!).push(f(r)); } return m; };
        const peopleById = new Map(people.map((p) => [p.id, p]));
        const companyById = new Map(companies.map((c) => [c.id, c]));
        const tagsBy = by(tags, "object_id", (r) => r.tag_id);
        const dealsBy = by(deals, "person_id", (r) => r);
        const bookingsBy = by(bookings, "lead_id", (r) => r);
        const botBy = by(bots, "lead_id", (r) => r.state);
        const evBy = by(events, "lead_id", (r) => r);
        const dealStatus = new Map(deals.map((d) => [d.id, d.status]));
        return leads.map((row) => {
            const person = row.person_id ? peopleById.get(row.person_id) ?? null : null;
            const ev = evBy.get(row.id) ?? [];
            const has = (stage: string, f: (e: Row) => boolean = () => true) => ev.some((e) => e.stage === stage && f(e));
            const exact: Record<string, number> = {};
            for (const e of ev) {
                if (e.quality !== "exact") continue;
                if (e.stage === "deal_won" && dealStatus.get(e.step_ref) !== "won") continue;
                const t = new Date(e.occurred_at).getTime();
                if (exact[e.stage] === undefined || t < exact[e.stage]!) exact[e.stage] = t;
            }
            return {
                row, person, company: person?.company_id ? companyById.get(person.company_id) ?? null : null,
                tags: new Set(person ? tagsBy.get(person.id) ?? [] : []), deals: person ? dealsBy.get(person.id) ?? [] : [],
                bookings: bookingsBy.get(row.id) ?? [], bot: botBy.get(row.id) ?? [], ev, direct: directFlags(row),
                ext: {
                    qualified: has("qualified"),
                    booked: has("meeting_booked") || has("meeting_held"),
                    held: has("meeting_held"),
                    deal: has("deal_won", (e) => dealStatus.get(e.step_ref) === "won"),
                    botBooked: has("meeting_booked", (e) => e.step_ref === "bot"),
                },
                exact,
            };
        });
    }

    const baseIndex = (s: string) => (BASE as readonly string[]).indexOf(s);
    function reachedStage(F: Facts, stage: string): boolean {
        const k = baseIndex(stage);
        if (k >= 0) {
            if (k === 0) return true;
            return F.direct.slice(k).some(Boolean) || (TRACKED.has("qualified") && F.ext.qualified) || (TRACKED.has("meeting_booked") && F.ext.botBooked);
        }
        return { qualified: F.ext.qualified, meeting_booked: F.ext.booked, meeting_held: F.ext.held, deal_won: F.ext.deal }[stage as "qualified"]!;
    }
    const available = (stage: string | undefined) => !stage || baseIndex(stage) >= 0 || TRACKED.has(stage);
    function stageTime(F: Facts, stage: string): number | null {
        const r = F.row;
        const t = (d: any) => (d ? new Date(d).getTime() : null);
        switch (stage) {
            case "added": return t(r.created_at ?? r.assigned_at);
            case "profile_viewed": return t(r.profile_viewed_date);
            case "request_sent": return t(r.sent_date);
            case "accepted": return t(r.accepted_date);
            case "first_message": return t(r.first_message_date ?? r.inmail_sent_date);
            case "replied": return t(r.first_response_date);
            default: return F.exact[stage] ?? null;
        }
    }
    const normSize = (s: string | null) => (s == null ? null : s.trim().toLowerCase().replace(/ employees/g, "").replace(/,/g, "").replace(/–/g, "-"));

    function ruleOk(F: Facts, rule: Row, stage: string | undefined, prev: string | undefined): boolean {
        const r = F.row;
        const ci = (a: string | null | undefined, b: string) => a != null && a.toLowerCase() === b.toLowerCase();
        const has = (a: string | null | undefined, frag: string) => a != null && a.toLowerCase().includes(frag.toLowerCase());
        const raw = ((): boolean => {
            switch (rule.type) {
                case "lead_status": return rule.values.includes(r.status ?? "pending");
                case "connection_state": {
                    const requested = F.direct.slice(2).some(Boolean), connected = F.direct.slice(3).some(Boolean);
                    return rule.value === "connected" ? connected : rule.value === "request_pending" ? requested && !connected : !requested;
                }
                case "replied": return rule.value ? F.direct[5]! : !F.direct[5]!;
                case "email_present": {
                    const e = !!(r.email && r.email.trim()) || !!(F.person?.primary_email && F.person.primary_email.trim());
                    return rule.value ? e : !e;
                }
                case "company_size": return F.company ? rule.values.includes(normSize(F.company.size) ?? "\u0000") : false;
                case "industry":
                    return rule.values.some((v: string) => (rule.op === "contains" ? has(r.industry, v) || has(F.company?.industry, v) : ci(r.industry, v) || ci(F.company?.industry, v)));
                case "campaign":
                    return rule.ids.some((cid: string) => { const sheet = CAMPAIGN_SHEETS[cid]; return sheet ? r.lead_sheet_id === sheet : r.campaign_id === cid; });
                case "lead_sheet": return rule.ids.includes(r.lead_sheet_id);
                case "tag": return rule.ids.some((t: string) => F.tags.has(t));
                case "deal_stage": return F.deals.some((d) => rule.ids.includes(d.stage_id));
                case "deal_status": return F.deals.some((d) => rule.values.includes(d.status));
                case "booking_status": return F.bookings.some((b) => rule.values.includes(b.status));
                case "booking_outcome": return F.bookings.some((b) => rule.values.includes(b.outcome));
                case "bot_state": return F.bot.some((s) => rule.values.includes(s));
                case "within_days_of_previous": {
                    const a = prev ? stageTime(F, prev) : null, b = stage ? stageTime(F, stage) : null;
                    if (a === null || b === null) return false;
                    const secs = Math.trunc((b - a) / 1000);
                    return rule.op === "within" ? secs >= 0 && secs <= rule.days * 86_400 : secs > rule.days * 86_400;
                }
            }
            throw new Error(`rule ${rule.type}`);
        })();
        return rule.negate ? !raw : raw;
    }
    function passes(F: Facts, def: any, i: number): boolean {
        const step = def.steps[i];
        if (step.stage && !reachedStage(F, step.stage)) return false;
        if (step.rules.length === 0) return true;
        const prev = i > 0 ? def.steps[i - 1].stage : undefined;
        const results = step.rules.map((rl: Row) => ruleOk(F, rl, step.stage, prev));
        return step.match === "any" ? results.some(Boolean) : results.every(Boolean);
    }
    /** indexes (in the definition) of the steps that are tracked */
    const availIdx = (def: any) => def.steps.map((s: any, i: number) => (available(s.stage) ? i : -1)).filter((i: number) => i >= 0) as number[];
    function chain(F: Facts, def: any, k: number): boolean {
        for (const i of availIdx(def)) {
            if (i > k) break;
            if (!passes(F, def, i)) return false;
        }
        return true;
    }
    const dead = (r: Row) => DEAD.has(r.status ?? "pending");
    function inState(F: Facts, def: any, k: number, state: string): boolean {
        if (!chain(F, def, k)) return false;
        if (state === "reached") return true;
        const idx = availIdx(def);
        const next = idx[idx.indexOf(k) + 1];
        const moved = next !== undefined && chain(F, def, next);
        if (state === "moved_on") return moved;
        return !moved && (state === "ended" ? dead(F.row) : !dead(F.row));
    }
    const peopleCount = (fs: Facts[]) => new Set(fs.map((f) => f.row.person_id ?? `lead:${f.row.id}`)).size;

    type Sel = { campaign?: string; sheet?: string; per?: { from: string; to: string; tz: string; anchor?: string } };
    const contacted = (r: Row) => {
        const a = r.sent_date as Date | null, b = r.inmail_sent_date as Date | null;
        return a && b ? new Date(Math.min(+a, +b)) : a ?? b;
    };
    const anchorOf = (r: Row, anchor: string) => (anchor === "added_in_period" ? r.created_at ?? r.assigned_at ?? null : contacted(r));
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
    const selected = (ctx: any, sel: Sel) => facts1.filter((f) => inScope(f.row, sel) && (ctx.role !== "member" || !f.person?.hidden));
    const toInput = (sel: Sel) => ({
        scope: { ...(sel.campaign ? { campaign_id: sel.campaign } : {}), ...(sel.sheet ? { lead_sheet_id: sel.sheet } : {}) },
        ...(sel.per ? { from: sel.per.from, to: sel.per.to, tz: sel.per.tz, anchor: sel.per.anchor ?? "contacted_in_period" } : {}),
    });

    function assertEqualsOracle(res: any, def: any, fs: Facts[], label: string) {
        const idx = availIdx(def);
        assert.equal(res.meta.total_leads, fs.length, `${label}: cohort`);
        const stages = res.stages.filter((s: any) => s.tracked);
        assert.deepEqual(stages.map((s: any) => s.index), idx, `${label}: available steps`);
        assert.deepEqual(res.stages.filter((s: any) => !s.tracked).map((s: any) => s.index), def.steps.map((_: any, i: number) => i).filter((i: number) => !idx.includes(i)), `${label}: unavailable steps`);
        assert.deepEqual(res.stages.map((s: any) => s.index), def.steps.map((_: any, i: number) => i), `${label}: definition order`);
        const ign = (f: Facts) => f.row.status === "ignored";
        stages.forEach((s: any, p: number) => {
            const k = idx[p]!;
            const step = def.steps[k];
            const inChain = fs.filter((f) => chain(f, def, k));
            const stageIdx = step.stage ? baseIndex(step.stage) : -2;
            const own = (f: Facts) => (!step.stage || step.stage === "added" ? true : stageIdx >= 0 ? f.direct[stageIdx]! : reachedStage(f, step.stage));
            const rec = (f: Facts) => (!step.stage ? true : stageIdx >= 0 ? recorded(f.row, stageIdx) : reachedStage(f, step.stage));
            const nextK = idx[p + 1];
            const want = {
                reached: inChain.length,
                people: peopleCount(inChain),
                implied: step.stage && step.stage !== "added" ? inChain.filter((f) => !own(f)).length : 0,
                inferred: inChain.filter((f) => !rec(f)).length,
                waiting: fs.filter((f) => inState(f, def, k, "waiting")).length,
                ended: fs.filter((f) => inState(f, def, k, "ended")).length,
                moved_on: nextK === undefined ? null : fs.filter((f) => inState(f, def, k, "moved_on")).length,
                ignored_excluded: fs.filter((f) => ign(f) && !chain(f, def, k)).length,
            };
            assert.deepEqual(
                { reached: s.reached, people: s.people, implied: s.implied, inferred: s.inferred, waiting: s.waiting, ended: s.ended, moved_on: s.moved_on, ignored_excluded: s.ignored_excluded },
                want, `${label}: step ${k} (${s.label})`,
            );
            assert.equal((s.moved_on ?? 0) + s.waiting + s.ended, s.reached, `${label}: step ${k} split adds up`);
            assert.equal(s.parent, p === 0 ? null : `step_${idx[p - 1]}`);
            // denominators: ignored leads that never reached a step are left out of its conversion
            const prevChain = p === 0 ? fs : fs.filter((f) => chain(f, def, idx[p - 1]!));
            const stopped = prevChain.filter((f) => ign(f) && !chain(f, def, k)).length;
            assert.equal(s.step.denominator, prevChain.length - stopped, `${label}: step ${k} denominator`);
            assert.equal(s.step.numerator, inChain.length);
            assert.equal(s.overall.denominator, fs.length - want.ignored_excluded);
            // time between two built-in stages from exact events of the leads that passed the step
            const prevStage = p > 0 ? def.steps[idx[p - 1]!].stage : undefined;
            if (step.stage && prevStage && prevStage !== step.stage && p > 0) {
                const secs: number[] = [];
                for (const f of inChain) {
                    const a = f.exact[prevStage], b = f.exact[step.stage];
                    if (a !== undefined && b !== undefined && b - a >= 0) secs.push((b - a) / 1000);
                }
                const sum = stats.summarizeDurations(secs);
                assert.ok(s.time_from_parent, `${label}: step ${k} has a time block`);
                assert.equal(s.time_from_parent.n, sum.n, `${label}: step ${k} time n`);
                if (sum.median_seconds === null) assert.equal(s.time_from_parent.median_seconds, null);
                else assert.ok(Math.abs(s.time_from_parent.median_seconds - sum.median_seconds) < 1e-6 && Math.abs(s.time_from_parent.p75_seconds - sum.p75_seconds!) < 1e-6, `${label}: step ${k} median`);
                assert.equal(s.time_from_parent.coverage.of, inChain.length);
            } else assert.equal(s.time_from_parent, undefined, `${label}: step ${k} has no time block`);
        });
        assert.equal(res.meta.excluded.ignored, fs.filter(ign).length);
    }

    // ------------------------------------------------------------------------------------------------ definitions
    const S = { c: "fb-camp-c1", ca: "fb-camp-a1", sa: "fb-sheet-a1", sb: "fb-sheet-b1" };
    const DEFS: Record<string, any> = {
        builtin_like: { steps: [{ stage: "added" }, { stage: "profile_viewed" }, { stage: "request_sent" }, { stage: "accepted" }, { stage: "first_message" }, { stage: "replied" }] },
        rules_only: {
            steps: [
                { label: "Real contacts", match: "all", rules: [{ type: "lead_status", values: ["failed", "bounced", "cancelled"], negate: true }, { type: "email_present", value: true }] },
                { label: "Software or banking", match: "any", rules: [{ type: "industry", op: "is_one_of", values: ["software", "BANKING"] }, { type: "industry", op: "contains", values: ["consult"] }] },
                { label: "Waiting for an answer", match: "all", rules: [{ type: "connection_state", value: "request_pending" }] },
            ],
        },
        mixed: {
            steps: [
                { stage: "added", rules: [{ type: "industry", op: "contains", values: ["100%"] }, { type: "tag", ids: ["fb-tag-1", "fb-tag-2"] }], match: "any" },
                { stage: "accepted", rules: [{ type: "company_size", values: ["11-50", "51-200", "501-1000", "10001+"] }] },
                { label: "In conversation", match: "any", rules: [{ type: "bot_state", values: ["qualifying", "scheduling", "booked"] }, { type: "replied", value: true }, { type: "booking_status", values: ["confirmed"] }] },
                { stage: "meeting_booked", rules: [{ type: "booking_outcome", values: ["none", "held"] }] },
                { stage: "meeting_held" },
                { stage: "deal_won", rules: [{ type: "deal_status", values: ["won"] }, { type: "deal_stage", ids: ["fb-st-won"] }] },
            ],
        },
        timing: {
            steps: [
                { stage: "request_sent" },
                { stage: "accepted", rules: [{ type: "within_days_of_previous", op: "within", days: 6 }] },
                { stage: "replied", rules: [{ type: "within_days_of_previous", op: "after", days: 1 }] },
                { stage: "qualified" },
                { stage: "meeting_booked", rules: [{ type: "within_days_of_previous", op: "within", days: 30 }, { type: "booking_status", values: ["cancelled", "pending"], negate: true }] },
            ],
        },
        scoped_rules: {
            steps: [
                { stage: "added", rules: [{ type: "campaign", ids: [S.ca, S.c] }, { type: "lead_sheet", ids: [S.sa, S.sb, "fb-sheet-z1"], negate: false }], match: "any" },
                { stage: "request_sent", rules: [{ type: "lead_status", values: ["ignored"], negate: true }] },
                { stage: "qualified" },
            ],
        },
    };
    const PARSED: Record<string, any> = {};
    const SAVED: Record<string, string> = {};

    const BERLIN = { from: "2026-10-01", to: "2026-10-31", tz: "Europe/Berlin" };
    const LA = { from: "2026-10-05", to: "2026-11-02", tz: "America/Los_Angeles", anchor: "added_in_period" };
    const AMSTERDAM_DST = { from: "2026-10-20", to: "2026-10-30", tz: "Europe/Amsterdam" };
    const SELECTIONS: Array<[string, Sel]> = [
        ["workspace, all time", {}],
        ["workspace, Berlin October contacted", { per: BERLIN }],
        ["campaign A, LA added", { campaign: S.ca, per: LA }],
        ["campaign C (no sheet), Amsterdam across the clock change", { campaign: S.c, per: AMSTERDAM_DST }],
        ["sheet b all time", { sheet: S.sb }],
    ];

    const time = async (fn: () => Promise<unknown>, runsN = 5) => {
        const t: number[] = [];
        for (let i = 0; i < runsN; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
        t.sort((a, b) => a - b);
        return { median: Math.round(t[Math.floor(t.length / 2)]!), max: Math.round(t[t.length - 1]!) };
    };

    async function cleanup() {
        const mark = WORKSPACES.map(() => "?").join(",");
        for (const t of ["funnel_versions", "funnel_settings", "funnels", "lead_stage_events", "bot_conversation_state", "bookings", "meeting_types", "deals", "pipeline_stages", "pipelines", "entity_tags", "tags", "search_index", "leads", "person_identifiers", "company_identifiers", "people", "companies", "campaigns", "lead_sheets", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, WORKSPACES);
        }
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, WORKSPACES);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query } = (await import("@plutomis/db")) as any);
        closePool = ((await import("@plutomis/db")) as any).closePool;
        custom = await import("../services/funnel/custom-funnel.service.js");
        runs = await import("../services/funnel/funnel-runs.js");
        saved = await import("../services/funnel/saved.service.js");
        outreach = await import("../services/crm/outreach.service.js");
        period = await import("../services/funnel/period.js");
        funnel = await import("../services/funnel/funnel.service.js");
        avail = await import("../services/funnel/availability.js");
        stats = await import("../services/funnel/stats.js");
        defn = await import("../services/funnel/definition.js");
        if (!process.env.FUNNEL_REUSE_SEED) {
            await cleanup();
            for (const [id, owner] of [[WS1, "u-fb-admin"], [WS2, "u-fb-owner2"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
            for (const [ws, u, role] of [[WS1, "u-fb-admin", "admin"], [WS1, "u-fb-admin-b", "admin"], [WS1, "u-fb-member", "member"], [WS1, "u-fb-member-b", "member"], [WS1, "u-fb-viewer", "viewer"], [WS2, "u-fb-owner2", "owner"]]) {
                await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
            }
            for (const [no, ws] of [[1, WS1], [2, WS2]] as const) {
                for (const s of [`fb-sheet-a${no}`, `fb-sheet-b${no}`, `fb-sheet-z${no}`]) await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, ?)`, [s, ws, s]);
                await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, created_at) VALUES (?, ?, ?, ?, NOW(3)), (?, ?, ?, ?, NOW(3)), (?, ?, ?, NULL, NOW(3))`, [
                    `fb-camp-a${no}`, "Campaign A", ws, `fb-sheet-a${no}`, `fb-camp-b${no}`, "Campaign B", ws, `fb-sheet-b${no}`, `fb-camp-c${no}`, "Campaign C", ws,
                ]);
            }
            await seedBase(WS1, 1, N1, HUMANS1, true);
            await seedExtras();
            await seedBase(WS2, 2, N2, 2_000, false);
        }
        avail.clearAvailabilityCache();
        facts1 = await loadFacts(WS1);
        TRACKED = new Set((await avail.getAvailability(WS1)).tracked);
        for (const [name, raw] of Object.entries(DEFS)) PARSED[name] = defn.definitionSchema.parse(raw);
        // shared funnels (created by an admin) for the drill-down tests; reused when the seed is
        const existing = await saved.listFunnels(admin, { scope: "shared" });
        for (const [name, def] of Object.entries(PARSED)) {
            const hit = existing.funnels.find((f: any) => f.name === `T ${name}`);
            SAVED[name] = hit ? hit.id : (await saved.createFunnel(admin, { name: `T ${name}`, definition: def, visibility: "workspace" })).id;
        }
    }, 300_000);

    afterAll(async () => {
        if (!process.env.FUNNEL_KEEP_DATA) await cleanup();
        await closePool?.();
    });

    it("the seed exercises the hard cases and the workspace tracks every event stage", () => {
        assert.deepEqual([...TRACKED].sort(), ["deal_won", "meeting_booked", "meeting_held", "qualified"]);
        const has = (f: (x: Facts) => boolean) => facts1.some(f);
        assert.ok(has((f) => f.ext.qualified && !f.direct[5]), "qualified without a reply row");
        assert.ok(has((f) => f.ext.botBooked && !f.direct[5]), "bot booking without a reply row");
        assert.ok(has((f) => f.bookings.some((b) => b.status === "cancelled")) && has((f) => f.bookings.some((b) => b.outcome === "held")));
        assert.ok(has((f) => f.deals.some((d) => d.status === "won")) && has((f) => f.ext.deal));
        assert.ok(has((f) => f.row.status === "ignored") && has((f) => !!f.person?.hidden) && has((f) => f.row.person_id === null));
        assert.ok(has((f) => (f.row.industry ?? "").includes("100%")) && has((f) => (f.row.industry ?? "").includes("_")));
        assert.ok(has((f) => f.ev.some((e) => e.quality === "bound")), "bound events exist and must not count for times");
        assert.ok(has((f) => f.company && normSize(f.company.size) === "1001-5000"));
    });

    for (const ctxName of ["admin", "member"] as const) {
        for (const [defName] of Object.entries(DEFS)) {
            for (const [selName, sel] of SELECTIONS) {
                it(`${ctxName}: ${defName} equals the oracle (${selName})`, async () => {
                    const ctx = ctxName === "admin" ? admin : member;
                    const res = await runs.runSavedFunnel(ctx, SAVED[defName], toInput(sel));
                    assertEqualsOracle(res, PARSED[defName], selected(ctx, sel), `${ctxName} ${defName} ${selName}`);
                }, 60_000);
            }
        }
    }

    it("a funnel of built-in stages gives the same numbers as the built-in funnel", async () => {
        for (const sel of [{}, { per: BERLIN }, { campaign: S.ca }] as Sel[]) {
            const a = await funnel.runFunnel(admin, { ...toInput(sel), times: false });
            const b = await runs.runSavedFunnel(admin, SAVED.builtin_like, { ...toInput(sel), times: false });
            for (const key of BASE) {
                const x = a.stages.find((s: any) => s.key === key);
                const y = b.stages.find((s: any) => s.stage === key);
                // the last step of this funnel has nothing after it, while the built-in Replied moves on to the event stages: compare its split only for the others
                const last = key === "replied";
                assert.deepEqual(
                    { reached: y.reached, people: y.people, implied: y.implied, inferred: y.inferred, ...(last ? {} : { waiting: y.waiting, ended: y.ended, moved_on: y.moved_on }), step: y.step.numerator, den: y.step.denominator },
                    { reached: x.reached, people: x.people, implied: x.implied, inferred: x.inferred, ...(last ? {} : { waiting: x.waiting, ended: x.ended, moved_on: x.moved_on }), step: x.step ? x.step.numerator : y.step.numerator, den: x.step ? x.step.denominator : y.step.denominator },
                    `${key} equals the built-in funnel`,
                );
            }
            assert.equal(a.meta.total_leads, b.meta.total_leads);
        }
    });

    it("compare with the previous period matches the oracle for both periods", async () => {
        const per = BERLIN;
        const res = await runs.runSavedFunnel(admin, SAVED.mixed, { ...toInput({ per }), compare: "previous_period" });
        const prev = period.previousPeriod(per.from, per.to);
        assert.deepEqual(res.meta.previous && { from: res.meta.previous.from, to: res.meta.previous.to }, prev);
        const fs = selected(admin, { per: { ...prev, tz: per.tz } });
        assert.equal(res.meta.previous.total_leads, fs.length);
        const idx = availIdx(PARSED.mixed);
        for (const s of res.stages.filter((x: any) => x.tracked)) {
            assert.equal(s.previous.reached, fs.filter((f) => chain(f, PARSED.mixed, s.index)).length, `previous reached of step ${s.index}`);
            assert.equal(s.previous.comparable, !!(s.step.denominator >= 20 && s.previous.step.denominator >= 20 && s.step.rate !== null && s.previous.step.rate !== null));
            assert.ok(idx.includes(s.index));
        }
    });

    it("breakdowns add up to the funnel and name the right rows", async () => {
        const base = await runs.runSavedFunnel(admin, SAVED.mixed, {});
        for (const dim of ["campaign", "lead_sheet", "account", "actor"] as const) {
            const res = await runs.runSavedFunnel(admin, SAVED.mixed, { breakdown: dim });
            assert.equal(res.breakdown.dimension, dim);
            assert.equal(res.breakdown.rows.reduce((n: number, r: any) => n + r.leads, 0), base.meta.total_leads, `${dim}: leads add up`);
            for (const s of base.stages.filter((x: any) => x.tracked)) {
                const sum = res.breakdown.rows.reduce((n: number, r: any) => n + r.stages[s.key].reached, 0);
                assert.equal(sum, s.reached, `${dim}: ${s.key} adds up`);
            }
        }
        const byCampaign = await runs.runSavedFunnel(admin, SAVED.mixed, { breakdown: "campaign" });
        const a = byCampaign.breakdown.rows.find((r: any) => r.id === S.ca);
        const fsA = selected(admin, { campaign: S.ca });
        assert.equal(a.leads, fsA.length);
        for (const s of byCampaign.stages.filter((x: any) => x.tracked)) assert.equal(a.stages[s.key].reached, fsA.filter((f) => chain(f, PARSED.mixed, s.index)).length);
    });

    it("drill-down equality: the Outreach list and counters give the funnel's numbers for every step and state", async () => {
        const matrix: Array<[any, Sel, string]> = [
            [admin, {}, "mixed"],
            [member, { campaign: S.ca, per: BERLIN }, "mixed"],
            [admin, { sheet: S.sb, per: LA }, "timing"],
            [admin, { campaign: S.c, per: AMSTERDAM_DST }, "rules_only"],
            [member, {}, "scoped_rules"],
        ];
        for (const [ctx, sel, name] of matrix) {
            const res = await runs.runSavedFunnel(ctx, SAVED[name], toInput(sel));
            const fs = selected(ctx, sel);
            const def = PARSED[name];
            for (const s of res.stages.filter((x: any) => x.tracked)) {
                for (const state of STATES) {
                    if (state === "moved_on" && s.moved_on === null) continue;
                    const want = state === "reached" ? s.reached : state === "moved_on" ? s.moved_on : state === "waiting" ? s.waiting : s.ended;
                    const filters = {
                        ...(sel.campaign ? { campaign_id: sel.campaign } : {}),
                        ...(sel.sheet ? { lead_sheet_ids: [sel.sheet] } : {}),
                        funnel: { funnel_id: SAVED[name], step: s.index, state, ...(sel.per ? { from: sel.per.from, to: sel.per.to, tz: sel.per.tz, anchor: sel.per.anchor ?? "contacted_in_period" } : {}) },
                    };
                    const list = await outreach.listOutreach(ctx, { filters, limit: 1 });
                    const summary = await outreach.outreachSummary(ctx, { filters });
                    const label = `${ctx.role} ${name} step ${s.index}/${state}`;
                    assert.equal(summary.totals.leads, want, `${label}: counters total = funnel`);
                    assert.equal(list.total, peopleCount(fs.filter((f) => inState(f, def, s.index, state))), `${label}: list total = people`);
                    if (state === "reached") assert.equal(list.total, s.people, `${label}: list total = funnel people`);
                }
            }
        }
    }, 600_000);

    it("the drill-down refuses what it cannot answer, and answers the shared 404 for funnels the caller cannot see", async () => {
        const bad = (ctx: any, funnelFilter: any) => outreach.listOutreach(ctx, { filters: { funnel: funnelFilter }, limit: 1 });
        await assert.rejects(bad(admin, { funnel_id: SAVED.mixed }), /Name the step/);
        await assert.rejects(bad(admin, { funnel_id: SAVED.mixed, step: 2, stage: "replied" }), /not both/);
        await assert.rejects(bad(admin, { funnel_id: SAVED.mixed, step: 99 }), /no such step/);
        await assert.rejects(bad(admin, { funnel_id: SAVED.mixed, step: 5, state: "moved_on" }), /Nothing after/);
        await assert.rejects(bad(admin, { funnel_id: SAVED.mixed, step: 0, state: "bogus" }), /state must be/);
        for (const ctx of [owner2, { ...owner2, workspaceId: WS2 }]) await assert.rejects(bad(ctx, { funnel_id: SAVED.mixed, step: 0 }), (e: any) => e.status === 404);
        await assert.rejects(bad(admin, { funnel_id: "no-such-funnel", step: 0 }), (e: any) => e.status === 404);
        const priv = await saved.createFunnel(member, { name: "Private drill", definition: PARSED.timing });
        await assert.rejects(bad(admin, { funnel_id: priv.id, step: 0 }), (e: any) => e.status === 404);
        await bad(member, { funnel_id: priv.id, step: 0 });
    });

    it("a step the workspace does not track is listed as not tracked, never zero (a workspace with no event sources)", async () => {
        const f = await saved.createFunnel(owner2, { name: "W2 funnel", definition: PARSED.mixed.steps ? defn.definitionSchema.parse({ steps: [{ stage: "request_sent" }, { stage: "replied" }, { stage: "meeting_booked" }, { stage: "qualified" }] }) : null });
        const res = await runs.runSavedFunnel(owner2, f.id, {});
        assert.deepEqual(res.stages.map((s: any) => s.tracked), [true, true, false, false]);
        for (const s of res.stages.filter((x: any) => !x.tracked)) { assert.ok(s.reason.length > 10); assert.equal((s as any).reached, undefined); }
        assert.equal(res.stages[1].moved_on, null, "nothing after the last tracked step is known");
        assert.equal(res.meta.unavailable_steps, 2);
        await assert.rejects(outreach.listOutreach(owner2, { filters: { funnel: { funnel_id: f.id, step: 2 } }, limit: 1 }), /not tracked yet/);
        const oracleRows = await query(`SELECT COUNT(*) AS c FROM leads WHERE workspace_id = ?`, [WS2]);
        assert.equal(res.meta.total_leads, Number(oracleRows[0].c));
    });

    it("tenancy: another workspace's funnels, campaigns, tags and stages are the shared 404 and nothing crosses", async () => {
        const nf = (e: any) => e.status === 404;
        await assert.rejects(saved.getFunnel(owner2, SAVED.mixed), nf);
        await assert.rejects(runs.runSavedFunnel(owner2, SAVED.mixed, {}), nf);
        await assert.rejects(saved.updateFunnel(owner2, SAVED.mixed, { version: 1, name: "hijack" }), nf);
        await assert.rejects(saved.duplicateFunnel(owner2, SAVED.mixed), nf);
        await assert.rejects(saved.setArchived(owner2, SAVED.mixed, true), nf);
        await assert.rejects(saved.listVersions(owner2, SAVED.mixed), nf);
        await assert.rejects(saved.exportFunnel(owner2, SAVED.mixed), nf);
        await assert.rejects(saved.getFunnel(admin, "no-such-id"), nf);
        await assert.rejects(saved.getFunnel(admin, "x'; DROP TABLE funnels; --"), nf);
        const ws1Funnels = (await saved.listFunnels(owner2)).funnels;
        assert.ok(ws1Funnels.every((f: any) => !Object.values(SAVED).includes(f.id)));
        // ids of the other workspace inside a draft or saved definition
        const draft = (rule: any, scope: any = {}) => defn.definitionSchema.parse({ steps: [{ stage: "added", rules: [rule] }, { stage: "replied" }], scope });
        await assert.rejects(runs.previewDraft(owner2, draft({ type: "tag", ids: ["fb-tag-1"] }), {}), nf);
        await assert.rejects(runs.previewDraft(owner2, draft({ type: "campaign", ids: ["fb-camp-a1"] }), {}), nf);
        await assert.rejects(runs.previewDraft(owner2, draft({ type: "lead_sheet", ids: ["fb-sheet-a1"] }), {}), nf);
        await assert.rejects(runs.previewDraft(owner2, draft({ type: "deal_stage", ids: ["fb-st-won"] }), {}), nf);
        await assert.rejects(runs.previewDraft(owner2, draft({ type: "replied", value: true }, { campaign_id: "fb-camp-a1" }), {}), nf);
        await assert.rejects(saved.createFunnel(owner2, { name: "Foreign rule", definition: draft({ type: "tag", ids: ["fb-tag-1"] }) }), nf);
        await assert.rejects(runs.runSavedFunnel(admin, SAVED.mixed, { scope: { campaign_id: "fb-camp-a2" } }), nf);
        // a rule on a person's data never sees another workspace: the same tag id in WS2 would only match WS2 leads
        const mine = await runs.previewDraft(admin, draft({ type: "tag", ids: ["fb-tag-1"] }), {});
        assert.equal(mine.stages[0].reached, facts1.filter((f) => f.tags.has("fb-tag-1")).length);
    });

    it("hidden people: members never count them, admins do", async () => {
        const a = await runs.runSavedFunnel(admin, SAVED.mixed, {});
        const m = await runs.runSavedFunnel(member, SAVED.mixed, {});
        assert.equal(a.meta.total_leads, N1);
        assert.equal(m.meta.total_leads, facts1.filter((f) => !f.person?.hidden).length);
        assert.ok(m.meta.total_leads < a.meta.total_leads);
    });

    it("versions are immutable: each save is a new row, the history never changes, and a run can name a version", async () => {
        const f0 = await saved.createFunnel(member, { name: "Versioned", description: "v1", definition: defn.definitionSchema.parse({ steps: [{ stage: "request_sent" }, { stage: "accepted" }] }) });
        assert.equal(f0.version, 1);
        const snapshot = async () => (await query(`SELECT version, name, description, definition_json, change_note, created_by, created_at FROM funnel_versions WHERE workspace_id = ? AND funnel_id = ? ORDER BY version`, [WS1, f0.id])) as Row[];
        const v1 = await snapshot();
        assert.equal(v1.length, 1);
        const f1 = await saved.updateFunnel(member, f0.id, { version: 1, definition: defn.definitionSchema.parse({ steps: [{ stage: "request_sent" }, { stage: "replied" }, { stage: "qualified" }] }) });
        assert.equal(f1.version, 2);
        const f2 = await saved.updateFunnel(member, f0.id, { version: 2, name: "Versioned renamed", description: null });
        assert.equal(f2.version, 3);
        const hist = await snapshot();
        assert.equal(hist.length, 3);
        assert.deepEqual(hist[0], v1[0], "version 1 is byte for byte what it was");
        assert.deepEqual(hist.map((h) => h.change_note), ["Created", "Definition edited", "Renamed, Description edited"]);
        assert.equal(hist[2]!.name, "Versioned renamed");
        // a stale editor gets a 409 with the current version and nothing is written
        await assert.rejects(saved.updateFunnel(member, f0.id, { version: 1, name: "late" }), (e: any) => e.status === 409 && e.extra?.current_version === 3);
        assert.equal((await snapshot()).length, 3);
        // a save with no change is not a version
        const same = await saved.updateFunnel(member, f0.id, { version: 3, name: "Versioned renamed" });
        assert.equal(same.version, 3);
        // the list of versions and a run at version 1
        const list = await saved.listVersions(member, f0.id);
        assert.deepEqual(list.map((v: any) => v.version), [3, 2, 1]);
        const r1 = await runs.runSavedFunnel(member, f0.id, { version: 1 });
        const r3 = await runs.runSavedFunnel(member, f0.id, {});
        assert.equal(r1.meta.funnel.version, 1);
        assert.equal(r3.meta.funnel.version, 3);
        assert.equal(r1.stages.length, 2);
        assert.equal(r3.stages.length, 3);
        await assert.rejects(runs.runSavedFunnel(member, f0.id, { version: 9 }), (e: any) => e.status === 404);
        // the drill-down can name a version too
        const list1 = await outreach.listOutreach(member, { filters: { funnel: { funnel_id: f0.id, version: 1, step: 1 } }, limit: 1 });
        assert.equal(list1.total, r1.stages[1].people);
        // concurrent saves from the same version: exactly one wins
        const results = await Promise.allSettled([1, 2, 3, 4].map((n) => saved.updateFunnel(member, f0.id, { version: 3, name: `Racer ${n}` })));
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        assert.equal((await snapshot()).length, 4);
        // the sources never update or delete a version
        const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") && !p.includes("/tests/") ? [p] : []; });
        const src = walk(join(__dirname, ".."));
        for (const file of src) {
            const text = readFileSync(file, "utf8");
            assert.ok(!/(UPDATE|DELETE FROM)\s+`?funnel_versions/i.test(text.replace(/workspaces\/index\.ts/, "")) || file.endsWith("routes/workspaces/index.ts"), `${file} must not change funnel_versions`);
        }
    });

    it("archive, restore, duplicate, export and import", async () => {
        const f = await saved.createFunnel(member, { name: "Lifecycle", definition: PARSED.timing });
        const dupe = await saved.duplicateFunnel(member2, SAVED.timing);
        assert.equal(dupe.visibility, "private");
        assert.equal(dupe.owner_user_id, member2.userId);
        assert.equal(dupe.name, "T timing copy");
        assert.equal(dupe.version, 1);
        assert.deepEqual(dupe.definition, PARSED.timing);
        // archived funnels leave the lists and come back on restore; they cannot be edited while archived
        const arch = await saved.setArchived(member, f.id, true);
        assert.equal(arch.archived, true);
        assert.ok(!(await saved.listFunnels(member)).funnels.some((x: any) => x.id === f.id));
        assert.ok((await saved.listFunnels(member, { archived: true })).funnels.some((x: any) => x.id === f.id));
        await assert.rejects(saved.updateFunnel(member, f.id, { version: arch.version, name: "nope" }), (e: any) => e.status === 409);
        assert.equal((await saved.setArchived(member, f.id, false)).archived, false);
        assert.deepEqual((await saved.listVersions(member, f.id)).map((v: any) => v.change_note), ["Restored", "Archived", "Created"]);
        // export and import round trip
        const file = await saved.exportFunnel(member, f.id);
        assert.equal(file.format, "plutomis-funnel");
        const back = await saved.importFunnel(member2, JSON.parse(JSON.stringify(file)));
        assert.equal(back.owner_user_id, member2.userId);
        assert.deepEqual(back.definition, f.definition);
        assert.equal((await saved.listVersions(member2, back.id))[0].change_note, "Imported from a file");
        await assert.rejects(saved.importFunnel(member, { ...file, definition: { steps: [] } }), (e: any) => e.status === 400);
        await assert.rejects(saved.importFunnel(member, { format: "nope" }), /not a funnel export/);
        const withIds = await saved.exportFunnel(member, SAVED.scoped_rules);
        await assert.rejects(saved.importFunnel(owner2, withIds), (e: any) => e.status === 400 && e.extra?.code === "import_references_missing");
        await assert.rejects(saved.importFunnel(viewer, file), (e: any) => e.status === 403);
    });

    it("roles: members create private funnels, only owners and admins share and edit shared ones; nobody sees another person's private funnel", async () => {
        const forbidden = (e: any) => e.status === 403;
        const def = defn.definitionSchema.parse({ steps: [{ stage: "request_sent" }, { stage: "replied" }] });
        await assert.rejects(saved.createFunnel(viewer, { name: "Viewer funnel", definition: def }), forbidden);
        await assert.rejects(saved.createFunnel(member, { name: "Shared by member", definition: def, visibility: "workspace" }), forbidden);
        const mine = await saved.createFunnel(member, { name: "Member private", definition: def });
        assert.equal(mine.can_edit, true);
        assert.equal(mine.can_share, false);
        await assert.rejects(saved.updateFunnel(member, mine.id, { version: 1, visibility: "workspace" }), forbidden);
        // another member and even an admin get the shared 404
        for (const other of [member2, admin, admin2, viewer]) {
            await assert.rejects(saved.getFunnel(other, mine.id), (e: any) => e.status === 404);
            await assert.rejects(runs.runSavedFunnel(other, mine.id, {}), (e: any) => e.status === 404);
            assert.ok(!(await saved.listFunnels(other)).funnels.some((x: any) => x.id === mine.id));
        }
        // an admin shares an own funnel; a member sees it, runs it, cannot edit it, can copy it
        const adminOwn = await saved.createFunnel(admin, { name: "Admin shared", definition: def, visibility: "workspace" });
        const seen = await saved.getFunnel(member, adminOwn.id);
        assert.equal(seen.can_edit, false);
        assert.equal(seen.can_share, false);
        await runs.runSavedFunnel(member, adminOwn.id, {});
        await runs.runSavedFunnel(viewer, adminOwn.id, {});
        await assert.rejects(saved.updateFunnel(member, adminOwn.id, { version: 1, name: "mine now" }), forbidden);
        await assert.rejects(saved.setArchived(member, adminOwn.id, true), forbidden);
        await assert.rejects(saved.duplicateFunnel(viewer, adminOwn.id), forbidden);
        const copy = await saved.duplicateFunnel(member, adminOwn.id);
        assert.equal(copy.visibility, "private");
        // a second admin edits the shared funnel; the admin who owns a private funnel can share it
        const edited = await saved.updateFunnel(admin2, adminOwn.id, { version: 1, name: "Admin shared, edited" });
        assert.equal(edited.version, 2);
        assert.equal(edited.can_edit, true);
        const priv = await saved.createFunnel(admin, { name: "Admin private", definition: def });
        assert.equal((await saved.updateFunnel(admin, priv.id, { version: 1, visibility: "workspace" })).visibility, "workspace");
        assert.ok((await saved.listFunnels(member, { scope: "shared" })).funnels.some((x: any) => x.id === priv.id));
        assert.ok(!(await saved.listFunnels(member, { scope: "mine" })).funnels.some((x: any) => x.id === priv.id));
        // the dashboard widget: admins choose a shared, active funnel
        await assert.rejects(saved.setWidgetFunnel(member, priv.id), forbidden);
        await assert.rejects(saved.setWidgetFunnel(admin, mine.id), (e: any) => e.status === 404);
        await assert.rejects(saved.setWidgetFunnel(admin, copy.id), (e: any) => e.status === 404);
        assert.deepEqual(await saved.setWidgetFunnel(admin, priv.id), { widget_funnel_id: priv.id });
        assert.equal(await saved.getWidgetFunnelId(WS1), priv.id);
        await saved.setArchived(admin, priv.id, true);
        assert.equal(await saved.getWidgetFunnelId(WS1), null, "archiving clears the widget's funnel");
        await assert.rejects(saved.setWidgetFunnel(admin, priv.id), /archived/);
        await saved.setWidgetFunnel(admin, null);
    });

    it("limits: 50 active funnels per workspace", async () => {
        const def = defn.definitionSchema.parse({ steps: [{ stage: "request_sent" }, { stage: "replied" }] });
        const active = (await saved.listFunnels(admin2)).active;
        const made: string[] = [];
        for (let i = active; i < defn.MAX_SAVED_FUNNELS; i++) made.push((await saved.createFunnel(admin2, { name: `Filler ${i}`, definition: def })).id);
        await assert.rejects(saved.createFunnel(admin2, { name: "One too many", definition: def }), (e: any) => e.status === 400 && /50 funnels/.test(e.message));
        for (const id of made) await saved.setArchived(admin2, id, true);
        await saved.createFunnel(admin2, { name: "Fits again", definition: def });
    }, 120_000);

    it("a deleted reference is a 409 on the saved funnel, a draft with a missing id is a 404, a changed definition is validated", async () => {
        await execute(`INSERT INTO tags (id, workspace_id, name) VALUES ('fb-tag-gone', ?, 'Gone')`, [WS1]);
        const f = await saved.createFunnel(admin, { name: "Dangling", definition: defn.definitionSchema.parse({ steps: [{ stage: "added", rules: [{ type: "tag", ids: ["fb-tag-gone"] }] }, { stage: "replied" }] }) });
        await runs.runSavedFunnel(admin, f.id, {});
        await execute(`DELETE FROM tags WHERE id = 'fb-tag-gone'`);
        await assert.rejects(runs.runSavedFunnel(admin, f.id, {}), (e: any) => e.status === 409 && e.code === "funnel_reference_missing");
        await assert.rejects(runs.previewDraft(admin, defn.definitionSchema.parse({ steps: [{ stage: "added", rules: [{ type: "tag", ids: ["fb-tag-gone"] }] }, { stage: "replied" }] }), {}), (e: any) => e.status === 404);
    });

    it("the preview of a draft runs the same engine and stores nothing", async () => {
        const before = await query(`SELECT COUNT(*) AS c FROM funnels WHERE workspace_id = ?`, [WS1]);
        const res = await runs.previewDraft(member, PARSED.rules_only, toInput({ per: BERLIN }));
        assertEqualsOracle(res, PARSED.rules_only, selected(member, { per: BERLIN }), "preview");
        assert.equal(res.meta.funnel.id, null);
        const after = await query(`SELECT COUNT(*) AS c FROM funnels WHERE workspace_id = ?`, [WS1]);
        assert.equal(Number(after[0].c), Number(before[0].c));
    });

    it("defaults: the definition's scope and period apply only when asked", async () => {
        const def = defn.definitionSchema.parse({ steps: [{ stage: "request_sent" }, { stage: "accepted" }], scope: { campaign_id: S.ca }, period: { kind: "last_days", days: 90 }, anchor: "added_in_period" });
        const f = await saved.createFunnel(member, { name: "With defaults", definition: def });
        const now = new Date("2026-11-01T12:00:00Z");
        const plain = await runs.runSavedFunnel(member, f.id, { tz: "Europe/Berlin" }, now);
        assert.equal(plain.meta.scope.campaign_id, null);
        assert.equal(plain.meta.from, null);
        const d = await runs.runSavedFunnel(member, f.id, { tz: "Europe/Berlin", defaults: true }, now);
        assert.equal(d.meta.scope.campaign_id, S.ca);
        assert.equal(d.meta.anchor, "added_in_period");
        assert.equal(d.meta.to, "2026-11-01");
        assert.equal(d.meta.from, "2026-08-04");
        const win = { from: d.meta.from, to: d.meta.to, tz: "Europe/Berlin", anchor: "added_in_period" };
        assertEqualsOracle(d, def, selected(member, { campaign: S.ca, per: win }), "defaults");
        // the request wins over the defaults
        const over = await runs.runSavedFunnel(member, f.id, { tz: "UTC", defaults: true, scope: { lead_sheet_id: S.sb }, from: "2026-10-01", to: "2026-10-31" }, now);
        assert.equal(over.meta.scope.lead_sheet_id, S.sb);
        assert.equal(over.meta.from, "2026-10-01");
    });

    it("insights: the biggest leak and the slowest step name real steps with their samples", async () => {
        const res = await runs.runSavedFunnel(admin, SAVED.builtin_like, {});
        const leak = res.insights.find((i: any) => i.kind === "biggest_leak");
        assert.ok(leak && leak.lost > 0 && leak.sample >= 20 && leak.directional === false);
        const stages = res.stages.filter((s: any) => s.tracked);
        const from = stages.find((s: any) => s.key === leak.from_stage);
        assert.equal(leak.from_label, from.label);
        const timing = await runs.runSavedFunnel(admin, SAVED.timing, {});
        const slow = timing.insights.find((i: any) => i.kind === "slowest_step");
        if (slow) assert.ok(slow.n >= 5 && slow.median_seconds > 0);
        // a funnel that does not start at the lead's import still looks at its first real step
        const starts = await runs.previewDraft(admin, defn.definitionSchema.parse({ steps: [{ stage: "replied" }, { stage: "qualified" }, { stage: "meeting_booked" }] }), {});
        assert.ok(Array.isArray(starts.insights));
    });

    it("timings: saved funnels on 12,000 leads (each run about 3 s or less on a loaded machine)", async () => {
        const out: Record<string, unknown> = {};
        out["builtin_like (6 stages), workspace"] = await time(() => runs.runSavedFunnel(admin, SAVED.builtin_like, {}));
        out["mixed (rules, 6 steps), workspace"] = await time(() => runs.runSavedFunnel(admin, SAVED.mixed, {}));
        out["mixed, Berlin October"] = await time(() => runs.runSavedFunnel(admin, SAVED.mixed, toInput({ per: BERLIN })));
        out["mixed, compare previous period"] = await time(() => runs.runSavedFunnel(admin, SAVED.mixed, { ...toInput({ per: BERLIN }), compare: "previous_period" }));
        out["mixed, breakdown by campaign"] = await time(() => runs.runSavedFunnel(admin, SAVED.mixed, { breakdown: "campaign" }));
        out["mixed, member (hidden filter)"] = await time(() => runs.runSavedFunnel(member, SAVED.mixed, {}));
        out["timing rules (5 steps)"] = await time(() => runs.runSavedFunnel(admin, SAVED.timing, {}));
        out["rules_only (3 steps)"] = await time(() => runs.runSavedFunnel(admin, SAVED.rules_only, {}));
        out["preview of a draft (10 steps, 6 rules each)"] = await time(() => runs.previewDraft(admin, defn.definitionSchema.parse({
            steps: Array.from({ length: 10 }, (_, i) => ({
                label: `Step ${i}`, match: i % 2 ? "any" : "all",
                rules: [
                    { type: "lead_status", values: ["failed"], negate: true }, { type: "industry", op: "contains", values: ["soft", "bank"] }, { type: "email_present", value: i % 3 !== 0 },
                    { type: "tag", ids: ["fb-tag-1", "fb-tag-2"], negate: i % 2 === 1 }, { type: "bot_state", values: ["booked", "scheduling"], negate: true }, { type: "booking_status", values: ["cancelled"], negate: true },
                ],
            })),
        }), {}));
        out["drill-down list, mixed step 2 reached, first page"] = await time(() => outreach.listOutreach(admin, { filters: { funnel: { funnel_id: SAVED.mixed, step: 2, state: "reached" } }, limit: 50 }));
        out["drill-down counters, mixed step 1 waiting + period"] = await time(() => outreach.outreachSummary(admin, { filters: { funnel: { funnel_id: SAVED.mixed, step: 1, state: "waiting", from: BERLIN.from, to: BERLIN.to, tz: BERLIN.tz } } }));
        const text = `SAVED FUNNEL TIMINGS (ms, 12,000 leads in the workspace)\n${JSON.stringify(out, null, 1)}\n`;
        process.stderr.write(text);
        if (process.env.FUNNEL_TIMINGS_FILE) (await import("node:fs")).writeFileSync(process.env.FUNNEL_TIMINGS_FILE, text);
        // the draft is the limit case (10 steps with 6 rules each, 60 rules per lead); the breakdown scans the leads a second time (like the built-in funnel's, measured 2.7 s unloaded); everything else is one pass.
        // The machine that ran this had a load average of 15 on 6 cores, so these are generous upper bounds, not targets.
        for (const [k, v] of Object.entries(out) as any[]) assert.ok(v.max < (k.includes("breakdown") ? 7000 : k.includes("draft") ? 6000 : 4000), `${k}: max ${v.max} ms`);
    }, 300_000);
});
