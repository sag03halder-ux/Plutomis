import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { syncLeadSheetToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { plainLinkedInMessage } from "../lib/provider-errors.js";
function mapConnectionToLead(connection, leadSheetId, workspaceId, assignedAccountId) {
    // profile_id is NOT NULL. Unipile's connections endpoint returns:
    //   - member_id     = real LinkedIn `ACoAA...` ID  (use this for downstream Unipile calls)
    //   - member_urn    = `urn:li:fsd_profile:ACoAA...`
    //   - public_identifier = vanity slug (`jad-tarifi`) — only for profile URLs
    // V1 used the real LinkedIn ID here. V2 had this swapped to public_identifier first,
    // which broke every downstream Unipile worker (react-to-post, send-connection, etc.)
    // with 422 invalid_recipient. Restore V1 precedence.
    const rawProfileId = (connection.member_id || connection.member_urn || connection.public_identifier || "");
    const profileId = rawProfileId || crypto.randomUUID();
    const firstName = String(connection.first_name || "");
    const lastName = String(connection.last_name || "");
    const fullName = [firstName, lastName].filter(Boolean).join(" ") || "Unknown";
    const publicId = connection.public_identifier;
    const profileUrl = publicId
        ? `https://linkedin.com/in/${publicId}`
        : connection.public_profile_url || "";
    const now = new Date();
    return {
        lead_sheet_id: leadSheetId,
        campaign_id: null,
        workspace_id: workspaceId,
        profile_id: profileId, // always non-empty — guaranteed by fallback UUID above
        name: fullName,
        first_name: firstName,
        last_name: lastName,
        linkedin_url: profileUrl,
        profile_picture: connection.profile_picture_url || null,
        location: "",
        title: String(connection.headline || ""),
        status: "accepted",
        connection_status: "connected",
        linkedin_account_id: assignedAccountId,
        member_urn: connection.member_urn || null,
        accepted_date: now,
        process_step: "follow_up_message",
        shared_connections_count: 0,
    };
}
export async function importExistingConnections(_db, input, log) {
    const { lead_sheet_id, account_id } = input;
    const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [lead_sheet_id]);
    if (!leadSheet) {
        return { success: false, error: `Lead sheet not found: ${lead_sheet_id}`, error_code: "lead_sheet_not_found" };
    }
    const workspaceId = leadSheet.workspace_id;
    const assignedAccountId = leadSheet.linkedin_account_id || null;
    // The frontend may send either the internal linkedin_accounts.id (UUID) or
    // Unipile's own account_id string. Resolve to the row so we can call
    // Unipile with the identifier it understands.
    let accountRow = await queryOne("SELECT id, account_id, status FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account_id]);
    if (!accountRow) {
        accountRow = await queryOne("SELECT id, account_id, status FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ?) LIMIT 1", [account_id]);
    }
    if (!accountRow) {
        return { success: false, error: `LinkedIn account not found: ${account_id}`, error_code: "account_not_found" };
    }
    const unipileAccountId = accountRow.account_id;
    if (!unipileAccountId) {
        return { success: false, error: "This LinkedIn account is not fully connected. Reconnect it and try again.", error_code: "account_not_linked" };
    }
    await execute("UPDATE lead_sheets SET import_status = ?, import_progress = ? WHERE id = ?", ["in_progress", 0, lead_sheet_id]);
    await syncLeadSheetToAppwrite({ lead_sheet_id, import_status: "in_progress", import_progress: 0 }, log);
    const { apiKey, apiUrl } = getUnipileConfig();
    log.info({ lead_sheet_id, account_id, unipileAccountId }, "[IMPORT_CONNECTIONS] Starting import");
    const allConnections = [];
    let cursor = null;
    let hasMore = true;
    while (hasMore) {
        const url = new URL(`${apiUrl}/api/v1/users/relations`);
        url.searchParams.set("account_id", unipileAccountId);
        url.searchParams.set("relation_type", "connections");
        url.searchParams.set("limit", "1000");
        if (cursor)
            url.searchParams.set("cursor", cursor);
        const response = await fetch(url.toString(), {
            method: "GET",
            headers: { accept: "application/json", "X-API-KEY": apiKey },
        });
        if (!response.ok) {
            const errorText = await response.text();
            log?.error?.({ status: response.status, detail: errorText.slice(0, 2000) }, "[IMPORT_CONNECTIONS] LinkedIn refused the connections list");
            const errorMsg = plainLinkedInMessage(response.status);
            await execute("UPDATE lead_sheets SET import_status = ?, import_last_error = ? WHERE id = ?", ["failed", errorMsg, lead_sheet_id]);
            await syncLeadSheetToAppwrite({ lead_sheet_id, import_status: "failed", import_last_error: errorMsg }, log);
            return { success: false, error: errorMsg, error_code: "unipile_error", unipile_status: response.status, import_status: "failed" };
        }
        const data = await response.json();
        const items = Array.isArray(data.items) ? data.items : [];
        allConnections.push(...items);
        cursor = data.cursor || null;
        hasMore = !!cursor && items.length > 0;
    }
    log.info({ count: allConnections.length }, "[IMPORT_CONNECTIONS] Fetched all connections");
    const existingRows = await queryOne(`SELECT GROUP_CONCAT(profile_id) as ids FROM leads WHERE lead_sheet_id = ? AND profile_id IS NOT NULL AND profile_id != ''`, [lead_sheet_id]);
    const existingProfileIds = new Set(existingRows?.ids ? existingRows.ids.split(",").filter(Boolean) : []);
    const getConnectionProfileId = (connection) => (connection.member_id || connection.member_urn || connection.public_identifier || "");
    const uniqueConnections = allConnections.filter((conn) => {
        const pid = getConnectionProfileId(conn);
        return pid && !existingProfileIds.has(pid);
    });
    const newLeads = uniqueConnections.map((conn) => mapConnectionToLead(conn, lead_sheet_id, workspaceId, assignedAccountId));
    log.info({ new: newLeads.length, duplicates: allConnections.length - newLeads.length }, "[IMPORT_CONNECTIONS] Deduplicated");
    let importedCount = 0;
    const batchSize = 50;
    const appwriteLeads = [];
    for (let i = 0; i < newLeads.length; i += batchSize) {
        const batch = newLeads.slice(i, i + batchSize);
        for (const lead of batch) {
            try {
                const leadId = crypto.randomUUID();
                await execute(`INSERT INTO leads (id, lead_sheet_id, campaign_id, workspace_id, profile_id, name, first_name, last_name, profile_url, profile_picture_url, location, headline, status, connection_status, assigned_account_id, member_urn, accepted_date, process_step, shared_connections_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
                    leadId,
                    lead.lead_sheet_id,
                    lead.campaign_id,
                    lead.workspace_id,
                    lead.profile_id,
                    lead.name,
                    lead.first_name,
                    lead.last_name,
                    lead.profile_url || lead.linkedin_url || "",
                    lead.profile_picture_url || lead.profile_picture || null,
                    lead.location,
                    lead.title,
                    lead.status,
                    lead.connection_status,
                    lead.linkedin_account_id,
                    lead.member_urn,
                    lead.accepted_date,
                    lead.process_step,
                    lead.shared_connections_count,
                ]);
                if (lead.profile_id)
                    existingProfileIds.add(lead.profile_id);
                importedCount++;
                appwriteLeads.push({
                    profile_id: lead.profile_id,
                    name: lead.name,
                    first_name: lead.first_name,
                    last_name: lead.last_name,
                    profile_url: lead.profile_url || lead.linkedin_url || "",
                    profile_picture_url: lead.profile_picture_url || lead.profile_picture || null,
                    location: lead.location,
                    headline: lead.title,
                    status: lead.status,
                    lead_sheet_id: lead.lead_sheet_id,
                    campaign_id: lead.campaign_id,
                    workspace_id: lead.workspace_id,
                    linkedin_account_id: lead.linkedin_account_id,
                    member_urn: lead.member_urn,
                    accepted_date: lead.accepted_date instanceof Date ? lead.accepted_date.toISOString() : lead.accepted_date,
                    process_step: lead.process_step,
                    shared_connections_count: lead.shared_connections_count,
                });
            }
            catch (createErr) {
                log.warn({ error: createErr.message, profileId: lead.profile_id }, "[IMPORT_CONNECTIONS] Failed to create lead");
            }
        }
    }
    // Sync to Appwrite (dual-write)
    if (appwriteLeads.length > 0) {
        await syncLeadsToAppwrite(appwriteLeads, lead_sheet_id, log);
    }
    const currentLeadCount = leadSheet.lead_count || 0;
    const newLeadCount = currentLeadCount + importedCount;
    await execute("UPDATE lead_sheets SET lead_count = ?, import_status = ?, import_progress = ? WHERE id = ?", [newLeadCount, "completed", 100, lead_sheet_id]);
    await syncLeadSheetToAppwrite({ lead_sheet_id, import_status: "completed", import_progress: 100, lead_count: newLeadCount }, log);
    log.info({ importedCount, total: newLeadCount }, "[IMPORT_CONNECTIONS] Import completed");
    return {
        success: true,
        imported_count: importedCount,
        duplicates_skipped: allConnections.length - newLeads.length,
    };
}
