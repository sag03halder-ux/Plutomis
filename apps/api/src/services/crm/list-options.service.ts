/**
 * POST /crm/people/list-options: what the People filter pickers need in one call.
 *
 *   lists   the workspace's lead sheets ("lists"): name, lead count, the campaigns attached to each (with status) and the
 *           list's own state (active when an attached campaign is active, not_active when only other campaigns are
 *           attached, no_campaign when none is). `campaign` is the campaign to show: the active one if there is one,
 *           else the most recently updated.
 *   campaigns  EVERY campaign of the workspace (not only those attached to a sheet) with its status and lead count, for the
 *           Outreach rail's "Campaigns" list. The count follows the filter rule of lead-scope.ts: a campaign with a lead sheet
 *           counts the leads of that sheet, one without counts leads.campaign_id = it. `truncated` covers both lists.
 *   states  lead counts per campaign state ("Active campaigns 1,240 leads"), counted with the SAME state SQL the filters
 *           use (lead-scope.ts), so a picker number equals the Outreach counter the filter then shows. Lead counts only:
 *           distinct people would need a second scan (a person can sit in two states) and the picker does not show them.
 *
 * Members do not count leads of hidden people, like every other CRM count. The result is cached in memory for a few
 * seconds per workspace and role class, which absorbs a page being opened by a whole team and the picker re-opening; the
 * client caches it again for a minute. Queries: sheets and campaigns (small), one grouped scan of leads by sheet, one
 * grouped scan of leads by state; every statement is scoped by workspace_id.
 */
import { query } from "@plutomis/db";
import { isAdmin, type CrmContext } from "./common.js";
import { campaignStateCaseSql, CAMPAIGN_STATES, type CampaignState } from "./lead-scope.js";

export const MAX_LIST_OPTIONS = 500;
export const OPTIONS_TTL_MS = 20_000;

export type ListOption = {
    id: string;
    name: string;
    lead_count: number;
    campaign: { id: string; name: string; status: string } | null;
    campaigns: { id: string; name: string; status: string }[];
    state: CampaignState;
};
export type CampaignOption = { id: string; name: string; status: string; lead_sheet_id: string | null; lead_count: number };
export type ListOptions = {
    lists: ListOption[];
    campaigns: CampaignOption[];
    states: Record<CampaignState, { leads: number }>;
    truncated: boolean;
};

const cache = new Map<string, { at: number; value: ListOptions }>();
export const clearListOptionsCache = () => cache.clear();

const ts = (v: unknown) => (v ? new Date(v as string).getTime() || 0 : 0);

export async function listOptions(ctx: CrmContext, now = Date.now()): Promise<ListOptions> {
    const key = `${ctx.workspaceId}:${isAdmin(ctx) ? "a" : "m"}`;
    const hit = cache.get(key);
    if (hit && now - hit.at < OPTIONS_TTL_MS) return hit.value;

    // members do not count leads of hidden people (admins skip the people join: 75 ms against 190 ms on 12,000 leads)
    const people = isAdmin(ctx) ? "" : " LEFT JOIN people p ON p.id = l.person_id AND p.workspace_id = l.workspace_id AND p.merged_into IS NULL";
    const hidden = isAdmin(ctx) ? "" : " AND (p.id IS NULL OR p.hidden = 0)";
    const [sheets, campaigns, counts, stateRows, byCampaign] = (await Promise.all([
        query(`SELECT id, name FROM lead_sheets WHERE workspace_id = ? ORDER BY name, id LIMIT ?`, [ctx.workspaceId, MAX_LIST_OPTIONS + 1]),
        query(`SELECT id, name, status, lead_sheet_id, updated_at FROM campaigns WHERE workspace_id = ?`, [ctx.workspaceId]),
        query(`SELECT lead_sheet_id, COUNT(*) AS n FROM leads WHERE workspace_id = ? GROUP BY lead_sheet_id`, [ctx.workspaceId]),
        query(
            `SELECT ${campaignStateCaseSql("l")} AS st, COUNT(*) AS leads FROM leads l${people} WHERE l.workspace_id = ?${hidden} GROUP BY st`,
            [ctx.workspaceId],
        ),
        query(`SELECT campaign_id, COUNT(*) AS n FROM leads WHERE workspace_id = ? AND campaign_id IS NOT NULL AND campaign_id <> '' GROUP BY campaign_id`, [ctx.workspaceId]),
    ])) as any[][];

    const countBySheet = new Map<string, number>(counts.map((r) => [r.lead_sheet_id, Number(r.n) || 0]));
    const bySheet = new Map<string, any[]>();
    for (const c of campaigns) {
        if (!c.lead_sheet_id) continue;
        const g = bySheet.get(c.lead_sheet_id);
        if (g) g.push(c);
        else bySheet.set(c.lead_sheet_id, [c]);
    }
    const countByCampaign = new Map<string, number>(byCampaign.map((r) => [r.campaign_id, Number(r.n) || 0]));
    const campaignOptions: CampaignOption[] = [...campaigns]
        .map((c) => ({
            id: c.id as string,
            name: (c.name as string) || "Untitled campaign",
            status: (c.status as string) || "draft",
            lead_sheet_id: (c.lead_sheet_id as string | null) ?? null,
            lead_count: c.lead_sheet_id ? countBySheet.get(c.lead_sheet_id) ?? 0 : countByCampaign.get(c.id) ?? 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const truncated = sheets.length > MAX_LIST_OPTIONS || campaignOptions.length > MAX_LIST_OPTIONS;
    const lists: ListOption[] = sheets.slice(0, MAX_LIST_OPTIONS).map((s) => {
        const attached = (bySheet.get(s.id) ?? []).sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || ts(b.updated_at) - ts(a.updated_at) || String(a.id).localeCompare(String(b.id)));
        const ref = (c: any) => ({ id: c.id as string, name: (c.name as string) || "Untitled campaign", status: (c.status as string) || "draft" });
        const state: CampaignState = attached.length === 0 ? "no_campaign" : attached.some((c) => c.status === "active") ? "active" : "not_active";
        return { id: s.id, name: s.name || "Untitled list", lead_count: countBySheet.get(s.id) ?? 0, campaign: attached[0] ? ref(attached[0]) : null, campaigns: attached.map(ref), state };
    });
    const states = Object.fromEntries(CAMPAIGN_STATES.map((s) => [s, { leads: 0 }])) as ListOptions["states"];
    for (const r of stateRows) if (r.st && r.st in states) states[r.st as CampaignState] = { leads: Number(r.leads) || 0 };

    const value = { lists, campaigns: campaignOptions.slice(0, MAX_LIST_OPTIONS), states, truncated };
    cache.set(key, { at: now, value });
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    return value;
}
