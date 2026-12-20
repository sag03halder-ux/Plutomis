/**
 * GET /api/v1/dashboard/attention: what needs a person right now, ranked, each with a deep link.
 *
 * Sources (all read from existing tables, every query filtered by the verified workspace):
 *   connection_problem    linkedin_accounts whose status is not active
 *   campaign_cannot_send  active campaigns with no usable account, a follow-up step without a message, or no working day
 *   handoffs_open         bot_handoffs that are open
 *   replies_waiting       leads whose status is replied, answered by the lead in the last 30 days (people hidden from a member are not counted for them)
 *   drafts_pending        bot_drafts waiting for review
 *   bookings_attention    bookings the system flagged needs_attention
 *   bookings_outcome      confirmed meetings that ended with no outcome recorded
 *   campaign_stalled      active campaigns with people still to contact and no outreach activity (view, invite, accept, follow-up, import) for 3 days
 *   brain_check_high      open high priority findings of the Brain check (admins and owners; one row with the count)
 *   learning_proposals    improvement proposals of the learning loop waiting for a decision (admins and owners accept them; one row with the count)
 *   copilot_alert         the proactive Pluto's alerts and opportunities that have no row of their own above (a reply or acceptance rate that dropped, replies waiting too long,
 *                         interested leads with no meeting, a clearly better campaign, a question no SOP answers); counts honest about sample size, see lib/proactive-alerts.ts
 *   playbook_actions_waiting  suggested next steps of playbooks waiting for a click (members and up; hidden people are left out for a member; one row with the count)
 *
 * Role aware: owner and admin see everything; a member sees the workspace queues (replies, drafts, handoffs, campaigns) but
 * only their own meetings and their own LinkedIn accounts; a viewer sees nothing that needs action. A source that fails to
 * load is named in `failed` instead of hiding as an empty list (a failed check is never "nothing needs you").
 */
import { query, queryOne } from "@plutomis/db";
import { AttentionCache } from "./attention-cache.js";
import { realDb } from "../business-profile/profile.service.js";
import { listAlerts } from "../proactive/alerts.service.js";
import { OUTCOME_GRACE_HOURS_DEFAULT, countMeetingsNeedingOutcome } from "../proactive/meetings-outcome.js";
import {
    campaignSendProblems,
    plural,
    rankAttention,
    type AccountStatus,
    type AttentionItem,
    type AttentionKind,
} from "./attention-rules.js";

export interface AttentionContext {
    workspaceId: string;
    userId: string;
    role: string;
}

export interface AttentionResult {
    generated_at: string;
    /** Ranked, at most MAX_ITEMS. */
    items: AttentionItem[];
    /** How many items exist before the cut. */
    total: number;
    /** Sources that could not be read this time. */
    failed: AttentionKind[];
    /** False for a viewer: there is nothing for them to act on. */
    actionable: boolean;
}

export const MAX_ITEMS = 20;
const MAX_PER_KIND = 5;
const REPLY_WINDOW_DAYS = 30;
const STALL_DAYS = 3;

const isAdmin = (ctx: AttentionContext) => ctx.role === "owner" || ctx.role === "admin";
const toDb = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
const iso = (v: unknown): string | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v).includes("T") ? String(v) : `${String(v).replace(" ", "T")}Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const num = (v: unknown) => Number(v ?? 0) || 0;

/** A table that does not exist yet (its migration is not applied) is an empty source, not a failure. */
const missingTable = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;
async function safe<T>(fn: () => Promise<T>, empty: T): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        if (missingTable(err)) return empty;
        throw err;
    }
}

type Collector = (ctx: AttentionContext, now: number) => Promise<AttentionItem[]>;

const connectionProblems: Collector = async (ctx) => {
    const own = isAdmin(ctx) ? "" : " AND user_id = ?";
    const rows = (await query(
        `SELECT id, account_name, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND COALESCE(status, 'active') <> 'active'${own}) ORDER BY account_name LIMIT ${MAX_PER_KIND + 1}`,
        isAdmin(ctx) ? [ctx.workspaceId] : [ctx.workspaceId, ctx.userId],
    )) as any[];
    return rows.slice(0, MAX_PER_KIND).map((r) => ({
        id: `connection:${r.id}`,
        kind: "connection_problem" as const,
        severity: "danger" as const,
        title: `LinkedIn account "${r.account_name}" needs reconnecting`,
        detail: `Its status is ${String(r.status).replace(/_/g, " ")}. Campaigns that send through it are paused until it is connected.`,
        count: 1,
        at: null,
        action: { label: "Reconnect", href: "/accounts" },
    }));
};

const campaignProblems: Collector = async (ctx) => {
    const [campaigns, accounts] = (await Promise.all([
        query(
            `SELECT id, name, linkedin_account_ids, linkedin_account_id, flow_settings, follow_up_messages, working_hours
         FROM campaigns WHERE workspace_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 200`,
            [ctx.workspaceId],
        ),
        query(`SELECT id, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?)`, [ctx.workspaceId]),
    ])) as [any[], any[]];
    const byId = new Map<string, AccountStatus>(accounts.map((a) => [a.id, { id: a.id, status: a.status }]));
    const items: AttentionItem[] = [];
    for (const c of campaigns) {
        const problems = campaignSendProblems(c, byId);
        if (problems.length === 0) continue;
        items.push({
            id: `campaign-send:${c.id}`,
            kind: "campaign_cannot_send",
            severity: "danger",
            title: `"${c.name || "Untitled campaign"}" cannot send`,
            detail: problems.map((p) => p.text).join(" "),
            count: 1,
            at: null,
            action: { label: "Fix campaign", href: `/campaigndetails?id=${encodeURIComponent(c.id)}` },
        });
    }
    return rollUp(items, "campaign_cannot_send", "campaign-send:more", (n) => `${n} more campaigns cannot send`, "/campaigns");
};

const stalledCampaigns: Collector = async (ctx, now) => {
    const rows = (await query(
        `SELECT c.id, c.name,
            SUM(CASE WHEN l.status IN ('pending','initialized') THEN 1 ELSE 0 END) AS to_contact,
            MAX(GREATEST(
              COALESCE(l.sent_date, '1970-01-01'), COALESCE(l.profile_viewed_date, '1970-01-01'), COALESCE(l.accepted_date, '1970-01-01'),
              COALESCE(l.last_follow_up_date, '1970-01-01'), COALESCE(l.created_at, '1970-01-01'))) AS last_move
         FROM campaigns c
         JOIN leads l ON l.campaign_id = c.id AND l.workspace_id = c.workspace_id
         WHERE c.workspace_id = ? AND c.status = 'active'
         GROUP BY c.id, c.name
         HAVING to_contact > 0 AND (last_move IS NULL OR last_move < ?)
         ORDER BY last_move ASC LIMIT ${MAX_PER_KIND + 1}`,
        [ctx.workspaceId, toDb(now - STALL_DAYS * 86_400_000)],
    )) as any[];
    return rows.slice(0, MAX_PER_KIND).map((r) => ({
        id: `campaign-stalled:${r.id}`,
        kind: "campaign_stalled" as const,
        severity: "info" as const,
        title: `"${r.name || "Untitled campaign"}" has not moved in ${STALL_DAYS} days`,
        detail: `${plural(num(r.to_contact), "person is", "people are")} still waiting to be contacted. Working hours and daily limits can explain a quiet campaign.`,
        count: num(r.to_contact),
        at: iso(r.last_move),
        action: { label: "Open campaign", href: `/campaigndetails?id=${encodeURIComponent(r.id)}` },
    }));
};

const handoffs: Collector = async (ctx) => {
    const row = (await safe(() => queryOne(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM bot_handoffs WHERE workspace_id = ? AND status = 'open'`, [ctx.workspaceId]), null)) as any;
    const n = num(row?.n);
    if (n === 0) return [];
    return [{
        id: "handoffs",
        kind: "handoffs_open",
        severity: "warning",
        title: `${plural(n, "conversation needs", "conversations need")} a person`,
        detail: "The bot stopped and handed these to you.",
        count: n,
        at: iso(row?.oldest),
        action: { label: "Open review queue", href: "/bot/review" },
    }];
};

const drafts: Collector = async (ctx) => {
    const row = (await safe(() => queryOne(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM bot_drafts WHERE workspace_id = ? AND status = 'pending'`, [ctx.workspaceId]), null)) as any;
    const n = num(row?.n);
    if (n === 0) return [];
    return [{
        id: "drafts",
        kind: "drafts_pending",
        severity: "warning",
        title: `${plural(n, "drafted reply waits", "drafted replies wait")} for review`,
        detail: "Nothing is sent until you approve it.",
        count: n,
        at: iso(row?.oldest),
        action: { label: "Review", href: "/bot/review" },
    }];
};

const replies: Collector = async (ctx, now) => {
    // people hidden from members stay hidden here too (owners and admins see everyone)
    const hide = isAdmin(ctx) ? "" : " AND NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = leads.workspace_id AND hp.id = leads.person_id AND hp.hidden = 1)";
    const row = (await queryOne(
        `SELECT COUNT(*) AS n, MIN(response_date) AS oldest FROM leads
         WHERE workspace_id = ? AND status = 'replied' AND response_date >= ?${hide}`,
        [ctx.workspaceId, toDb(now - REPLY_WINDOW_DAYS * 86_400_000)],
    )) as any;
    const n = num(row?.n);
    if (n === 0) return [];
    return [{
        id: "replies",
        kind: "replies_waiting",
        severity: "warning",
        title: `${plural(n, "reply is", "replies are")} waiting`,
        detail: `People who answered in the last ${REPLY_WINDOW_DAYS} days.`,
        count: n,
        at: iso(row?.oldest),
        action: { label: "Open replies", href: "/crm/people?view=outreach&status=replied" },
    }];
};

const bookingScope = (ctx: AttentionContext) => (isAdmin(ctx) ? { sql: "", params: [] as string[] } : { sql: " AND host_user_id = ?", params: [ctx.userId] });

const bookingsAttention: Collector = async (ctx) => {
    const scope = bookingScope(ctx);
    const row = (await safe(() => queryOne(`SELECT COUNT(*) AS n, MIN(starts_at) AS soonest FROM bookings WHERE workspace_id = ? AND status = 'needs_attention'${scope.sql}`, [ctx.workspaceId, ...scope.params]), null)) as any;
    const n = num(row?.n);
    if (n === 0) return [];
    return [{
        id: "bookings-attention",
        kind: "bookings_attention",
        severity: "warning",
        title: `${plural(n, "meeting needs", "meetings need")} attention`,
        detail: "Something went wrong with the booking or its calendar event.",
        count: n,
        at: iso(row?.soonest),
        action: { label: "Open meetings", href: "/calendar?tab=meetings&list=needs_attention" },
    }];
};

const bookingsOutcome: Collector = async (ctx, now) => {
    // the same question, query and grace period as the Alerts card and the briefing (see proactive/meetings-outcome.ts)
    const row = (await safe(() => countMeetingsNeedingOutcome(realDb, {
        workspaceId: ctx.workspaceId, endedBefore: toDb(now - OUTCOME_GRACE_HOURS_DEFAULT * 3_600_000), hostUserId: isAdmin(ctx) ? null : ctx.userId, hideHiddenPeople: !isAdmin(ctx),
    }), null)) as any;
    const n = num(row?.n);
    if (n === 0) return [];
    return [{
        id: "bookings-outcome",
        kind: "bookings_outcome",
        severity: "info",
        title: `${plural(n, "meeting ended and needs", "meetings ended and need")} an outcome`,
        detail: "Mark each as held, no show or rescheduled so your funnel stays true.",
        count: n,
        at: iso(row?.oldest),
        action: { label: "Record outcomes", href: "/calendar?tab=meetings&list=needs_outcome" },
    }];
};

/** High findings of the Brain check (one row with the count; the findings list is on Settings, Business profile, Brain check). Admins and owners only. */
const brainCheckHigh: Collector = async (ctx) => {
    if (!isAdmin(ctx)) return [];
    const row = (await safe(() => queryOne(`SELECT COUNT(*) AS n, MIN(first_seen_at) AS oldest FROM brain_check_findings WHERE workspace_id = ? AND status = 'open' AND severity = 'high'`, [ctx.workspaceId]), null)) as any;
    const n = num(row?.n);
    if (n === 0) return [];
    return [{
        id: "brain-check-high",
        kind: "brain_check_high",
        severity: "warning",
        title: `${plural(n, "high priority Brain check finding", "high priority Brain check findings")}`,
        detail: "Your setup disagrees with your SOP or red lines. Review the evidence and fix or dismiss each one.",
        count: n,
        at: iso(row?.oldest),
        action: { label: "Open Brain check", href: "/settings?tab=business-profile&view=brain-check" },
    }];
};

/** The proactive Pluto's alerts (migration 71) that the rows above do not already show. They only link to the screen that fixes them. */
const copilotAlerts: Collector = async (ctx, now) => {
    const { alerts } = await listAlerts(realDb, ctx, new Date(now));
    return alerts
        .filter((a) => !a.has_today_row)
        .slice(0, MAX_PER_KIND)
        .map((a) => ({
            id: `alert:${a.fingerprint}`,
            kind: "copilot_alert" as const,
            severity: a.severity,
            title: a.title,
            detail: a.detail,
            count: num(a.evidence.value),
            at: a.first_seen_at,
            action: { label: a.action_label, href: a.href },
        }));
};

/** Suggested next steps proposed by playbooks that nobody has approved or skipped yet (one row with the count). Hidden people are left out for a member. */
const playbookActionsWaiting: Collector = async (ctx) => {
    const { waitingCount } = await import("../playbooks/actions.service.js");
    const w = await safe(() => waitingCount({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role }), { n: 0, oldest: null as string | null });
    if (w.n === 0) return [];
    return [{
        id: "playbook-actions",
        kind: "playbook_actions_waiting",
        severity: "info",
        title: `${plural(w.n, "suggested next step waits", "suggested next steps wait")} for you`,
        detail: "Your playbooks prepared these. Nothing is sent or changed until you approve it.",
        count: w.n,
        at: w.oldest,
        action: { label: "Review", href: "/settings?tab=playbooks&view=inbox" },
    }];
};

/** Improvement proposals the learning loop prepared (SOP additions, bot answers, rule and template changes, red lines). Admins and owners decide; one row with the count. */
const learningProposals: Collector = async (ctx) => {
    if (!isAdmin(ctx)) return [];
    const { openProposalCount } = await import("../learning/proposals.service.js");
    const w = await safe(() => openProposalCount(ctx.workspaceId), { n: 0, oldest: null as string | null });
    if (w.n === 0) return [];
    return [{
        id: "learning-proposals",
        kind: "learning_proposals",
        severity: "info",
        title: `${plural(w.n, "suggested improvement waits", "suggested improvements wait")} for you`,
        detail: "Based on what keeps coming up in conversations and meetings. Nothing changes until you accept it.",
        count: w.n,
        at: w.oldest,
        action: { label: "Review", href: "/settings?tab=business-profile&view=learning" },
    }];
};

/** More than MAX_PER_KIND of one kind collapse into the first few plus one "N more" row. */
function rollUp(items: AttentionItem[], kind: AttentionKind, id: string, title: (n: number) => string, href: string): AttentionItem[] {
    if (items.length <= MAX_PER_KIND) return items;
    const shown = items.slice(0, MAX_PER_KIND);
    const rest = items.length - MAX_PER_KIND;
    return [...shown, { id, kind, severity: shown[0]!.severity, title: title(rest), detail: "", count: rest, at: null, action: { label: "Open campaigns", href } }];
}

const COLLECTORS: [AttentionKind, Collector][] = [
    ["connection_problem", connectionProblems],
    ["campaign_cannot_send", campaignProblems],
    ["campaign_stalled", stalledCampaigns],
    ["handoffs_open", handoffs],
    ["drafts_pending", drafts],
    ["replies_waiting", replies],
    ["bookings_attention", bookingsAttention],
    ["bookings_outcome", bookingsOutcome],
    ["brain_check_high", brainCheckHigh],
    ["copilot_alert", copilotAlerts],
    ["playbook_actions_waiting", playbookActionsWaiting],
    ["learning_proposals", learningProposals],
];

const cache = new AttentionCache<AttentionResult>();
export const attentionCache = cache;

export async function getAttention(ctx: AttentionContext, opts: { now?: number; bypassCache?: boolean } = {}): Promise<AttentionResult> {
    const now = opts.now ?? Date.now();
    if (ctx.role === "viewer") {
        return { generated_at: new Date(now).toISOString(), items: [], total: 0, failed: [], actionable: false };
    }
    const key = AttentionCache.key(ctx.workspaceId, ctx.userId, ctx.role);
    if (!opts.bypassCache) {
        const hit = cache.get(key, now);
        if (hit) return hit;
    }
    const settled = await Promise.allSettled(COLLECTORS.map(([, run]) => run(ctx, now)));
    const failed: AttentionKind[] = [];
    const items: AttentionItem[] = [];
    settled.forEach((s, i) => {
        if (s.status === "fulfilled") items.push(...s.value);
        else failed.push(COLLECTORS[i]![0]);
    });
    const ranked = rankAttention(items);
    const result: AttentionResult = { generated_at: new Date(now).toISOString(), items: ranked.slice(0, MAX_ITEMS), total: ranked.length, failed, actionable: true };
    // A partial answer is not cached: the next request retries the sources that failed.
    if (failed.length === 0) cache.set(key, result, now);
    return result;
}
