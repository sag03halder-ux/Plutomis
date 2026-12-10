/**
 * The number of people a campaign works on, from the leads table.
 *
 * `campaigns.total_leads` is a counter that importers update by hand, and it drifts (a list that grew after the campaign was
 * made, a delete that did not decrement): a campaign showed 14 people on its page and 56 in the Campaigns list. The Campaigns
 * list counts from the leads table (a campaign that uses a list works on the whole list; one without a list on its own leads),
 * so every read of a campaign row now does the same, and a stored counter that disagrees is corrected in the same call
 * (only the rows that differ). A campaign that is still importing is left alone: the importer owns its counter until it ends.
 */
import { execute, query } from "@plutomis/db";

interface CampaignLike {
    id: string;
    lead_sheet_id?: string | null;
    total_leads?: number | string | null;
    import_status?: string | null;
}

async function groupedCounts(workspaceId: string, column: "lead_sheet_id" | "campaign_id", ids: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const rows = await query<any>(
        `SELECT ${column} AS k, COUNT(*) AS n FROM leads WHERE workspace_id = ? AND ${column} IN (${ids.map(() => "?").join(",")}) GROUP BY ${column}`,
        [workspaceId, ...ids],
    );
    for (const r of rows ?? []) out.set(String(r.k), Number(r.n) || 0);
    return out;
}

/** Real lead totals by campaign id. */
export async function realCampaignLeadTotals(workspaceId: string, campaigns: CampaignLike[]): Promise<Map<string, number>> {
    const sheetIds = [...new Set(campaigns.filter((c) => c.lead_sheet_id).map((c) => String(c.lead_sheet_id)))];
    const looseIds = campaigns.filter((c) => !c.lead_sheet_id).map((c) => String(c.id));
    const [bySheet, byCampaign] = await Promise.all([groupedCounts(workspaceId, "lead_sheet_id", sheetIds), groupedCounts(workspaceId, "campaign_id", looseIds)]);
    const out = new Map<string, number>();
    for (const c of campaigns) out.set(String(c.id), (c.lead_sheet_id ? bySheet.get(String(c.lead_sheet_id)) : byCampaign.get(String(c.id))) ?? 0);
    return out;
}

/** The campaigns with `total_leads` set from the leads table; the stored counter is corrected for the rows that drifted. Never fails the read. */
export async function withRealCampaignLeadCounts<T extends CampaignLike>(workspaceId: string, campaigns: T[], log?: { warn?: (...a: any[]) => void }): Promise<T[]> {
    if (campaigns.length === 0) return campaigns;
    let totals: Map<string, number>;
    try {
        totals = await realCampaignLeadTotals(workspaceId, campaigns);
    } catch (err) {
        log?.warn?.({ err }, "[campaign-lead-counts] could not count the leads");
        return campaigns;
    }
    const drifted: { id: string; n: number }[] = [];
    const out = campaigns.map((c) => {
        if (c.import_status === "in_progress") return c;
        const real = totals.get(String(c.id)) ?? 0;
        if (Number(c.total_leads ?? 0) !== real) drifted.push({ id: String(c.id), n: real });
        return { ...c, total_leads: real };
    });
    for (const d of drifted) {
        try {
            await execute("UPDATE campaigns SET total_leads = ? WHERE id = ? AND workspace_id = ? AND total_leads <> ?", [d.n, d.id, workspaceId, d.n]);
        } catch (err) {
            log?.warn?.({ err, campaign_id: d.id }, "[campaign-lead-counts] could not reconcile total_leads");
        }
    }
    return out;
}
