/**
 * "Test with a recent lead": what WOULD this playbook propose for a real lead, meeting or deal? It reads records and runs the same matching and the same
 * materialization as the engine, and writes NOTHING (no run, no proposal, no draft, no activity, no cursor, no model call, no budget use). A test checks
 * the row counts of every table it could touch. Every id is looked up in the workspace and a member never gets a hidden person.
 */
import { query, queryOne } from "@plutomis/db";
import { ACTION_LABELS, TRIGGER_INFO, canActAlone, compileConditions, describeDelay, evaluateConditions, type Autonomy, type Conditions, type RuleAction, type Trigger } from "../../lib/playbooks.js";
import { dbTime, getSettings, isAdmin, notFound, parseJson, type PbCtx } from "./common.js";
import { loadEventContext, loadFacts, type EventContext } from "./context.js";
import type { PlaybookEvent } from "./events.js";
import { materializeRule } from "./materialize.js";
import { loadPlaybookRow, loadRules, type RuleSource } from "./store.service.js";

export type TestTarget = { type: "lead" | "booking" | "deal"; id: string };

const hiddenSql = (ctx: PbCtx, personExpr: string) => (isAdmin(ctx) ? "1=1" : `NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = ? AND hp.id = ${personExpr} AND hp.hidden = 1)`);

/** Recent things to test with: leads that replied, meetings, open deals. Names only. A member does not get hidden people. */
export async function listTestTargets(ctx: PbCtx) {
    const ws = ctx.workspaceId;
    const hide = (expr: string) => ({ sql: hiddenSql(ctx, expr), params: isAdmin(ctx) ? [] : [ws] });
    const hl = hide("l.person_id");
    const leads = (await query(`SELECT l.id, l.name, l.response_date FROM leads l WHERE l.workspace_id = ? AND l.response_date IS NOT NULL AND ${hl.sql} ORDER BY l.response_date DESC LIMIT 8`, [ws, ...hl.params])) as any[];
    const hb = hide("b.person_id");
    const bookings = (await query(`SELECT b.id, b.attendee_name, b.starts_at, b.status, b.outcome FROM bookings b WHERE b.workspace_id = ? AND b.status IN ('confirmed','completed','no_show') AND ${hb.sql} ORDER BY b.starts_at DESC LIMIT 8`, [ws, ...hb.params])) as any[];
    const hd = hide("d.person_id");
    const deals = (await query(`SELECT d.id, d.title, d.status FROM deals d WHERE d.workspace_id = ? AND ${hd.sql} ORDER BY d.updated_at DESC LIMIT 8`, [ws, ...hd.params])) as any[];
    return {
        leads: leads.map((r) => ({ type: "lead" as const, id: String(r.id), label: String(r.name || "Unnamed lead"), hint: "replied" })),
        bookings: bookings.map((r) => ({ type: "booking" as const, id: String(r.id), label: `${r.attendee_name} (${new Date(String(r.starts_at).includes("T") ? r.starts_at : `${String(r.starts_at).replace(" ", "T")}Z`).toISOString().slice(0, 10)})`, hint: r.outcome && r.outcome !== "none" ? String(r.outcome).replace("_", " ") : String(r.status) })),
        deals: deals.map((r) => ({ type: "deal" as const, id: String(r.id), label: String(r.title), hint: String(r.status) })),
    };
}

async function eventFor(ctx: PbCtx, trigger: Trigger, target: TestTarget, now: number): Promise<PlaybookEvent | null> {
    const ws = ctx.workspaceId;
    const info = TRIGGER_INFO[trigger];
    if (info.entity === "workspace") return null;
    let lead: any = null, booking: any = null, deal: any = null, personId: string | null = null;
    const personHidden = async (pid: string | null) => {
        if (!pid || isAdmin(ctx)) return false;
        return Number(((await queryOne(`SELECT hidden FROM people WHERE workspace_id = ? AND id = ?`, [ws, pid])) as any)?.hidden ?? 0) === 1;
    };
    if (target.type === "lead") lead = await queryOne(`SELECT id, person_id, campaign_id FROM leads WHERE workspace_id = ? AND id = ?`, [ws, target.id]);
    if (target.type === "booking") booking = await queryOne(`SELECT id, lead_id, person_id FROM bookings WHERE workspace_id = ? AND id = ?`, [ws, target.id]);
    if (target.type === "deal") deal = await queryOne(`SELECT id, person_id FROM deals WHERE workspace_id = ? AND id = ?`, [ws, target.id]);
    const found = lead ?? booking ?? deal;
    if (!found || (await personHidden(found.person_id ?? null))) throw notFound("That record");
    personId = found.person_id ?? null;
    if (target.type === "booking" && booking.lead_id) lead = await queryOne(`SELECT id, person_id, campaign_id FROM leads WHERE workspace_id = ? AND id = ?`, [ws, booking.lead_id]);
    if (info.entity === "booking" && !booking) {
        booking = await queryOne(`SELECT id, lead_id, person_id, starts_at FROM bookings WHERE workspace_id = ? AND status IN ('confirmed','completed','no_show') AND (${lead ? "lead_id = ?" : "1=0"}${personId ? " OR person_id = ?" : ""}) ORDER BY starts_at DESC LIMIT 1`, [ws, ...(lead ? [lead.id] : []), ...(personId ? [personId] : [])]);
        if (!booking) return null;
    }
    if (info.entity === "deal" && !deal) {
        deal = await queryOne(`SELECT id, person_id FROM deals WHERE workspace_id = ? AND person_id = ? ORDER BY (status = 'open') DESC, updated_at DESC LIMIT 1`, [ws, personId ?? ""]);
        if (!deal) return null;
    }
    const entityId = info.entity === "lead" ? lead?.id : info.entity === "booking" ? booking?.id : deal?.id;
    if (!entityId) return null;
    return {
        workspaceId: ws, trigger, ref: `test:${entityId}`, occurredAt: now, entityType: info.entity, entityId: String(entityId), leadId: lead?.id ?? booking?.lead_id ?? null, personId: personId, dealId: deal?.id ?? null, bookingId: booking?.id ?? null, campaignId: lead?.campaign_id ?? null,
        facts: trigger === "meeting_reminder_due" && booking ? { startsAt: now + 3_600_000 } : trigger === "deal_stalled" ? { daysSilent: 14 } : undefined,
    };
}

export type DryRule = {
    rule_id: string; title: string; trigger: Trigger; trigger_label: string; status: "would_propose" | "conditions_not_met" | "held_back" | "out_of_scope" | "nothing_to_propose" | "not_applicable" | "switched_off";
    reason: string | null; failed_conditions: string[]; timing: string;
    actions: { kind: string; label: string; title: string; autonomy: "suggest" | "act_with_undo"; runs_alone: boolean; flags: { severity: string; message: string }[]; preview: string | null }[]; dropped: { kind: string; reason: string }[];
};

const REASON_TEXT: Record<string, string> = {
    cooldown: "It already ran for this record recently (cooldown).", weekly_cap: "It already ran as often as the weekly limit for this lead allows.", daily_cap: "The daily limit of proposals for the workspace is used up.",
};

export async function dryRunPlaybook(ctx: PbCtx, playbookId: string, target: TestTarget, now = Date.now()) {
    const p = await loadPlaybookRow(ctx.workspaceId, playbookId);
    const rules = await loadRules(ctx.workspaceId, playbookId);
    const settings = await getSettings(ctx.workspaceId);
    const out: DryRule[] = [];
    const ctxCache = new Map<string, EventContext | null>();
    for (const r of rules) {
        const trigger = r.trigger_event as Trigger;
        const base = { rule_id: String(r.id), title: String(r.title), trigger, trigger_label: TRIGGER_INFO[trigger].label, reason: null as string | null, failed_conditions: [] as string[], timing: describeDelay(trigger, Number(r.delay_minutes)), actions: [], dropped: [] };
        if (r.review_state === "dismissed") continue;
        const event = await eventFor(ctx, trigger, target, now);
        if (!event) { out.push({ ...base, status: "not_applicable", reason: "This record has nothing this rule is about (for example no meeting or no deal)." }); continue; }
        const key = `${event.entityType}:${event.entityId}:${event.bookingId}:${event.dealId}`;
        if (!ctxCache.has(key)) ctxCache.set(key, await loadEventContext(ctx.workspaceId, event, String(p.created_by)));
        const ec = ctxCache.get(key);
        if (!ec) { out.push({ ...base, status: "not_applicable", reason: "The record could not be read." }); continue; }
        const cond = ((compileConditions(parseJson(r.conditions_json, {})) as any).conditions ?? {}) as Conditions;
        if (p.scope_type === "campaign" && (ec.lead?.campaign_id ?? event.campaignId) !== p.scope_id) { out.push({ ...base, status: "out_of_scope", reason: "It is not in the campaign this playbook is for." }); continue; }
        if (p.scope_type === "segment") {
            const f = await loadFacts(ctx.workspaceId, ec, { segment_ids: p.scope_id ? [p.scope_id] : undefined }, now);
            if (f.segmentId !== p.scope_id) { out.push({ ...base, status: "out_of_scope", reason: "It does not fit the segment this playbook is for." }); continue; }
        }
        const facts = await loadFacts(ctx.workspaceId, ec, cond, now);
        const ev = evaluateConditions(cond, facts);
        if (!ev.ok) { out.push({ ...base, status: "conditions_not_met", failed_conditions: ev.failed, reason: `These conditions do not hold: ${ev.failed.join(", ")}.` }); continue; }
        // limits, read only
        let held: string | null = null;
        if (Number(r.cooldown_hours) > 0 && (await queryOne(`SELECT id FROM playbook_runs WHERE workspace_id = ? AND rule_id = ? AND entity_id = ? AND status IN ('scheduled','active','done') AND created_at >= ? LIMIT 1`, [ctx.workspaceId, r.id, event.entityId, dbTime(now - Number(r.cooldown_hours) * 3_600_000)]))) held = "cooldown";
        if (!held) {
            const n = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbook_runs WHERE workspace_id = ? AND rule_id = ? AND ${event.leadId ? "lead_id" : "entity_id"} = ? AND status IN ('scheduled','active','done') AND created_at >= ?`, [ctx.workspaceId, r.id, event.leadId ?? event.entityId, dbTime(now - 7 * 86_400_000)])) as any)?.n ?? 0);
            if (n >= Number(r.max_per_lead_per_week)) held = "weekly_cap";
        }
        if (!held && Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbook_actions WHERE workspace_id = ? AND created_at >= ?`, [ctx.workspaceId, dbTime(now - 86_400_000)])) as any)?.n ?? 0) >= settings.daily_cap) held = "daily_cap";
        const m = await materializeRule({ id: String(r.id), title: String(r.title), autonomy: r.autonomy as Autonomy, actions: parseJson<RuleAction[]>(r.actions_json, []), source: parseJson<RuleSource | null>(r.source_json, null) }, ec, { now, voice: null });
        const actions = m.actions.map((a) => ({
            kind: a.kind, label: ACTION_LABELS[a.kind], title: a.title, autonomy: a.autonomy, runs_alone: a.autonomy === "act_with_undo" && canActAlone(a.kind, a.op), flags: a.flags.map((f) => ({ severity: f.severity, message: f.message })),
            preview: typeof a.payload.body === "string" ? a.payload.body : typeof a.payload.note === "string" ? a.payload.note : typeof a.payload.description === "string" ? a.payload.description : null,
        }));
        const status: DryRule["status"] = held ? "held_back" : r.autonomy === "off" ? "switched_off" : actions.length === 0 ? "nothing_to_propose" : "would_propose";
        out.push({ ...base, status, reason: held ? REASON_TEXT[held] : actions.length === 0 ? "None of its steps could be made for this record." : r.autonomy === "off" ? "This rule is off." : null, actions, dropped: m.dropped });
    }
    return {
        playbook: { id: String(p.id), name: String(p.name), status: p.status as string }, target, kill_switch: settings.kill_switch,
        note: "Nothing was created. This is what would be proposed if the event happened now.", rules: out,
    };
}
