/**
 * Read models for the Campaigns list and the campaign page (stage R4 of the redesign). Nothing here writes. Every query is scoped by
 * workspace_id; a campaign id of another workspace answers like a missing one (the caller turns null into the same 404).
 *
 * Which leads belong to a campaign follows the Audience tab and the analytics: a campaign bound to a lead sheet owns the leads of
 * that sheet, otherwise the leads tagged with the campaign.
 */
import { query, queryOne } from "@plutomis/db";
import { effectiveDaily } from "../lib/daily-metrics.js";
import { campaignAccountIds, campaignReasons, STUCK_RULES, stuckCutoff, type CampaignReason } from "../lib/campaign-overview.js";

const todayKey = (now: Date) => now.toISOString().slice(0, 10);

function parseJson(value: unknown): any {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

export interface CampaignOverviewRow {
    id: string;
    lead_counts: { total: number; by_status: Record<string, number> };
    /** Sends of this campaign on the current UTC day (campaign_metrics). */
    sent_today: { invites: number; messages: number; inmails: number };
    /** Invites the campaign's usable sender accounts may still send today in total (their daily connection budget), or null without a sender. */
    invite_capacity_today: number | null;
    last_send_at: string | null;
    reasons: CampaignReason[];
    senders: Array<{ id: string; name: string; status: string | null; picture: string | null }>;
}

export async function buildCampaignOverview(workspaceId: string, now: Date = new Date()): Promise<CampaignOverviewRow[]> {
    const campaigns: any[] = await query(
        `SELECT id, status, lead_sheet_id, linkedin_account_id, linkedin_account_ids, working_hours, schedule_timezone, flow_settings, follow_up_messages, start_date
           FROM campaigns WHERE workspace_id = ?`,
        [workspaceId],
    );
    if (campaigns.length === 0) return [];
    const accounts: any[] = await query(
        `SELECT id, account_name, status, profile_picture_url, daily_metrics, weekly_connection_limit FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?)`,
        [workspaceId],
    );

    // Lead counts per status and the newest send, grouped once for the sheet-bound campaigns and once for the others.
    const sheetIds = [...new Set(campaigns.filter((c) => c.lead_sheet_id).map((c) => c.lead_sheet_id))];
    const looseIds = campaigns.filter((c) => !c.lead_sheet_id).map((c) => c.id);
    const stats = new Map<string, { by: Record<string, number>; last: Date | null }>();
    const take = (key: string, r: any) => {
        const e = stats.get(key) ?? { by: {}, last: null };
        e.by[r.status ?? "pending"] = (e.by[r.status ?? "pending"] ?? 0) + (Number(r.n) || 0);
        for (const v of [r.a, r.b, r.c]) {
            if (!v) continue;
            const d = new Date(v);
            if (!Number.isNaN(d.getTime()) && (!e.last || d > e.last)) e.last = d;
        }
        stats.set(key, e);
    };
    const selectStats = (col: string, ids: string[]) =>
        query(
            `SELECT ${col} AS k, status, COUNT(*) AS n, MAX(sent_date) AS a, MAX(last_follow_up_date) AS b, MAX(inmail_sent_date) AS c
               FROM leads WHERE workspace_id = ? AND ${col} IN (${ids.map(() => "?").join(",")}) GROUP BY ${col}, status`,
            [workspaceId, ...ids],
        );
    if (sheetIds.length) for (const r of (await selectStats("lead_sheet_id", sheetIds)) as any[]) take(`s:${r.k}`, r);
    if (looseIds.length) for (const r of (await selectStats("campaign_id", looseIds)) as any[]) take(`c:${r.k}`, r);

    const metricRows: any[] = await query(`SELECT campaign_id, daily_metrics FROM campaign_metrics WHERE workspace_id = ?`, [workspaceId]);
    const today = todayKey(now);
    const sentToday = new Map<string, { invites: number; messages: number; inmails: number }>();
    for (const m of metricRows) {
        const arr = parseJson(m.daily_metrics);
        const entry = Array.isArray(arr) ? arr.find((e) => String(e?.date ?? "").slice(0, 10) === today) : null;
        if (entry) sentToday.set(m.campaign_id, { invites: Number(entry.invites_sent) || 0, messages: Number(entry.messages_sent) || 0, inmails: Number(entry.inmails) || 0 });
    }

    return campaigns.map((c) => {
        const st = stats.get(c.lead_sheet_id ? `s:${c.lead_sheet_id}` : `c:${c.id}`) ?? { by: {}, last: null };
        const total = Object.values(st.by).reduce((a, b) => a + b, 0);
        const ids = campaignAccountIds(c);
        const assigned = ids.map((id) => accounts.find((a) => a.id === id)).filter(Boolean);
        const usable = assigned.filter((a: any) => a.status === "active");
        return {
            id: c.id,
            lead_counts: { total, by_status: st.by },
            sent_today: sentToday.get(c.id) ?? { invites: 0, messages: 0, inmails: 0 },
            invite_capacity_today: usable.length ? usable.reduce((sum: number, a: any) => sum + effectiveDaily(a, "connection", { warn: () => {} }), 0) : null,
            last_send_at: st.last ? st.last.toISOString() : null,
            reasons: campaignReasons({ campaign: c, accounts, leadTotal: total, byStatus: st.by, lastSendAt: st.last, now }),
            senders: ids.map((id) => {
                const a = accounts.find((x) => x.id === id);
                return { id, name: a?.account_name ?? "Unknown account", status: a?.status ?? null, picture: a?.profile_picture_url ?? null };
            }),
        };
    });
}

export interface StuckGroup {
    code: string;
    label: string;
    status: string;
    count: number;
    samples: Array<{ id: string; name: string; headline: string | null; since: string | null }>;
}

/** Leads of one campaign that have sat in a status longer than makes sense. Null when the campaign is not in the workspace. */
export async function buildStuckLeads(workspaceId: string, campaignId: string, now: Date = new Date()): Promise<{ total: number; groups: StuckGroup[] } | null> {
    const campaign = await queryOne(`SELECT id, lead_sheet_id, flow_settings FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId]);
    if (!campaign) return null;
    const scope = campaign.lead_sheet_id ? { sql: "lead_sheet_id = ?", param: campaign.lead_sheet_id } : { sql: "campaign_id = ?", param: campaignId };
    const flow = parseJson(campaign.flow_settings);
    const followUpOff = Array.isArray(flow) && flow.some((s) => s?.id === "follow_up" && s?.isActive === false);
    const groups: StuckGroup[] = [];
    for (const rule of STUCK_RULES) {
        // With the Follow-up step switched off, accepted leads are not waiting for a message.
        if (rule.code === "accepted_no_message" && followUpOff) continue;
        const cutoff = stuckCutoff(rule, now);
        const params = [workspaceId, scope.param, ...(cutoff ? [cutoff] : [])];
        const where = `workspace_id = ? AND ${scope.sql} AND ${rule.sql}`;
        const row = await queryOne(`SELECT COUNT(*) AS n FROM leads WHERE ${where}`, params);
        const count = Number(row?.n ?? 0);
        if (count === 0) continue;
        const sample: any[] = await query(
            `SELECT id, name, headline, COALESCE(sent_date, accepted_date, updated_at) AS since FROM leads WHERE ${where} ORDER BY updated_at ASC LIMIT 3`,
            params,
        );
        groups.push({
            code: rule.code,
            label: rule.label,
            status: rule.status,
            count,
            samples: sample.map((s) => ({ id: s.id, name: s.name, headline: s.headline ?? null, since: s.since ? new Date(s.since).toISOString() : null })),
        });
    }
    return { total: groups.reduce((a, g) => a + g.count, 0), groups };
}
