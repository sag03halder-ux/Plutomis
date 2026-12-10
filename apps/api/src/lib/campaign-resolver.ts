const enableCampaignIdFallback = process.env.ENABLE_CAMPAIGN_ID_FALLBACK !== "false";
function normalizeId(value) {
    if (typeof value !== "string")
        return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}
export function createLeadToCampaignResolver(campaigns) {
    const byCampaignId = new Map();
    const byLeadSheetId = new Map();
    const ambiguousLeadSheetIds = new Set();
    for (const campaign of campaigns) {
        const campaignId = normalizeId(campaign.id);
        const leadSheetId = normalizeId(campaign.leadSheetId);
        if (campaignId) {
            byCampaignId.set(campaignId, campaign);
        }
        if (!leadSheetId)
            continue;
        const existing = byLeadSheetId.get(leadSheetId);
        if (existing && existing.id !== campaignId) {
            ambiguousLeadSheetIds.add(leadSheetId);
            continue;
        }
        byLeadSheetId.set(leadSheetId, campaign);
    }
    function resolve(lead) {
        const leadSheetId = normalizeId(lead.leadSheetId);
        const campaignId = normalizeId(lead.campaignId);
        if (leadSheetId) {
            if (ambiguousLeadSheetIds.has(leadSheetId)) {
                // Two campaigns share this sheet: the sheet cannot say which one, but the lead may carry its own
                // campaign_id. Only when it does not is the lead really ambiguous (it used to be skipped by every cron).
                const own = campaignId ? byCampaignId.get(campaignId) : undefined;
                return own ?? null;
            }
            const campaign = byLeadSheetId.get(leadSheetId);
            if (campaign)
                return campaign;
        }
        if (campaignId && enableCampaignIdFallback) {
            return byCampaignId.get(campaignId) ?? null;
        }
        return null;
    }
    return { resolve, ambiguousLeadSheetIds };
}
