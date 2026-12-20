/**
 * Alerts and opportunities of the proactive Pluto (migration 71). Deterministic rules over data already in the app, with minimum sample sizes
 * (lib/proactive-alerts.ts): counts only under 5 people, directional under 20, firm from 20. An alert never acts: it links to the screen that fixes it
 * (or offers a request to Pluto, which makes drafts) and rings the bell at most once per fingerprint per cooldown.
 *
 *   live rules    SQL over leads, bookings, accounts, the Brain check: cheap, evaluated for the person who asks (role aware: a member never sees a hidden
 *                 person's reply, only their own meetings and accounts, no Brain check)
 *   heavy rules   the funnel comparisons (reply and acceptance rate, a clearly better campaign, list or template): computed by the sweep, stored on the
 *                 alert state row and read from there, so opening Today never recomputes a funnel
 * The sweep (cron) finds alerts per workspace, keeps copilot_alert_state, notifies owners and admins (and the account owner or meeting host when it is
 * about them) and marks alerts that no longer hold as cleared.
 */
import { createHash } from "node:crypto";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { notify } from "../notify.service.js";
import { runFunnel } from "../funnel/funnel.service.js";
import { localDate, shiftDate } from "../funnel/period.js";
import { loadSettings } from "../copilot/settings.service.js";
import {
    ALERT_SPECS, ALERT_TYPES, alertFingerprint, clearlyHigher, compareRates, shouldNotify, type AlertConfig, type AlertType, type FoundAlert, type Sample,
} from "../../lib/proactive-alerts.js";
import { iso, num, optional, parseJson, toDb, type Db } from "./common.js";
import { loadAlertConfig } from "./prefs.service.js";
import { countQualifiedWithoutMeeting } from "./qualified-leads.js";
import { countMeetingsNeedingOutcome } from "./meetings-outcome.js";

export type Audience = { userId: string; role: string };
const isAdminRole = (a: Audience) => a.role === "owner" || a.role === "admin";
const HIDDEN = (leadAlias: string) => `NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = ${leadAlias}.workspace_id AND hp.id = ${leadAlias}.person_id AND hp.hidden = 1)`;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const pct = (s: Sample) => `${Math.round((s.num / Math.max(1, s.den)) * 100)}%`;
const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-10-12" as "12 Oct": a plain day for people, not an ISO date. */
export const fmtDay = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

type Ctx = { db: Db; workspaceId: string; audience: Audience; config: AlertConfig; now: Date };
type Collector = (c: Ctx) => Promise<FoundAlert[]>;
const on = (c: Ctx, t: AlertType) => c.config.types[t]!.enabled;
const param = (c: Ctx, t: AlertType, k: string) => Number(c.config.types[t]![k]);

// ---- live rules ---------------------------------------------------------------------------------------------------------------------

const stalled: Collector = async (c) => {
    if (!on(c, "campaign_stalled")) return [];
    const days = param(c, "campaign_stalled", "stall_days");
    const rows = (await c.db.query(
        `SELECT c.id, c.name, SUM(CASE WHEN l.status IN ('pending','initialized') THEN 1 ELSE 0 END) AS to_contact,
            MAX(GREATEST(COALESCE(l.sent_date, '1970-01-01'), COALESCE(l.profile_viewed_date, '1970-01-01'), COALESCE(l.accepted_date, '1970-01-01'), COALESCE(l.last_follow_up_date, '1970-01-01'), COALESCE(l.created_at, '1970-01-01'))) AS last_move
           FROM campaigns c JOIN leads l ON l.campaign_id = c.id AND l.workspace_id = c.workspace_id
          WHERE c.workspace_id = ? AND c.status = 'active' GROUP BY c.id, c.name
         HAVING to_contact > 0 AND (last_move IS NULL OR last_move < ?) ORDER BY last_move ASC LIMIT 5`,
        [c.workspaceId, toDb(c.now.getTime() - days * DAY)],
    )) as any[];
    return rows.map((r) => ({
        type: "campaign_stalled" as const, fingerprint: alertFingerprint("campaign_stalled", r.id, "open"), severity: "info" as const,
        title: `"${r.name || "Untitled campaign"}" has not moved in ${days} days`,
        detail: `${plural(num(r.to_contact), "person is", "people are")} still waiting to be contacted. Working hours, daily limits and the sender account can explain a quiet campaign.`,
        href: `/campaigndetails?id=${encodeURIComponent(r.id)}`, action_label: "Open campaign", evidence: { label: "People waiting", value: num(r.to_contact) }, sample: null,
        copilot_prompt: `Look at the campaign "${r.name}" and tell me why it has not moved`,
    }));
};

const accountProblems: Collector = async (c) => {
    if (!on(c, "sender_account_problem")) return [];
    const own = isAdminRole(c.audience) ? "" : " AND user_id = ?";
    const rows = (await c.db.query(
        `SELECT id, account_name, status, user_id FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND COALESCE(status, 'active') <> 'active'${own}) ORDER BY account_name LIMIT 5`,
        isAdminRole(c.audience) ? [c.workspaceId] : [c.workspaceId, c.audience.userId],
    )) as any[];
    return rows.map((r) => ({
        type: "sender_account_problem" as const, fingerprint: alertFingerprint("sender_account_problem", r.id, String(r.status)), severity: "danger" as const,
        title: `LinkedIn account "${r.account_name}" needs reconnecting`, detail: `Its status is ${String(r.status).replace(/_/g, " ")}. Campaigns that send through it are paused until it is connected again. Only you can reconnect it.`,
        href: "/accounts", action_label: "Reconnect", evidence: { label: "Account problems", value: 1 }, sample: null, also_users: r.user_id ? [String(r.user_id)] : [], copilot_prompt: null,
    }));
};

const repliesWaiting: Collector = async (c) => {
    if (!on(c, "replies_waiting_long")) return [];
    const hours = param(c, "replies_waiting_long", "after_hours");
    const hide = isAdminRole(c.audience) ? "" : ` AND ${HIDDEN("l")}`;
    const r = (await c.db.queryOne(
        `SELECT COUNT(*) AS n, MIN(l.response_date) AS oldest FROM leads l WHERE l.workspace_id = ? AND l.status = 'replied' AND l.response_date < ? AND l.response_date >= ?${hide}`,
        [c.workspaceId, toDb(c.now.getTime() - hours * 3_600_000), toDb(c.now.getTime() - 30 * DAY)],
    )) as any;
    const n = num(r?.n);
    if (n === 0) return [];
    return [{
        type: "replies_waiting_long", fingerprint: alertFingerprint("replies_waiting_long", "ws", "open"), severity: "warning",
        title: `${plural(n, "reply has", "replies have")} waited more than ${hours} hours`,
        detail: "A person answered and nobody has replied yet. Slow answers lose conversations.", href: "/crm/people?view=outreach&status=replied", action_label: "Open replies", evidence: { label: "Replies waiting", value: n }, sample: null,
        copilot_prompt: null,
    }];
};

const interestedNoMeeting: Collector = async (c) => {
    if (!on(c, "interested_no_meeting")) return [];
    const hours = param(c, "interested_no_meeting", "after_hours");
    const hide = isAdminRole(c.audience) ? "" : ` AND ${HIDDEN("l")}`;
    const r = await countQualifiedWithoutMeeting(c.db, c.workspaceId, toDb(c.now.getTime() - hours * 3_600_000), toDb(c.now.getTime() - 30 * DAY), !isAdminRole(c.audience));
    const n = num(r?.n);
    if (n === 0) return [];
    return [{
        type: "interested_no_meeting", fingerprint: alertFingerprint("interested_no_meeting", "ws", "open"), severity: "warning",
        title: `${plural(n, "interested lead has", "interested leads have")} no meeting offered`,
        detail: `They were marked qualified more than ${hours} hours ago and no time was offered or booked.`, href: "/crm/people?view=outreach&status=replied", action_label: "Open leads", evidence: { label: "Interested, no meeting", value: n }, sample: null,
        copilot_prompt: "Which interested leads have no meeting offered, and what should I do about them?",
    }];
};

const meetingsOutcome: Collector = async (c) => {
    if (!on(c, "meetings_need_outcome")) return [];
    const hours = param(c, "meetings_need_outcome", "after_hours");
    const admin = isAdminRole(c.audience);
    const r = await countMeetingsNeedingOutcome(c.db, { workspaceId: c.workspaceId, endedBefore: toDb(c.now.getTime() - hours * 3_600_000), hostUserId: admin ? null : c.audience.userId, hideHiddenPeople: !admin });
    const n = num(r?.n);
    if (n === 0) return [];
    const hosts = isAdminRole(c.audience) ? ((await optional(() => c.db.query(`SELECT DISTINCT host_user_id FROM bookings WHERE workspace_id = ? AND status = 'confirmed' AND outcome = 'none' AND ends_at <= ? LIMIT 20`, [c.workspaceId, toDb(c.now.getTime() - hours * 3_600_000)]), [])) as any[]).map((h) => String(h.host_user_id)) : [];
    return [{
        type: "meetings_need_outcome", fingerprint: alertFingerprint("meetings_need_outcome", "ws", "open"), severity: "info",
        title: `${plural(n, "meeting ended and needs", "meetings ended and need")} an outcome`, detail: "Mark each as held, no show or rescheduled so your funnel stays true.",
        href: "/calendar?tab=meetings&list=needs_outcome", action_label: "Record outcomes", evidence: { label: "Meetings without outcome", value: n }, sample: null, also_users: hosts, copilot_prompt: null,
    }];
};

const brainHigh: Collector = async (c) => {
    if (!on(c, "brain_check_high") || !isAdminRole(c.audience)) return [];
    const r = (await optional(() => c.db.queryOne(`SELECT COUNT(*) AS n FROM brain_check_findings WHERE workspace_id = ? AND status = 'open' AND severity = 'high'`, [c.workspaceId]), null)) as any;
    const n = num(r?.n);
    if (n === 0) return [];
    return [{
        type: "brain_check_high", fingerprint: alertFingerprint("brain_check_high", "ws", String(n)), severity: "warning",
        title: `${plural(n, "high priority Brain check finding", "high priority Brain check findings")}`, detail: "Your setup disagrees with your SOP or red lines. Review the evidence and fix or dismiss each one.",
        href: "/settings?tab=business-profile&view=brain-check", action_label: "Open Brain check", evidence: { label: "High findings", value: n }, sample: null, copilot_prompt: null,
    }];
};

const unanswered: Collector = async (c) => {
    if (!on(c, "unanswered_question") || !isAdminRole(c.audience)) return [];
    const min = param(c, "unanswered_question", "min_asked");
    const rows = (await optional(() => c.db.query(
        `SELECT fingerprint, title, detail FROM brain_check_findings WHERE workspace_id = ? AND status = 'open' AND check_id = 'coverage.gap' ORDER BY last_seen_at DESC LIMIT 20`, [c.workspaceId]), [])) as any[];
    const out: FoundAlert[] = [];
    for (const r of rows) {
        const m = /Asked (\d+) time/.exec(String(r.detail ?? ""));
        const asked = m ? Number(m[1]) : 0;
        if (asked < min) continue;
        out.push({
            type: "unanswered_question", fingerprint: alertFingerprint("unanswered_question", createHash("sha1").update(String(r.fingerprint)).digest("hex").slice(0, 16), "gap"), severity: "info",
            title: String(r.title).slice(0, 200), detail: `${plural(asked, "lead has", "leads have")} asked this in the last 90 days. Add the answer to your SOP or to the bot's knowledge.`,
            href: "/settings?tab=business-profile&view=brain-check", action_label: "See the gap", evidence: { label: "Times asked", value: asked }, sample: null,
            copilot_prompt: "Draft answers for the questions leads ask that my SOP does not cover",
        });
        if (out.length >= 3) break;
    }
    return out;
};

const LIVE: Collector[] = [stalled, accountProblems, repliesWaiting, interestedNoMeeting, meetingsOutcome, brainHigh, unanswered];

// ---- heavy rules (funnel comparisons) -----------------------------------------------------------------------------------------------

/** The two windows: the 14 days that ended a week ago and the 14 days before them. A week of delay lets every person in the cohort have time to answer, so a young cohort is never compared with an old one. */
export function windows(now: Date, tz = "UTC") {
    const today = localDate(now, tz);
    const curTo = shiftDate(today, -8);
    return { cur: { from: shiftDate(curTo, -13), to: curTo }, prev: { from: shiftDate(curTo, -27), to: shiftDate(curTo, -14) } };
}

const stageStep = (res: any, key: string): { cur: Sample; prev: Sample } | null => {
    const s = (res.stages as any[]).find((x) => x.key === key && x.tracked !== false);
    if (!s?.step) return null;
    const p = s.previous?.step;
    return { cur: { num: s.step.numerator, den: s.step.denominator }, prev: { num: p?.numerator ?? 0, den: p?.denominator ?? 0 } };
};

export async function heavyAlerts(c: Ctx): Promise<FoundAlert[]> {
    const out: FoundAlert[] = [];
    const crm = { workspaceId: c.workspaceId, userId: c.audience.userId, role: c.audience.role };
    const w = windows(c.now);
    const wantRates = on(c, "reply_rate_drop") || on(c, "accept_rate_drop");
    if (wantRates) {
        const res = await runFunnel(crm, { anchor: "contacted_in_period", from: w.cur.from, to: w.cur.to, tz: "UTC", compare: "previous_period", times: false }, c.now);
        for (const [type, stage, what] of [["reply_rate_drop", "replied", "reply"], ["accept_rate_drop", "accepted", "acceptance"]] as const) {
            if (!on(c, type)) continue;
            const s = stageStep(res, stage);
            if (!s) continue;
            const cmp = compareRates(s.cur, s.prev, param(c, type, "min_drop_points"));
            if (cmp.state !== "dropped") continue;
            const unit = stage === "replied" ? "people messaged" : "requests sent";
            out.push({
                type, fingerprint: alertFingerprint(type, "ws", w.cur.to), severity: "warning",
                title: `${what.charAt(0).toUpperCase()}${what.slice(1)} rate fell from ${pct(s.prev)} to ${pct(s.cur)}${cmp.directional ? " (directional)" : ""}`,
                detail: `${s.cur.num} of ${s.cur.den} ${unit} between ${fmtDay(w.cur.from)} and ${fmtDay(w.cur.to)}, against ${s.prev.num} of ${s.prev.den} in the 14 days before.${cmp.directional ? " The sample is small, so treat it as a hint, not a fact." : ""}`,
                href: "/funnels", action_label: "Open funnel", evidence: { label: "Points lost", value: Math.abs(cmp.delta_points) }, sample: { num: s.cur.num, den: s.cur.den, directional: cmp.directional },
                copilot_prompt: stage === "replied" ? "Diagnose why my reply rate dropped and what to change" : "Diagnose why fewer connection requests are accepted",
            });
        }
    }
    if (on(c, "opportunity")) out.push(...(await opportunities(c, crm)));
    return out;
}

async function opportunities(c: Ctx, crm: { workspaceId: string; userId: string; role: string }): Promise<FoundAlert[]> {
    const lift = param(c, "opportunity", "min_lift_points");
    const to = shiftDate(localDate(c.now, "UTC"), -8);
    const from = shiftDate(to, -29);
    const out: FoundAlert[] = [];
    const rowsBy = async (breakdown: "campaign" | "lead_sheet") => {
        const res = await runFunnel(crm, { anchor: "contacted_in_period", from, to, tz: "UTC", breakdown, times: false }, c.now);
        return (res.breakdown?.rows ?? []).filter((r) => r.id).map((r) => ({ id: String(r.id), label: r.label, s: { num: r.stages.replied?.step?.numerator ?? 0, den: r.stages.replied?.step?.denominator ?? 0 } as Sample }));
    };
    const best = (rows: { id: string; label: string; s: Sample }[]) => {
        const total = rows.reduce((a, r) => ({ num: a.num + r.s.num, den: a.den + r.s.den }), { num: 0, den: 0 });
        let pick: { id: string; label: string; s: Sample; rest: Sample; lift: number } | null = null;
        for (const r of rows) {
            const rest = { num: total.num - r.s.num, den: total.den - r.s.den };
            const v = clearlyHigher(r.s, rest, lift);
            if (v.yes && (!pick || v.lift_points > pick.lift)) pick = { ...r, rest, lift: v.lift_points };
        }
        return pick;
    };
    const campaigns = await rowsBy("campaign");
    const sheets = await rowsBy("lead_sheet");
    for (const [kind, rows, href] of [["campaign", campaigns, (id: string) => `/campaigndetails?id=${encodeURIComponent(id)}`], ["lead list", sheets, (id: string) => `/lists/${encodeURIComponent(id)}`]] as const) {
        const p = best(rows);
        if (!p) continue;
        out.push({
            type: "opportunity", fingerprint: alertFingerprint("opportunity", `${kind === "campaign" ? "c" : "s"}-${p.id}`, to), severity: "info",
            title: `The ${kind} "${p.label}" gets clearly more replies than the rest`, detail: `${p.s.num} of ${p.s.den} messaged people replied (${pct(p.s)}), against ${pct(p.rest)} for everything else (${p.rest.den} people). ${Math.round(p.lift)} points ahead with enough people to be sure.`,
            href: href(p.id), action_label: `Open ${kind}`, evidence: { label: "Points ahead", value: Math.round(p.lift) }, sample: { num: p.s.num, den: p.s.den, directional: false },
            copilot_prompt: `What is working in the ${kind} "${p.label}" and how can I repeat it for another audience?`,
        });
    }
    // a template: the campaigns that use it, taken together (a campaign can use several templates, so this is a hint about the wording, not a test)
    const usage = (await optional(() => c.db.query(
        `SELECT u.template_id, t.name, GROUP_CONCAT(DISTINCT u.campaign_id) AS campaigns FROM template_usage u JOIN message_templates t ON t.id = u.template_id AND t.workspace_id = u.workspace_id
          WHERE u.workspace_id = ? GROUP BY u.template_id, t.name LIMIT 100`, [c.workspaceId]), [])) as any[];
    if (usage.length > 1) {
        const byCampaign = new Map(campaigns.map((r) => [r.id, r.s] as const));
        const rows = usage.map((u) => {
            const ids = String(u.campaigns ?? "").split(",").filter(Boolean);
            const s = ids.reduce((a, id) => { const x = byCampaign.get(id); return x ? { num: a.num + x.num, den: a.den + x.den } : a; }, { num: 0, den: 0 });
            return { id: String(u.template_id), label: String(u.name), s };
        }).filter((r) => r.s.den > 0);
        const p = best(rows);
        if (p) out.push({
            type: "opportunity", fingerprint: alertFingerprint("opportunity", `t-${p.id}`, to), severity: "info",
            title: `Campaigns that use the template "${p.label}" get clearly more replies`, detail: `${p.s.num} of ${p.s.den} messaged people replied (${pct(p.s)}), against ${pct(p.rest)} elsewhere. Several templates can sit in one campaign, so read this as a hint about the wording.`,
            href: `/templates?template=${encodeURIComponent(p.id)}`, action_label: "Open template", evidence: { label: "Points ahead", value: Math.round(p.lift) }, sample: { num: p.s.num, den: p.s.den, directional: false },
            copilot_prompt: `Write a variant of the template "${p.label}" for a different audience`,
        });
    }
    return out;
}

// ---- collecting and listing ---------------------------------------------------------------------------------------------------------

/** Every live rule for this audience (cheap SQL). */
export async function collectLive(db: Db, workspaceId: string, config: AlertConfig, audience: Audience, now = new Date()): Promise<FoundAlert[]> {
    const c: Ctx = { db, workspaceId, audience, config, now };
    const out: FoundAlert[] = [];
    for (const col of LIVE) out.push(...(await col(c)));
    return out;
}

const SWEEP = "__sweep__";
const ADMIN_AUDIENCE: Audience = { userId: "system:copilot", role: "admin" };

export type AlertView = FoundAlert & { first_seen_at: string | null; kind: "alert" | "opportunity"; has_today_row: boolean };
const decorate = (a: FoundAlert, first: string | null): AlertView => ({ ...a, first_seen_at: first, kind: ALERT_SPECS[a.type].kind, has_today_row: !!ALERT_SPECS[a.type].has_today_row });
const SEV: Record<string, number> = { danger: 0, warning: 1, info: 2 };

/** The alerts this person may see now: live rules for them, plus the heavy ones from the last sweep (workspace figures). Switched-off types never appear. */
export async function listAlerts(db: Db, ws: { workspaceId: string; userId: string; role: string }, now = new Date()): Promise<{ alerts: AlertView[]; heavy_ready: boolean }> {
    if (ws.role === "viewer") return { alerts: [], heavy_ready: true };
    const config = await loadAlertConfig(db, ws.workspaceId);
    const audience = { userId: ws.userId, role: ws.role };
    const live = await collectLive(db, ws.workspaceId, config, audience, now);
    const states = (await optional(() => db.query(`SELECT fingerprint, type, first_seen_at, payload_json FROM copilot_alert_state WHERE workspace_id = ? AND cleared_at IS NULL AND payload_json IS NOT NULL AND type IN ('reply_rate_drop','accept_rate_drop','opportunity')`, [ws.workspaceId]), [])) as any[];
    const sweep = await optional(() => db.queryOne(`SELECT last_seen_at FROM copilot_alert_state WHERE workspace_id = ? AND fingerprint = ? LIMIT 1`, [ws.workspaceId, SWEEP]), null);
    const heavy = states.map((s) => ({ a: parseJson<FoundAlert | null>(s.payload_json, null), first: iso(s.first_seen_at) })).filter((x): x is { a: FoundAlert; first: string | null } => !!x.a && !!config.types[x.a.type]?.enabled);
    const out = [...live.map((a) => decorate(a, null)), ...heavy.map((h) => decorate(h.a, h.first))];
    out.sort((a, b) => SEV[a.severity]! - SEV[b.severity]! || (a.fingerprint < b.fingerprint ? -1 : 1));
    return { alerts: out, heavy_ready: !!sweep };
}

// ---- the sweep ----------------------------------------------------------------------------------------------------------------------

export type SweepResult = { found: number; notified: number; cleared: number; skipped?: string };

/** One workspace: find every alert (admin view), keep the state rows, notify once per fingerprint per cooldown, clear what no longer holds. */
export async function sweepWorkspace(db: Db, workspaceId: string, log?: any, now = new Date()): Promise<SweepResult> {
    const settings = await loadSettings(db, workspaceId);
    if (!settings.enabled) return { found: 0, notified: 0, cleared: 0, skipped: "copilot_off" };
    const config = await loadAlertConfig(db, workspaceId);
    const c: Ctx = { db, workspaceId, audience: ADMIN_AUDIENCE, config, now };
    const found: FoundAlert[] = [...(await collectLive(db, workspaceId, config, ADMIN_AUDIENCE, now))];
    try {
        found.push(...(await heavyAlerts(c)));
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err), workspace: workspaceId }, "[COPILOT] heavy alert rules failed");
    }
    const members = await listWorkspaceMembers(null, workspaceId).catch(() => []);
    const admins = members.filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.user_id);
    const memberIds = new Set(members.map((m) => m.user_id));
    let notified = 0;
    const seen: string[] = [];
    for (const a of found) {
        seen.push(a.fingerprint);
        await db.execute(
            `INSERT INTO copilot_alert_state (workspace_id, fingerprint, type, first_seen_at, last_seen_at, payload_json) VALUES (?, ?, ?, NOW(3), NOW(3), ?)
             ON DUPLICATE KEY UPDATE last_seen_at = NOW(3), cleared_at = NULL, payload_json = VALUES(payload_json), type = VALUES(type)`,
            [workspaceId, a.fingerprint, a.type, JSON.stringify(a)],
        );
        const st = (await db.queryOne(`SELECT last_notified_at FROM copilot_alert_state WHERE workspace_id = ? AND fingerprint = ?`, [workspaceId, a.fingerprint])) as any;
        if (!shouldNotify(st?.last_notified_at ?? null, now, config.cooldown_hours)) continue;
        // claim the notification first, so two overlapping sweeps ring the bell once
        const claim = (await db.execute(
            `UPDATE copilot_alert_state SET last_notified_at = NOW(3), notified_count = notified_count + 1 WHERE workspace_id = ? AND fingerprint = ? AND (last_notified_at IS NULL OR last_notified_at < ?)`,
            [workspaceId, a.fingerprint, toDb(now.getTime() - config.cooldown_hours * 3_600_000)],
        )) as any;
        if (Number(claim?.affectedRows ?? 1) === 0) continue;
        const to = new Set<string>([...admins, ...(a.also_users ?? []).filter((u) => memberIds.has(u))]);
        for (const userId of to) {
            const r = await notify(null, { workspace_id: workspaceId, user_id: userId, type: "copilot_alert", title: a.title, body: a.detail || a.title, action_url: a.href }, log);
            if (r.success && r.notification_id) notified++;
        }
    }
    const open = (await db.query(`SELECT fingerprint FROM copilot_alert_state WHERE workspace_id = ? AND cleared_at IS NULL AND type <> 'sweep'`, [workspaceId])) as any[];
    const gone = open.map((o) => String(o.fingerprint)).filter((f) => !seen.includes(f));
    for (const f of gone) await db.execute(`UPDATE copilot_alert_state SET cleared_at = NOW(3) WHERE workspace_id = ? AND fingerprint = ? AND cleared_at IS NULL`, [workspaceId, f]);
    await db.execute(
        `INSERT INTO copilot_alert_state (workspace_id, fingerprint, type, first_seen_at, last_seen_at) VALUES (?, ?, 'sweep', NOW(3), NOW(3)) ON DUPLICATE KEY UPDATE last_seen_at = NOW(3)`,
        [workspaceId, SWEEP],
    );
    return { found: found.length, notified, cleared: gone.length };
}

/** The cron: a few workspaces per run, the ones whose last sweep is oldest (a workspace with no campaign and no account has nothing to watch). */
export async function sweepAlerts(db: Db, log?: any, now = new Date(), limit = 8): Promise<{ workspaces: number; notified: number }> {
    const rows = (await optional(() => db.query(
        `SELECT w.id FROM workspaces w LEFT JOIN copilot_alert_state s ON s.workspace_id = w.id AND s.fingerprint = ?
          WHERE (s.last_seen_at IS NULL OR s.last_seen_at < ?) AND (EXISTS (SELECT 1 FROM campaigns c WHERE c.workspace_id = w.id) OR EXISTS (SELECT 1 FROM linkedin_accounts a WHERE a.removed_at IS NULL AND (a.workspace_id = w.id)))
          ORDER BY s.last_seen_at IS NULL DESC, s.last_seen_at ASC LIMIT ${Math.max(1, Math.min(limit, 50))}`,
        [SWEEP, toDb(now.getTime() - 25 * 60_000)],
    ), [])) as any[];
    let notified = 0;
    for (const r of rows) {
        try {
            notified += (await sweepWorkspace(db, String(r.id), log, now)).notified;
        } catch (err: any) {
            log?.warn?.({ err: String(err?.message ?? err), workspace: r.id }, "[COPILOT] alert sweep failed");
        }
    }
    return { workspaces: rows.length, notified };
}

export { ALERT_TYPES };
