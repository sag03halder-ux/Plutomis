function parseJson(value) {
    if (value === null || value === undefined || value === "")
        return null;
    if (typeof value !== "string")
        return value;
    try {
        return JSON.parse(value);
    }
    catch {
        return null;
    }
}
function toIso(value) {
    if (!value)
        return value ?? null;
    return value instanceof Date ? value.toISOString() : String(value);
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatLeadSheetForLegacy(sheet) {
    const createdAt = toIso(sheet.created_at);
    const updatedAt = toIso(sheet.updated_at);
    return {
        id: sheet.id,
        $id: sheet.id,
        workspace_id: sheet.workspace_id,
        campaign_id: sheet.campaign_id,
        name: sheet.name,
        type: sheet.type,
        source_type: sheet.source_type ?? sheet.type,
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
        linkedin_account_id: sheet.linkedin_account_id,
        linkedin_account_ids: sheet.linkedin_account_ids,
        source_post_id: sheet.source_post_id,
        import_status: sheet.import_status,
        import_progress: sheet.import_progress,
        import_target_count: sheet.import_target_count,
        import_last_error: sheet.import_last_error,
        lead_count: sheet.lead_count ?? 0,
        search_url: sheet.search_url,
        post_url: sheet.post_url,
        sales_nav_url: sheet.sales_nav_url,
        sales_nav_filters: sheet.sales_nav_filters,
        urls: sheet.urls,
        keywords: sheet.keywords,
        selected_filters: sheet.selected_filters,
        daily_metrics: sheet.daily_metrics,
        last_updated: toIso(sheet.last_updated),
        icp_config: parseJson(sheet.icp_config),
        icp_last_run_at: toIso(sheet.icp_last_run_at),
        icp_last_run_stats: parseJson(sheet.icp_last_run_stats),
    };
}
