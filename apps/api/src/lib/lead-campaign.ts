import { queryOne } from "@plutomis/db";
/**
 * The campaign a lead's activity should be counted against.
 *
 * Leads imported through a lead sheet have leads.campaign_id NULL even though a campaign is bound to
 * that sheet, so campaign_id alone silently drops their activity from the campaign's analytics.
 * Falls back to the sheet's campaign (the active one if several share the sheet, else the most
 * recently updated paused one). Returns undefined when there is none.
 */
export async function resolveCampaignIdForLead(lead) {
    if (!lead)
        return undefined;
    if (lead.campaign_id)
        return lead.campaign_id;
    if (!lead.lead_sheet_id)
        return undefined;
    const row = await queryOne(`SELECT id FROM campaigns WHERE lead_sheet_id = ? AND status IN ('active', 'paused')
      ORDER BY (status = 'active') DESC, updated_at DESC LIMIT 1`, [lead.lead_sheet_id]);
    return row?.id ?? undefined;
}
