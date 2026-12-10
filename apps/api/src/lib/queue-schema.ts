/**
 * Queue schema types — plain TypeScript, no Drizzle imports.
 * Used by queue job files to transform DB rows into campaign/lead resolvers.
 */
/** Accepts raw DB rows (snake_case columns) and maps to camelCase */
export function toCampaignRows(rows) {
    return rows.map((c) => ({
        id: c.id,
        workspaceId: c.workspace_id ?? "",
        leadSheetId: c.lead_sheet_id ?? null,
        linkedinAccountId: c.linkedin_account_id ?? null,
        status: c.status ?? null,
        name: c.name ?? "",
    }));
}
/** Accepts raw DB rows (snake_case columns) and maps to camelCase */
export function toLeadRow(lead) {
    return {
        id: lead.id,
        campaignId: lead.campaign_id ?? null,
        leadSheetId: lead.lead_sheet_id ?? null,
    };
}
export function parseDailyMetricsJson(dailyMetrics) {
    if (typeof dailyMetrics === "string") {
        try {
            return JSON.parse(dailyMetrics);
        }
        catch {
            return {};
        }
    }
    if (typeof dailyMetrics === "object" && dailyMetrics !== null) {
        return dailyMetrics;
    }
    return {};
}
export { personalizeMessage as personalizeLeadMessage } from "./personalize-message.js";
