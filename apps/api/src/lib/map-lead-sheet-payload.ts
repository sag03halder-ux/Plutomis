function parseJsonField(value) {
    if (value === undefined || value === null || value === "")
        return undefined;
    if (typeof value === "string") {
        try {
            return JSON.parse(value);
        }
        catch {
            return value;
        }
    }
    return value;
}
/**
 * Maps frontend camelCase/snake_case payload to a flat object whose keys
 * match the ACTUAL MySQL column names in the `lead_sheets` table.
 *
 * DB columns (verify against create-mariadb-schema.sql):
 *   id, workspace_id, name, type, source_type, campaign_id,
 *   linkedin_account_id, linkedin_account_ids, source_post_id,
 *   search_url, post_url, sales_nav_url, sales_nav_filters, urls, keywords,
 *   selected_filters, import_status, import_progress, import_target_count,
 *   import_last_error, lead_count, leads_at_start_of_import_job,
 *   daily_metrics, last_updated, import_last_updated,
 *   created_at, updated_at
 */
export function mapLeadSheetPayloadToRow(payload) {
    const row = {};
    if (payload.name !== undefined)
        row.name = String(payload.name);
    if (payload.type !== undefined)
        row.type = String(payload.type);
    if (payload.source_type !== undefined) {
        row.source_type = String(payload.source_type);
        if (payload.type === undefined)
            row.type = String(payload.source_type);
    }
    if (payload.campaign_id !== undefined)
        row.campaign_id = payload.campaign_id || null;
    if (payload.linkedin_account_id !== undefined) {
        row.linkedin_account_id = payload.linkedin_account_id || null;
    }
    if (payload.linkedin_account_ids !== undefined) {
        row.linkedin_account_ids = parseJsonField(payload.linkedin_account_ids);
    }
    if (payload.source_post_id !== undefined)
        row.source_post_id = String(payload.source_post_id) || null;
    if (payload.search_url !== undefined)
        row.search_url = String(payload.search_url) || null;
    if (payload.post_url !== undefined)
        row.post_url = String(payload.post_url) || null;
    if (payload.sales_nav_url !== undefined)
        row.sales_nav_url = String(payload.sales_nav_url) || null;
    if (payload.sales_nav_filters !== undefined) {
        const parsed = parseJsonField(payload.sales_nav_filters);
        row.sales_nav_filters = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
    }
    if (payload.urls !== undefined)
        row.urls = payload.urls;
    if (payload.keywords !== undefined) {
        row.keywords =
            typeof payload.keywords === "string"
                ? payload.keywords
                : JSON.stringify(payload.keywords);
    }
    if (payload.selected_filters !== undefined) {
        const parsed = parseJsonField(payload.selected_filters);
        row.selected_filters = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
    }
    if (payload.import_status !== undefined)
        row.import_status = String(payload.import_status);
    if (payload.import_progress !== undefined) {
        row.import_progress = Number(payload.import_progress) || 0;
    }
    if (payload.import_target_count !== undefined) {
        row.import_target_count =
            payload.import_target_count === null
                ? null
                : Number(payload.import_target_count);
    }
    if (payload.import_last_error !== undefined) {
        row.import_last_error = String(payload.import_last_error) || null;
    }
    if (payload.lead_count !== undefined)
        row.lead_count = Number(payload.lead_count) || 0;
    if (payload.leads_at_start_of_import_job !== undefined) {
        row.leads_at_start_of_import_job = Number(payload.leads_at_start_of_import_job) || 0;
    }
    if (payload.daily_metrics !== undefined) {
        row.daily_metrics = parseJsonField(payload.daily_metrics);
    }
    if (payload.last_updated !== undefined)
        row.last_updated = payload.last_updated;
    return row;
}
