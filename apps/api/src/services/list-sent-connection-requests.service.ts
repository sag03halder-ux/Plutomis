import { execute, query, queryOne } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
function sheetCampaignId(leadSheet) {
    const id = leadSheet?.campaign_id;
    return id != null && id !== "" ? String(id) : null;
}
function mapSentInvitationToLead(invitation, leadSheet) {
    const profileId = (invitation.invited_user_public_id ||
        invitation.invited_user_id ||
        invitation.invited_user ||
        invitation.id);
    const fullName = String(invitation.invited_user || "Unknown");
    const nameParts = fullName.split(" ");
    const now = new Date().toISOString();
    const specifics = (invitation.specifics || {});
    const mapped = {
        leadSheetId: leadSheet.id,
        workspaceId: leadSheet.workspace_id,
        profileId: profileId || null,
        fullName,
        firstName: nameParts[0] || "",
        lastName: nameParts.slice(1).join(" ") || "",
        linkedinUrl: profileId ? `https://linkedin.com/in/${profileId}` : "",
        profilePicture: null,
        location: "",
        title: String(invitation.invited_user_description || ""),
        status: "connection_sent",
        linkedinAccountId: leadSheet.linkedin_account_id || null,
        invitationId: String(invitation.id || ""),
        invitationSharedSecret: specifics.shared_secret ? String(specifics.shared_secret) : null,
    };
    const linkedCampaignId = sheetCampaignId(leadSheet);
    if (linkedCampaignId) {
        mapped.campaignId = linkedCampaignId;
    }
    return mapped;
}
export async function listSentConnectionRequests(_db, input, log) {
    const { account_id, cursor, limit = 50, lead_sheet_id } = input;
    // Resolve the caller's account_id (may be DB UUID or Unipile id string) to the
    // Unipile-hosted account id. Without this, passing the DB UUID causes a
    // Unipile 404 "resource_not_found".
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, input.workspace_id);
    const allItems = [];
    let nextCursor = cursor || null;
    let hasMore = true;
    while (hasMore) {
        const params = new URLSearchParams({ account_id: unipileAccountId, limit: String(limit) });
        if (nextCursor)
            params.set("cursor", nextCursor);
        const data = await (async () => {
            const { apiKey, apiUrl } = getUnipileConfig();
            const url = `${apiUrl}/api/v1/users/invite/sent?${params.toString()}`;
            const response = await fetch(url, {
                method: "GET",
                headers: { accept: "application/json", "X-API-KEY": apiKey },
            });
            if (!response.ok) {
                const text = await response.text();
                throw new LinkedInServiceError(response.status, text);
            }
            return response.json();
        })();
        allItems.push(...(data.items || []));
        nextCursor = data.cursor || null;
        hasMore = !!nextCursor && (data.items?.length || 0) > 0;
    }
    log.info({ count: allItems.length, lead_sheet_id }, "[LIST_SENT_REQUESTS] Fetched all invitations");
    if (!lead_sheet_id) {
        return {
            success: true,
            count: allItems.length,
            invitations: allItems,
            data: { items: allItems, cursor: nextCursor, has_more: hasMore },
        };
    }
    const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [lead_sheet_id]);
    if (!leadSheet) {
        return { success: false, error: `Lead sheet not found: ${lead_sheet_id}` };
    }
    const workspaceId = leadSheet.workspace_id;
    const assignedAccountId = leadSheet.linkedin_account_id || null;
    await execute("UPDATE lead_sheets SET import_status = ?, import_progress = ? WHERE id = ?", ["in_progress", 0, lead_sheet_id]);
    try {
        const existingLeads = await query("SELECT profile_id FROM leads WHERE lead_sheet_id = ?", [lead_sheet_id]);
        const existingProfileIds = new Set(existingLeads.map((l) => l.profile_id).filter(Boolean));
        const getProfileId = (invitation) => (invitation.invited_user_public_id ||
            invitation.invited_user_id ||
            invitation.invited_user ||
            invitation.id);
        const newLeads = allItems
            .map((inv) => mapSentInvitationToLead(inv, leadSheet))
            .filter((lead) => {
            const pid = lead.profileId;
            return pid && !existingProfileIds.has(pid);
        });
        log.info({ new: newLeads.length, duplicates: allItems.length - newLeads.length }, "[LIST_SENT_REQUESTS] Deduplicated");
        let importedCount = 0;
        for (const lead of newLeads) {
            try {
                // V1 inserts ALL leads regardless of campaign_id association - removed check that skipped leads without campaignId
                await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, name, first_name, last_name, profile_url, profile_picture_url, location, headline, status, assigned_account_id, invitation_id, invitation_shared_secret, process_step, sent_date, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    crypto.randomUUID(),
                    lead.campaignId || null,
                    lead.leadSheetId,
                    lead.workspaceId,
                    lead.profileId,
                    lead.fullName,
                    lead.firstName,
                    lead.lastName,
                    lead.linkedinUrl,
                    lead.profilePictureUrl || lead.profilePicture || null,
                    lead.location,
                    lead.title,
                    lead.status,
                    lead.linkedinAccountId,
                    lead.invitationId,
                    lead.invitationSharedSecret,
                    "wait_acceptance", // process_step - matches v1 behavior
                    new Date(), // sent_date - matches v1 behavior
                    new Date(),
                ]);
                existingProfileIds.add(lead.profileId);
                importedCount++;
            }
            catch (createErr) {
                log.warn({ error: createErr.message, profileId: lead.linkedinProfileId }, "[LIST_SENT_REQUESTS] Failed to create lead");
            }
        }
        const currentLeadCount = leadSheet.lead_count || 0;
        const newLeadCount = currentLeadCount + importedCount;
        await execute("UPDATE lead_sheets SET lead_count = ?, import_status = ?, import_progress = ? WHERE id = ?", [newLeadCount, "completed", 100, lead_sheet_id]);
        log.info({ importedCount, total: newLeadCount }, "[LIST_SENT_REQUESTS] Import completed");
        return {
            success: true,
            count: allItems.length,
            imported_count: importedCount,
            duplicate_count: allItems.length - newLeads.length,
            total_lead_sheet_leads: newLeadCount,
            invitations: allItems,
            data: { items: allItems, cursor: nextCursor, has_more: hasMore },
        };
    }
    catch (importError) {
        await execute("UPDATE lead_sheets SET import_status = ?, import_last_error = ? WHERE id = ?", ["failed", importError.message || "Import failed", lead_sheet_id]);
        throw importError;
    }
}
