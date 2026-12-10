/**
 * Outreach summary of a person: the leads they have (one per campaign or sheet), reduced to what a list needs.
 *
 * THE STATUS RULE (one place, used by the people list, the Outreach view and the CSV):
 *   A person's outreach status is the status of their furthest-along lead. "Furthest along" is the ranking of the
 *   tracker's "Furthest along" sort (LEAD_STATUS_PROGRESSION: completed, replied, messaged, connected, request sent, ...
 *   then the dead ends declined, failed, withdrawn, paused, archived, bounced, cancelled), with two adjustments:
 *     - Replied always wins. A reply is the thing a person has to act on, so it is never hidden by a lead that merely
 *       finished its sequence ("completed" ranks 100 in the sort).
 *     - Ignored ranks with the dead ends, as it does in the tracker's sort.
 *   Dead ends rank below every live status, so a failed request in one campaign never hides a live conversation in
 *   another. Ties (the same rank on two leads) go to the lead with the most recent activity, then to the lower id so the
 *   answer is stable.
 *
 * The status FILTER is deliberately different from the headline: it matches a person who has ANY lead in that status,
 * so "Waiting" finds everyone with an open request even when another campaign moved them further along.
 */
import { query } from "@plutomis/db";
import { LEAD_STATUS_PROGRESSION } from "@plutomis/shared-constants";
import { LEAD_IGNORED } from "../../lib/lead-ignore.js";
import { LEAD_LIST_COLUMNS } from "../../lib/lead-list-query.js";
import { formatLeadForLegacy } from "../../lib/format-lead.js";
import { iso } from "./common.js";

/** Ranks used for the headline and for the "Furthest along" sort. Replied is promoted above everything. */
export const REPLIED_RANK = 200;
const RANKS: Record<string, number> = { ...LEAD_STATUS_PROGRESSION, [LEAD_IGNORED]: -45, replied: REPLIED_RANK };

export function headlineRank(status: string | null | undefined): number {
    return RANKS[status || "pending"] ?? 0;
}

/** SQL twin of headlineRank for ORDER BY (fixed constants only, nothing from a request). */
export const HEADLINE_RANK_SQL = `CASE COALESCE(l.status, 'pending') ${Object.entries(RANKS)
    .map(([status, rank]) => `WHEN '${status.replace(/[^a-z_]/g, "")}' THEN ${Number(rank)}`)
    .join(" ")} ELSE 0 END`;

/** Plain-words labels, kept in step with the sitev2 copy (lib/lead-status.ts); a test compares the two. */
export const STATUS_LABELS: Record<string, string> = {
    pending: "Pending", initialized: "Queued", viewing_profile: "Viewing profile", profile_viewed: "Profile viewed",
    sending_connection: "Sending request", connection_sent: "Request sent", accepted: "Connected", sending_message: "Sending message",
    reacting_to_post: "Reacting to post", endorsing_skill: "Endorsing skill", messaged: "Messaged", replied: "Replied",
    completed: "Completed", declined: "Declined", bounced: "Bounced", withdrawn: "Withdrawn", cancelled: "Cancelled",
    failed: "Failed", paused: "Paused", archived: "Archived", sending_inmail: "Sending InMail", commented: "Commented", ignored: "Ignored",
};
export function statusLabel(status: string | null | undefined): string {
    const s = status || "pending";
    if (STATUS_LABELS[s]) return STATUS_LABELS[s]!;
    const t = s.replace(/_/g, " ");
    return t.charAt(0).toUpperCase() + t.slice(1);
}

type Row = Record<string, any>;

const toTime = (v: unknown): number | null => {
    if (!v) return null;
    const t = (v instanceof Date ? v : new Date(v as string)).getTime();
    return Number.isNaN(t) ? null : t;
};

/** The most recent meaningful event on a lead (what the tracker's "last activity" column showed). */
export function leadLastActivity(lead: Row): { label: string; at: string | null } {
    const events: Array<[string, unknown]> = [
        ["Replied", lead.response_date],
        ["Follow-up sent", lead.last_follow_up_date],
        ["Connected", lead.accepted_date],
        ["Request sent", lead.sent_date],
        ["Profile viewed", lead.profile_viewed_date],
    ];
    let best: { label: string; t: number; raw: unknown } | null = null;
    for (const [label, raw] of events) {
        const t = toTime(raw);
        if (t !== null && (!best || t > best.t)) best = { label, t, raw };
    }
    if (best) return { label: best.label, at: iso(best.raw) };
    return { label: "Added", at: iso(lead.created_at ?? lead.updated_at) };
}

/** Messages sent to this lead: follow-ups, the connection note and an InMail. */
export function leadMessagesSent(lead: Row): number {
    let n = 0;
    let raw: unknown = lead.sent_follow_up_indexes;
    if (typeof raw === "string" && raw.trim()) {
        try {
            raw = JSON.parse(raw);
        } catch {
            raw = null;
        }
    }
    if (Array.isArray(raw)) n += new Set(raw.map(String)).size;
    if (Number(lead.has_connection_note) === 1 || lead.has_connection_note === true) n += 1;
    if (lead.inmail_sent_date) n += 1;
    return n;
}

export type CampaignRef = { id: string; name: string; lead_sheet_id: string | null };

/** The campaign a lead belongs to: by campaign_id, else through its sheet (sheet imports leave campaign_id empty). */
export function campaignFor(lead: Row, campaigns: CampaignRef[]): CampaignRef | null {
    if (lead.campaign_id) {
        const byId = campaigns.find((c) => c.id === lead.campaign_id);
        if (byId) return byId;
    }
    if (lead.lead_sheet_id) return campaigns.find((c) => c.lead_sheet_id === lead.lead_sheet_id) ?? null;
    return null;
}

export type OutreachCampaign = { campaign_id: string | null; name: string | null; sheet_id: string | null; sheet_name: string | null; status: string; lead_id: string };

export type OutreachSummary = {
    /** The headline status (see the rule at the top of this file). */
    status: string;
    lead_count: number;
    messages_sent: number;
    last_activity_at: string | null;
    last_activity_label: string;
    /** One entry per campaign (or per sheet when it has no campaign), furthest-along lead first. */
    campaigns: OutreachCampaign[];
    /** Every lead, newest first, in the shape the lead drawer reads, plus the computed fields below. */
    leads: Row[];
};

function compareLeads(a: Row, b: Row): number {
    const r = headlineRank(b.status) - headlineRank(a.status);
    if (r !== 0) return r;
    const t = (toTime(b._at) ?? 0) - (toTime(a._at) ?? 0);
    if (t !== 0) return t;
    return String(a.id).localeCompare(String(b.id));
}

/** Pure: raw lead rows of ONE person (or one unlinked lead) in, summary out. */
export function summariseLeads(rows: Row[], campaigns: CampaignRef[], sheetNames: Map<string, string> = new Map()): OutreachSummary {
    const enriched = rows.map((l) => {
        const act = leadLastActivity(l);
        const camp = campaignFor(l, campaigns);
        return { l, act, camp, status: l.status || "pending", id: l.id, _at: act.at };
    });
    const best = [...enriched].sort(compareLeads);
    const latest = [...enriched].sort((a, b) => (toTime(b.act.at) ?? 0) - (toTime(a.act.at) ?? 0))[0];

    const seen = new Set<string>();
    const out: OutreachCampaign[] = [];
    for (const e of best) {
        const key = e.camp?.id ?? (e.l.campaign_id ? `c:${e.l.campaign_id}` : `s:${e.l.lead_sheet_id ?? ""}`);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
            campaign_id: e.camp?.id ?? e.l.campaign_id ?? null,
            name: e.camp?.name ?? null,
            sheet_id: e.l.lead_sheet_id ?? null,
            sheet_name: e.l.lead_sheet_id ? sheetNames.get(e.l.lead_sheet_id) ?? null : null,
            status: e.status,
            lead_id: e.id,
        });
    }
    const leads = [...enriched]
        .sort((a, b) => (toTime(b.l.created_at) ?? 0) - (toTime(a.l.created_at) ?? 0) || String(a.id).localeCompare(String(b.id)))
        .map((e) => ({
            ...formatLeadForLegacy(e.l),
            campaign_name: e.camp?.name ?? null,
            sheet_name: e.l.lead_sheet_id ? sheetNames.get(e.l.lead_sheet_id) ?? null : null,
            messages_sent: leadMessagesSent(e.l),
            last_activity_label: e.act.label,
            last_activity_at: e.act.at,
            total_score: e.l.total_score === null || e.l.total_score === undefined ? null : Number(e.l.total_score),
            score_grade: e.l.score_grade ?? null,
        }));
    return {
        status: best[0]?.status ?? "pending",
        lead_count: rows.length,
        messages_sent: enriched.reduce((n, e) => n + leadMessagesSent(e.l), 0),
        last_activity_at: latest?.act.at ?? null,
        last_activity_label: latest?.act.label ?? "Added",
        campaigns: out,
        leads,
    };
}

export async function loadCampaigns(workspaceId: string): Promise<CampaignRef[]> {
    const rows = (await query(`SELECT id, name, lead_sheet_id FROM campaigns WHERE workspace_id = ? ORDER BY created_at, id`, [workspaceId])) as any[];
    return rows.map((r) => ({ id: r.id, name: r.name || "Untitled campaign", lead_sheet_id: r.lead_sheet_id ?? null }));
}

const mark = (n: number) => Array.from({ length: n }, () => "?").join(",");

/**
 * Summaries for a page: the leads of the given people and the given unlinked leads, in ONE leads query (plus one for the
 * campaign names and one for sheet names, both small). `scopeSql` narrows which leads count (the campaign filter), with
 * its own params. Returns a map keyed by person id, or by `lead:<id>` for an unlinked lead.
 */
export async function loadOutreach(
    workspaceId: string,
    target: { personIds: string[]; leadIds?: string[] },
    scope?: { sql: string; params: (string | number)[] },
): Promise<Map<string, OutreachSummary>> {
    const out = new Map<string, OutreachSummary>();
    const personIds = [...new Set(target.personIds)];
    const leadIds = [...new Set(target.leadIds ?? [])];
    if (personIds.length === 0 && leadIds.length === 0) return out;
    const ors: string[] = [];
    const params: (string | number)[] = [workspaceId];
    if (personIds.length) { ors.push(`l.person_id IN (${mark(personIds.length)})`); params.push(...personIds); }
    if (leadIds.length) { ors.push(`l.id IN (${mark(leadIds.length)})`); params.push(...leadIds); }
    const [rows, campaigns] = (await Promise.all([
        query(
            `SELECT ${LEAD_LIST_COLUMNS}, l.person_id, ls.total_score AS total_score, ls.score_grade AS score_grade
               FROM leads l LEFT JOIN lead_scores ls ON ls.lead_id = l.id
              WHERE l.workspace_id = ? AND (${ors.join(" OR ")})${scope ? ` AND ${scope.sql}` : ""} LIMIT 5000`,
            [...params, ...(scope?.params ?? [])],
        ),
        loadCampaigns(workspaceId),
    ])) as [Row[], CampaignRef[]];
    const sheetIds = [...new Set(rows.map((r) => r.lead_sheet_id).filter(Boolean))] as string[];
    const sheetNames = new Map<string, string>();
    if (sheetIds.length) {
        const sheets = (await query(`SELECT id, name FROM lead_sheets WHERE workspace_id = ? AND id IN (${mark(sheetIds.length)})`, [workspaceId, ...sheetIds])) as any[];
        for (const s of sheets) sheetNames.set(s.id, s.name);
    }
    const wanted = new Set(personIds);
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
        const key = r.person_id && wanted.has(r.person_id) ? r.person_id : `lead:${r.id}`;
        const g = groups.get(key);
        if (g) g.push(r);
        else groups.set(key, [r]);
    }
    for (const [key, group] of groups) out.set(key, summariseLeads(group, campaigns, sheetNames));
    return out;
}
