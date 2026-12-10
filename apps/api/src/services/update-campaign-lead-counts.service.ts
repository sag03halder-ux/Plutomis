import { query, execute } from "@plutomis/db";
export async function updateCampaignLeadCounts(_db, workspaceId) {
    const allCampaigns = await query(`SELECT * FROM campaigns WHERE workspace_id = ?`, [workspaceId]);
    let updatedCount = 0;
    for (const campaign of allCampaigns) {
        const [leadCountResult] = await query(`SELECT COUNT(*) as cnt FROM leads WHERE campaign_id = ?`, [campaign.id]);
        const actualCount = leadCountResult?.cnt ?? 0;
        await execute(`UPDATE campaigns SET total_leads = ?, updated_at = NOW() WHERE id = ?`, [actualCount, campaign.id]);
        updatedCount++;
    }
    return updatedCount;
}
