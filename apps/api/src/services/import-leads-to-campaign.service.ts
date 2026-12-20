import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { resolveLeadSheetId, requireLeadSheetIdForDedup, getProfileIdFromProfile, filterByLeadSheetProfileDedup, markProfileImported, } from "./lib/lead-dedup.js";
import { syncLeadSheetToAppwrite, syncCampaignToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { safeLinkedInUrl } from "../lib/linkedin-profile-url.js";
function extractLeadData(profile, campaignId, leadSheetId, workspaceId) {
    const profileId = String(profile.id || profile.profile_id || profile.member_urn || "");
    const fullName = profile.name || "";
    const nameParts = fullName.split(" ");
    const firstName = nameParts[0] || profile.first_name || "";
    const lastName = nameParts.slice(1).join(" ") || profile.last_name || "";
    return {
        id: randomUUID(),
        campaign_id: campaignId || null,
        lead_sheet_id: leadSheetId,
        workspace_id: workspaceId,
        profile_id: profileId,
        member_urn: profile.member_urn || null,
        name: fullName || "LinkedIn Member",
        first_name: firstName || null,
        last_name: lastName || null,
        // profiles come from the client: keep the URL only when it is a real LinkedIn http(s) link (never javascript:)
        profile_url: safeLinkedInUrl(profile.profile_url || profile.profileUrl),
        profile_picture_url: profile.profile_picture_url || profile.profilePictureUrl || null,
        location: profile.location || null,
        headline: profile.headline || null,
        occupation: profile.occupation || profile.headline || null,
        current_company: profile.current_company || profile.currentCompany || null,
        time_at_current_company: profile.time_at_current_company || null,
        shared_connections_count: typeof profile.shared_connections_count === "number"
            ? profile.shared_connections_count
            : profile.sharedConnectionsCount || 0,
        email: profile.email || null,
        industry: profile.industry || null,
        experience: profile.experience ? JSON.stringify(profile.experience) : null,
        skills: profile.skills ? JSON.stringify(profile.skills) : null,
        education: profile.education ? JSON.stringify(profile.education) : null,
        status: "pending",
        has_connection_note: false,
        created_at: new Date(),
        updated_at: new Date(),
    };
}
export async function importLeadsToCampaign(_db, input, log) {
    let { lead_sheet_id, campaign_id } = input;
    // `workspace_id` (every request path passes the verified one): only a list or campaign of that workspace is a target. Without it
    // a campaign_id that is really another customer's lead sheet id fell back to lead_sheets and the leads went into their list.
    const inWs = input.workspace_id ? " AND workspace_id = ?" : "";
    const wsArgs = (id: string) => (input.workspace_id ? [id, input.workspace_id] : [id]);
    const profiles = input.profiles ?? input.leads ?? [];
    if (!lead_sheet_id && !campaign_id) {
        return {
            success: false,
            imported: 0,
            duplicates_skipped: 0,
            total_leads: 0,
            error: "Either lead_sheet_id or campaign_id is required",
        };
    }
    if (!profiles.length) {
        return {
            success: false,
            imported: 0,
            duplicates_skipped: 0,
            campaign_id: campaign_id ?? null,
            lead_sheet_id,
            total_leads: 0,
            error: "No profiles to import",
        };
    }
    let workspaceId = null;
    let targetEntity = null;
    let isLeadSheet = false;
    if (lead_sheet_id) {
        const sheet = await queryOne(`SELECT * FROM lead_sheets WHERE id = ?${inWs}`, wsArgs(lead_sheet_id));
        if (!sheet) {
            return {
                success: false,
                imported: 0,
                duplicates_skipped: 0,
                lead_sheet_id,
                total_leads: 0,
                error: `Lead sheet not found: ${lead_sheet_id}`,
            };
        }
        targetEntity = sheet;
        workspaceId = sheet.workspace_id;
        isLeadSheet = true;
        campaign_id = (campaign_id ?? sheet.campaign_id ?? "");
    }
    else if (campaign_id) {
        const campaign = await queryOne(`SELECT * FROM campaigns WHERE id = ?${inWs}`, wsArgs(campaign_id));
        if (campaign) {
            targetEntity = campaign;
            workspaceId = campaign.workspace_id;
            if (campaign.lead_sheet_id) {
                lead_sheet_id = campaign.lead_sheet_id;
            }
        }
        else {
            const sheet = await queryOne(`SELECT * FROM lead_sheets WHERE id = ?${inWs}`, wsArgs(campaign_id));
            if (sheet) {
                targetEntity = sheet;
                workspaceId = sheet.workspace_id;
                lead_sheet_id = campaign_id;
                campaign_id = (sheet.campaign_id ?? "");
                isLeadSheet = true;
            }
            else {
                return {
                    success: false,
                    imported: 0,
                    duplicates_skipped: 0,
                    campaign_id,
                    total_leads: 0,
                    error: `Campaign not found: ${campaign_id}`,
                };
            }
        }
    }
    if (!workspaceId || !targetEntity) {
        return {
            success: false,
            imported: 0,
            duplicates_skipped: 0,
            total_leads: 0,
            error: "Failed to resolve import target",
        };
    }
    const resolvedLeadSheetId = resolveLeadSheetId({
        lead_sheet_id,
        isLeadSheet: Boolean(lead_sheet_id),
        entityId: lead_sheet_id || campaign_id || null,
        targetEntity,
    });
    requireLeadSheetIdForDedup(resolvedLeadSheetId, "importLeadsToCampaign");
    const existingProfileIds = await loadLeadSheetProfileIdsMigrated(resolvedLeadSheetId ?? "");
    const { items: newProfiles, skipped: duplicatesSkipped } = filterByLeadSheetProfileDedup(profiles, existingProfileIds, (p) => getProfileIdFromProfile(p));
    const newLeads = newProfiles.map((profile) => extractLeadData(profile, campaign_id ?? null, resolvedLeadSheetId ?? "", workspaceId ?? ""));
    let importedCount = 0;
    let newTotal = null;
    const batchSize = 50;
    const appwriteLeads = [];
    if (newLeads.length > 0) {
        for (let i = 0; i < newLeads.length; i += batchSize) {
            const batch = newLeads.slice(i, i + batchSize);
            for (const lead of batch) {
                try {
                    await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, member_urn, name, first_name, last_name, profile_url, profile_picture_url, location, headline, occupation, current_company, time_at_current_company, shared_connections_count, email, industry, experience, skills, education, status, has_connection_note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                        lead.id,
                        lead.campaign_id,
                        lead.lead_sheet_id,
                        lead.workspace_id,
                        lead.profile_id,
                        lead.member_urn,
                        lead.name,
                        lead.first_name,
                        lead.last_name,
                        lead.profile_url,
                        lead.profile_picture_url,
                        lead.location,
                        lead.headline,
                        lead.occupation,
                        lead.current_company,
                        lead.time_at_current_company,
                        lead.shared_connections_count,
                        lead.email,
                        lead.industry,
                        lead.experience,
                        lead.skills,
                        lead.education,
                        lead.status,
                        lead.has_connection_note,
                        lead.created_at,
                        lead.updated_at,
                    ]);
                    markProfileImported(existingProfileIds, lead.profile_id);
                    importedCount++;
                    appwriteLeads.push({
                        profile_id: lead.profile_id,
                        name: lead.name,
                        first_name: lead.first_name,
                        last_name: lead.last_name,
                        profile_url: lead.profile_url,
                        profile_picture_url: lead.profile_picture_url,
                        location: lead.location,
                        headline: lead.headline,
                        occupation: lead.occupation,
                        current_company: lead.current_company,
                        email: lead.email,
                        industry: lead.industry,
                        status: lead.status,
                        process_step: lead.process_step ?? "profile_view",
                        lead_sheet_id: lead.lead_sheet_id,
                        campaign_id: lead.campaign_id,
                        workspace_id: lead.workspace_id,
                        member_urn: lead.member_urn,
                        shared_connections_count: lead.shared_connections_count,
                        experience: lead.experience,
                        skills: lead.skills,
                        education: lead.education,
                    });
                }
                catch (createErr) {
                    log.warn({ error: createErr.message, profileId: lead.profile_id }, "[importLeads] Failed to create lead");
                }
            }
        }
        // RELATIVE update: two imports into one campaign at once each add their own count to what the database holds NOW. (A total computed from the row read before the
        // inserts is a lost update: 25 concurrent enrolments left total_leads at 7.) The new total is read back, so the Appwrite copy gets the real one.
        const startingCount = isLeadSheet
            ? Number(targetEntity.lead_count) || 0
            : Number(targetEntity.total_leads) || 0;
        newTotal = startingCount + importedCount;
        if (isLeadSheet && lead_sheet_id) {
            await execute("UPDATE lead_sheets SET lead_count = COALESCE(lead_count, 0) + ?, updated_at = ? WHERE id = ?", [importedCount, new Date(), lead_sheet_id]);
            const now = await queryOne("SELECT lead_count AS n FROM lead_sheets WHERE id = ?", [lead_sheet_id]);
            if (now) newTotal = Number(now.n) || 0;
        }
        else if (campaign_id) {
            await execute("UPDATE campaigns SET total_leads = COALESCE(total_leads, 0) + ?, updated_at = ? WHERE id = ?", [importedCount, new Date(), campaign_id]);
            const now = await queryOne("SELECT total_leads AS n FROM campaigns WHERE id = ?", [campaign_id]);
            if (now) newTotal = Number(now.n) || 0;
        }
        // Sync to Appwrite (dual-write)
        if (appwriteLeads.length > 0 && resolvedLeadSheetId) {
            await syncLeadsToAppwrite(appwriteLeads, resolvedLeadSheetId, log);
        }
        if (isLeadSheet && lead_sheet_id) {
            await syncLeadSheetToAppwrite({ lead_sheet_id, lead_count: newTotal }, log);
        }
        else if (campaign_id) {
            await syncCampaignToAppwrite({ campaign_id, total_leads: newTotal }, log);
        }
    }
    const totalEntityLeads = newTotal ?? (isLeadSheet
        ? (Number(targetEntity.lead_count) || 0) + importedCount
        : (Number(targetEntity.total_leads) || 0) + importedCount);
    return {
        success: true,
        imported: importedCount,
        imported_count: importedCount,
        duplicates_skipped: duplicatesSkipped,
        duplicate_count: duplicatesSkipped,
        campaign_id: campaign_id ?? null,
        lead_sheet_id: resolvedLeadSheetId ?? undefined,
        total_leads: totalEntityLeads,
        total_entity_leads: totalEntityLeads,
        total_campaign_leads: totalEntityLeads,
    };
}
async function loadLeadSheetProfileIdsMigrated(leadSheetId) {
    if (!leadSheetId)
        return new Set();
    const results = await query("SELECT profile_id FROM leads WHERE lead_sheet_id = ?", [leadSheetId]);
    return new Set(results.map((r) => r.profile_id).filter(Boolean));
}
