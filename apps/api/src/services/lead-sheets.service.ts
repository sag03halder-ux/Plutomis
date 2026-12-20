/**
 * Lead sheet writes: the one code path of the Lead Sheets routes and Pluto's lead sheet tools. A lead sheet row is the CONFIGURATION of a sheet
 * (name, source type, sender accounts, keywords, filters, target size). Creating or updating one never imports anything: an import is started
 * from the lead sheet page by a person.
 */
import { queryOne, execute } from "@plutomis/db";
import { mapLeadSheetPayloadToRow } from "../lib/map-lead-sheet-payload.js";

/** `extra.icpJson` is the validated icp_config of a Daily ICP leads sheet (the route validates it; a daily sheet cannot be created without one). */
export async function insertLeadSheet(workspaceId: string, payload: any, extra: { icpJson?: string | null } = {}) {
    const id = crypto.randomUUID();
    const sourceType = payload.source_type || payload.type || "manual";
    if (sourceType === "icp_daily" && !extra.icpJson) throw Object.assign(new Error("a Daily ICP leads sheet needs a valid icp_config"), { statusCode: 400 });
    // Build dynamic INSERT to include all provided fields
    const fields = ["id", "name", "workspace_id", "type", "source_type", "lead_count", "created_at", "updated_at"];
    const values = [id, payload.name, workspaceId, sourceType, sourceType, payload.lead_count ?? 0, "NOW()", "NOW()"];
    if (payload.linkedin_account_id) {
        fields.push("linkedin_account_id");
        values.push(payload.linkedin_account_id);
    }
    if (payload.linkedin_account_ids) {
        fields.push("linkedin_account_ids");
        values.push(typeof payload.linkedin_account_ids === "string"
            ? payload.linkedin_account_ids
            : JSON.stringify(payload.linkedin_account_ids));
    }
    if (payload.source_post_id !== undefined) {
        fields.push("source_post_id");
        values.push(payload.source_post_id || null);
    }
    if (payload.post_url !== undefined) {
        fields.push("post_url");
        values.push(payload.post_url || null);
    }
    if (payload.keywords !== undefined) {
        fields.push("keywords");
        values.push(payload.keywords || null);
    }
    if (payload.selected_filters !== undefined) {
        fields.push("selected_filters");
        values.push(payload.selected_filters || null);
    }
    if (payload.search_url !== undefined) {
        fields.push("search_url");
        values.push(payload.search_url || null);
    }
    if (payload.urls !== undefined) {
        fields.push("urls");
        values.push(payload.urls || null);
    }
    if (payload.import_status !== undefined) {
        fields.push("import_status");
        values.push(payload.import_status || "idle");
    }
    if (extra.icpJson) {
        fields.push("icp_config");
        values.push(extra.icpJson);
    }
    const placeholders = values.map((v) => (v === "NOW()" ? "NOW()" : "?")).join(", ");
    await execute(`INSERT INTO lead_sheets (${fields.join(", ")}) VALUES (${placeholders})`, values.filter((v) => v !== "NOW()"));
    const item = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? LIMIT 1`, [id]);
    return { id, row: item };
}

/** Applies the given fields to a sheet of the workspace and returns the stored row. The caller has checked that the sheet exists. */
export async function applyLeadSheetUpdate(workspaceId: string, id: string, payload: any, extra: { icpJson?: string | null } = {}) {
    // mapLeadSheetPayloadToRow returns snake_case keys matching actual DB columns
    const updateData: any = mapLeadSheetPayloadToRow(payload);
    const setClauses = ["updated_at = NOW()"];
    const setValues = [];
    if (updateData.name !== undefined) {
        setClauses.push("name = ?");
        setValues.push(updateData.name);
    }
    if (updateData.type !== undefined) {
        setClauses.push("type = ?");
        setValues.push(updateData.type);
    }
    if (updateData.source_type !== undefined) {
        setClauses.push("source_type = ?");
        setValues.push(updateData.source_type);
    }
    if (updateData.lead_count !== undefined) {
        setClauses.push("lead_count = ?");
        setValues.push(updateData.lead_count);
    }
    if (updateData.campaign_id !== undefined) {
        setClauses.push("campaign_id = ?");
        setValues.push(updateData.campaign_id || null);
    }
    if (updateData.linkedin_account_id !== undefined) {
        setClauses.push("linkedin_account_id = ?");
        setValues.push(updateData.linkedin_account_id || null);
    }
    if (updateData.linkedin_account_ids !== undefined) {
        setClauses.push("linkedin_account_ids = ?");
        setValues.push(JSON.stringify(updateData.linkedin_account_ids));
    }
    if (updateData.source_post_id !== undefined) {
        setClauses.push("source_post_id = ?");
        setValues.push(updateData.source_post_id);
    }
    if (updateData.search_url !== undefined) {
        setClauses.push("search_url = ?");
        setValues.push(updateData.search_url);
    }
    if (updateData.post_url !== undefined) {
        setClauses.push("post_url = ?");
        setValues.push(updateData.post_url);
    }
    if (updateData.sales_nav_url !== undefined) {
        setClauses.push("sales_nav_url = ?");
        setValues.push(updateData.sales_nav_url);
    }
    if (updateData.sales_nav_filters !== undefined) {
        setClauses.push("sales_nav_filters = ?");
        setValues.push(updateData.sales_nav_filters);
    }
    if (updateData.urls !== undefined) {
        setClauses.push("urls = ?");
        setValues.push(updateData.urls);
    }
    if (updateData.keywords !== undefined) {
        setClauses.push("keywords = ?");
        setValues.push(updateData.keywords);
    }
    if (updateData.selected_filters !== undefined) {
        setClauses.push("selected_filters = ?");
        setValues.push(updateData.selected_filters);
    }
    if (updateData.import_status !== undefined) {
        setClauses.push("import_status = ?");
        setValues.push(updateData.import_status);
    }
    if (updateData.import_progress !== undefined) {
        setClauses.push("import_progress = ?");
        setValues.push(updateData.import_progress);
    }
    if (updateData.import_target_count !== undefined) {
        setClauses.push("import_target_count = ?");
        setValues.push(updateData.import_target_count);
    }
    if (updateData.import_last_error !== undefined) {
        setClauses.push("import_last_error = ?");
        setValues.push(updateData.import_last_error);
    }
    if (updateData.leads_at_start_of_import_job !== undefined) {
        setClauses.push("leads_at_start_of_import_job = ?");
        setValues.push(updateData.leads_at_start_of_import_job);
    }
    if (updateData.last_updated !== undefined) {
        setClauses.push("last_updated = ?");
        setValues.push(updateData.last_updated);
    }
    if (extra.icpJson) {
        setClauses.push("icp_config = ?");
        setValues.push(extra.icpJson);
    }
    setValues.push(id);
    setValues.push(workspaceId);
    await execute(`UPDATE lead_sheets SET ${setClauses.join(", ")} WHERE id = ? AND workspace_id = ?`, setValues);
    const item = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? LIMIT 1`, [id]);
    return item;
}
