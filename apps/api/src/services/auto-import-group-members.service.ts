import { randomUUID } from "node:crypto";
import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { getProfileIdFromProfile, filterByLeadSheetProfileDedup, markProfileImported, loadLeadSheetProfileIds, } from "./lib/lead-dedup.js";
import { syncLeadSheetToAppwrite, syncCampaignToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const buildLeadFromProfile = (profile, campaignId, leadSheetId, workspaceId) => {
    const profileId = profile.id || profile.profile_id || profile.member_urn || "";
    const fullName = String(profile.name || "");
    const nameParts = fullName.split(" ");
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";
    const profileUrl = String(profile.profile_url || "");
    const linkedinProfileId = profileId ? String(profileId) : null;
    return {
        campaign_id: campaignId,
        lead_sheet_id: leadSheetId || null,
        workspace_id: workspaceId,
        profile_id: linkedinProfileId,
        member_urn: profile.member_urn || null,
        full_name: fullName,
        first_name: firstName,
        last_name: lastName,
        profile_url: profileUrl,
        linkedin_url: profileUrl || (linkedinProfileId ? `https://www.linkedin.com/in/${linkedinProfileId}` : ""),
        profile_picture_url: profile.profile_picture_url || "",
        location: profile.location || "",
        headline: profile.headline || "",
        occupation: profile.occupation || profile.headline || "",
        current_company: profile.current_company || "",
        shared_connections_count: typeof profile.shared_connections_count === "number" ? profile.shared_connections_count : 0,
        status: "pending",
        has_connection_note: false,
    };
};
export async function autoImportGroupMembers(_db, input, log) {
    const { target_count, search_params, campaign_id, lead_sheet_id } = input;
    if (!campaign_id && !lead_sheet_id) {
        throw new Error("Either campaign_id or lead_sheet_id is required");
    }
    // `workspace_id` (every request path passes the verified one): only a list or campaign of that workspace is a target. Without it
    // a campaign_id that is really another customer's lead sheet id fell back to lead_sheets and the leads went into their list.
    const inWs = input.workspace_id ? " AND workspace_id = ?" : "";
    const wsArgs = (id: string) => (input.workspace_id ? [id, input.workspace_id] : [id]);
    let targetEntity = null;
    let workspaceId = null;
    let isLeadSheet = false;
    let entityId = null;
    let startingLeadCount = 0;
    let entityCollection = null;
    if (lead_sheet_id) {
        isLeadSheet = true;
        entityId = lead_sheet_id;
        entityCollection = "leadSheets";
        targetEntity = await queryOne(`SELECT * FROM lead_sheets WHERE id = ?${inWs} LIMIT 1`, wsArgs(lead_sheet_id));
        if (!targetEntity) {
            throw new Error("Lead sheet not found");
        }
        workspaceId = targetEntity.workspace_id;
        startingLeadCount = targetEntity.lead_count || 0;
    }
    else if (campaign_id) {
        entityId = campaign_id;
        entityCollection = "campaigns";
        targetEntity = await queryOne(`SELECT * FROM campaigns WHERE id = ?${inWs} LIMIT 1`, wsArgs(campaign_id));
        if (!targetEntity) {
            throw new Error("Campaign not found");
        }
        workspaceId = targetEntity.workspace_id;
        startingLeadCount = targetEntity.total_leads || 0;
    }
    if (!entityId || !workspaceId || !entityCollection) {
        throw new Error("Failed to resolve entity");
    }
    // Resolve the caller's account_id (DB UUID) to Unipile's hosted account id BEFORE running the background loop (the loop captures
    // it via closure). Only an account of the target's own workspace: the members are read through that LinkedIn session.
    const { unipileAccountId } = await resolveUnipileAccountId(search_params.account_id, workspaceId);
    const { apiKey, apiUrl } = getUnipileConfig();
    const updateData = {
        import_status: "in_progress",
        import_progress: 0,
        import_target_count: target_count,
        leads_at_start_of_import_job: startingLeadCount,
        import_last_error: null,
    };
    if (entityCollection === "leadSheets") {
        await execute(`UPDATE lead_sheets SET import_status = ?, import_progress = ?, import_target_count = ?, leads_at_start_of_import_job = ?, import_last_error = ? WHERE id = ?`, [updateData.import_status, updateData.import_progress, updateData.import_target_count, updateData.leads_at_start_of_import_job, updateData.import_last_error, entityId]);
    }
    else {
        await execute(`UPDATE campaigns SET import_status = ?, import_progress = ?, import_target_count = ?, leads_at_start_of_import_job = ?, import_last_error = ? WHERE id = ?`, [updateData.import_status, updateData.import_progress, updateData.import_target_count, updateData.leads_at_start_of_import_job, updateData.import_last_error, entityId]);
    }
    log.info(`[GROUP_IMPORT] Import started for ${isLeadSheet ? "Lead Sheet" : "Campaign"} ${entityId}, target: ${target_count}`);
    const existingIds = isLeadSheet && entityId
        ? await loadLeadSheetProfileIds(_db, null, entityId)
        : new Set();
    let importedCount = 0;
    let cursor = null;
    let batchNumber = 0;
    let consecutiveEmpty = 0;
    const MAX_EMPTY = 5;
    const limit = 50;
    const appwriteLeads = [];
    while (importedCount < target_count) {
        batchNumber++;
        const url = new URL(`${apiUrl}/api/v1/linkedin/group/${encodeURIComponent(search_params.group_url)}/members`);
        url.searchParams.set("account_id", unipileAccountId);
        url.searchParams.set("limit", String(limit));
        if (cursor)
            url.searchParams.set("cursor", cursor);
        const response = await fetch(url.toString(), {
            method: "GET",
            headers: {
                accept: "application/json",
                "X-API-KEY": apiKey,
            },
        });
        if (!response.ok) {
            const text = await response.text();
            throw new LinkedInServiceError(response.status, text);
        }
        const data = await response.json();
        const profiles = Array.isArray(data.items) ? data.items : [];
        const profileIds = profiles.map((p) => getProfileIdFromProfile(p)).filter(Boolean);
        const localDedup = new Set();
        const { items: newProfiles } = filterByLeadSheetProfileDedup(profiles, existingIds, getProfileIdFromProfile);
        const newLeads = newProfiles
            .filter((profile) => {
            const pid = getProfileIdFromProfile(profile);
            if (!pid || localDedup.has(pid))
                return false;
            localDedup.add(pid);
            return true;
        })
            .map((profile) => buildLeadFromProfile(profile, campaign_id || null, lead_sheet_id || null, workspaceId));
        if (newLeads.length === 0) {
            consecutiveEmpty++;
        }
        else {
            consecutiveEmpty = 0;
        }
        for (const lead of newLeads) {
            if (!lead.profile_id)
                continue;
            try {
                const leadId = randomUUID();
                await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, member_urn, name, first_name, last_name, profile_url, profile_picture_url, location, headline, occupation, current_company, shared_connections_count, status, has_connection_note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                    leadId,
                    lead.campaign_id, lead.lead_sheet_id, lead.workspace_id, lead.profile_id,
                    lead.member_urn, lead.full_name, lead.first_name, lead.last_name, lead.profile_url,
                    lead.profile_picture_url, lead.location, lead.headline, lead.occupation, lead.current_company,
                    lead.shared_connections_count, lead.status, lead.has_connection_note, new Date(), new Date(),
                ]);
                markProfileImported(existingIds, lead.profile_id);
                importedCount++;
                if (importedCount >= target_count)
                    break;
                appwriteLeads.push({
                    profile_id: lead.profile_id || null,
                    name: lead.full_name || null,
                    first_name: lead.first_name || null,
                    last_name: lead.last_name || null,
                    profile_url: lead.profile_url || null,
                    profile_picture_url: lead.profile_picture_url || null,
                    location: lead.location || null,
                    headline: lead.headline || null,
                    occupation: lead.occupation || null,
                    current_company: lead.current_company || null,
                    status: lead.status || "pending",
                    process_step: "profile_view",
                    lead_sheet_id: lead.lead_sheet_id || null,
                    campaign_id: lead.campaign_id || null,
                    workspace_id: lead.workspace_id || null,
                    member_urn: lead.member_urn || null,
                    shared_connections_count: lead.shared_connections_count ?? 0,
                });
            }
            catch (createErr) {
                // was logged at info level: every insert failed (18 columns, 19 placeholders, 20 values) and the import still said "completed"
                log.warn({ err: createErr?.message }, "[GROUP_IMPORT] Failed to create lead");
            }
        }
        const newTotal = startingLeadCount + importedCount;
        const progress = Math.round(Math.min(100, (newTotal / (startingLeadCount + target_count)) * 100));
        if (entityCollection === "leadSheets" && entityId) {
            await execute(`UPDATE lead_sheets SET lead_count = ?, import_progress = ?, import_status = ? WHERE id = ?`, [newTotal, progress, "in_progress", entityId]);
        }
        else if (entityId) {
            await execute(`UPDATE campaigns SET total_leads = ?, import_progress = ?, import_status = ? WHERE id = ?`, [newTotal, progress, "in_progress", entityId]);
        }
        const nextCursor = (data.cursor || data.paging?.next_cursor || null);
        if (!nextCursor)
            break;
        cursor = nextCursor;
        if (consecutiveEmpty >= MAX_EMPTY)
            break;
        await sleep(1500);
    }
    if (entityCollection === "leadSheets" && entityId) {
        await execute(`UPDATE lead_sheets SET import_status = ?, import_progress = 100, import_last_error = NULL WHERE id = ?`, ["completed", entityId]);
    }
    else if (entityId) {
        await execute(`UPDATE campaigns SET import_status = ?, import_progress = 100 WHERE id = ?`, ["completed", entityId]);
    }
    await sleep(4000);
    if (entityCollection === "leadSheets" && entityId) {
        await execute(`UPDATE lead_sheets SET import_status = ?, import_last_error = NULL WHERE id = ?`, ["idle", entityId]);
    }
    else if (entityId) {
        await execute(`UPDATE campaigns SET import_status = ? WHERE id = ?`, ["idle", entityId]);
    }
    log.info(`[GROUP_IMPORT] Completed: ${importedCount}/${target_count} leads imported`);
    // Sync to Appwrite (dual-write)
    if (appwriteLeads.length > 0 && entityId) {
        const lsId = isLeadSheet ? entityId : (lead_sheet_id || null);
        if (lsId)
            await syncLeadsToAppwrite(appwriteLeads, lsId, log);
    }
    if (isLeadSheet && entityId) {
        await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "idle" }, log);
    }
    else if (entityId) {
        await syncCampaignToAppwrite({ campaign_id: entityId, import_status: "idle" }, log);
    }
    return { success: true, message: "Group members import completed", imported_count: importedCount };
}
