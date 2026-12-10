import { query } from "@plutomis/db";
export async function searchLeadsForLeadSheet(_db, input, log) {
    const { lead_sheet_id, search_query, limit = 100, offset = 0, user_id } = input;
    const leadSheetResults = await query("SELECT * FROM lead_sheets WHERE id = ?", [lead_sheet_id]);
    const leadSheet = leadSheetResults[0];
    if (!leadSheet) {
        throw new Error("Lead sheet not found");
    }
    if (!leadSheet.workspace_id) {
        throw new Error("Lead sheet has no workspace");
    }
    // Workspace ownership check (v1 parity: workspace.owner_user_id === user.$id)
    if (user_id) {
        const workspaceResults = await query("SELECT owner_user_id FROM workspaces WHERE id = ? LIMIT 1", [leadSheet.workspace_id]);
        const workspace = workspaceResults[0];
        if (!workspace || workspace.owner_user_id !== user_id) {
            throw new Error("Unauthorized: Cannot access leads in workspaces you do not own");
        }
    }
    const allLeads = [];
    let cursor = undefined;
    do {
        const result = await query("SELECT * FROM leads WHERE lead_sheet_id = ? LIMIT 1000", [lead_sheet_id]);
        allLeads.push(...result);
        cursor = result.length === 1000 ? result[result.length - 1].id : undefined;
    } while (cursor);
    log.info(`[SEARCH_LEADS] Total leads fetched: ${allLeads.length}`);
    let filteredLeads = allLeads;
    if (search_query && search_query.trim()) {
        const queryStr = search_query.toLowerCase();
        filteredLeads = allLeads.filter((lead) => {
            const name = (lead.name || "").toLowerCase();
            const headline = (lead.headline || "").toLowerCase();
            const profile_url = (lead.profile_url || "").toLowerCase();
            const email = (lead.email || "").toLowerCase();
            const company = (lead.company || "").toLowerCase();
            return (name.includes(queryStr) ||
                headline.includes(queryStr) ||
                profile_url.includes(queryStr) ||
                email.includes(queryStr) ||
                company.includes(queryStr));
        });
        log.info(`[SEARCH_LEADS] Filtered leads count: ${filteredLeads.length}`);
    }
    filteredLeads.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    const paginatedLeads = filteredLeads.slice(offset, offset + limit);
    return {
        leads: paginatedLeads,
        total: filteredLeads.length,
        hasMore: offset + paginatedLeads.length < filteredLeads.length,
    };
}
