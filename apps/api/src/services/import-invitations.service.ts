import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { syncLeadSheetToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
function mapInvitationToLead(invitation, leadSheetId, workspaceId, assignedAccountId) {
    const inviter = (invitation.inviter || {});
    // profile_id is NOT NULL — use inviter_id > inviter_public_id > invitation.id > fallback UUID
    const rawProfileId = (inviter.inviter_id || inviter.inviter_public_id || invitation.id || "");
    const profileId = rawProfileId || crypto.randomUUID();
    const fullName = String(inviter.inviter_name || "Unknown");
    const nameParts = fullName.split(" ");
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";
    const specifics = (invitation.specifics || {});
    return {
        lead_sheet_id: leadSheetId,
        campaign_id: null,
        workspace_id: workspaceId,
        profile_id: profileId, // always non-empty — guaranteed by fallback UUID above
        name: fullName,
        first_name: firstName,
        last_name: lastName,
        linkedin_url: inviter.inviter_public_identifier
            ? `https://linkedin.com/in/${inviter.inviter_public_identifier}`
            : "",
        profile_picture: null,
        location: "",
        title: String(inviter.inviter_description || ""),
        status: "pending",
        linkedin_account_id: assignedAccountId,
        invitation_id: String(invitation.id || ""),
        invitation_shared_secret: specifics.shared_secret ? String(specifics.shared_secret) : null,
    };
}
export async function importIncomingInvitations(_db, input, log) {
    const { lead_sheet_id, account_id } = input;
    const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [lead_sheet_id]);
    if (!leadSheet) {
        return { success: false, error: `Lead sheet not found: ${lead_sheet_id}` };
    }
    const workspaceId = leadSheet.workspace_id;
    const assignedAccountId = leadSheet.linkedin_account_id || null;
    await execute("UPDATE lead_sheets SET import_status = ?, import_progress = ? WHERE id = ?", ["in_progress", 0, lead_sheet_id]);
    // Sync to Appwrite (dual-write: MariaDB + Appwrite)
    await syncLeadSheetToAppwrite({ lead_sheet_id, import_status: "in_progress", import_progress: 0 }, log);
    const { apiKey, apiUrl } = getUnipileConfig();
    const { unipileAccountId } = await resolveUnipileAccountId(account_id);
    const target = leadSheet.import_target_count ?? null;
    const startCount = leadSheet.lead_count || 0;
    log.info({ lead_sheet_id, account_id, target, startCount }, "[IMPORT_INVITATIONS] Starting import");
    // Track globally-seen invitation IDs so we don't re-fetch the same page twice
    const seenInvitationIds = new Set();
    let cursor = null;
    let hasMore = true;
    let pageCount = 0;
    let totalFetched = 0;
    let importedCount = 0;
    let duplicateCount = 0;
    // Collect successful leads for Appwrite sync
    const appwriteLeads = [];
    const batchSize = 50;
    // ── Outer loop: keep going until target is hit OR Unipile runs dry ──────────
    while (hasMore) {
        pageCount++;
        // Check target every iteration (important: re-read DB lead_count each pass)
        const currentCount = startCount + importedCount;
        if (target !== null && currentCount >= target) {
            log.info({ pageCount, importedCount, currentCount, target }, "[IMPORT_INVITATIONS] Target reached — stopping");
            break;
        }
        const url = new URL(`${apiUrl}/api/v1/users/invite/received`);
        url.searchParams.set("account_id", unipileAccountId);
        url.searchParams.set("limit", "100");
        if (cursor)
            url.searchParams.set("cursor", cursor);
        const response = await fetch(url.toString(), {
            method: "GET",
            headers: { accept: "application/json", "X-API-KEY": apiKey },
        });
        if (!response.ok) {
            const errorText = await response.text();
            const errorMsg = `${response.status} - ${errorText}`;
            await execute("UPDATE lead_sheets SET import_status = ?, import_last_error = ? WHERE id = ?", ["failed", errorMsg, lead_sheet_id]);
            await syncLeadSheetToAppwrite({ lead_sheet_id, import_status: "failed", import_last_error: errorMsg }, log);
            throw new LinkedInServiceError(response.status, errorText);
        }
        const data = await response.json();
        const items = Array.isArray(data.items) ? data.items : [];
        totalFetched += items.length;
        // Filter out already-seen invitation IDs (guard against looping back on cursor)
        const newItems = items.filter((inv) => {
            const id = String(inv.id || "");
            if (seenInvitationIds.has(id))
                return false;
            seenInvitationIds.add(id);
            return true;
        });
        if (newItems.length === 0) {
            log.info({ pageCount, seen: seenInvitationIds.size }, "[IMPORT_INVITATIONS] No new items on this page — stopping");
            hasMore = false;
            break;
        }
        // Re-query existing profile IDs fresh from DB each page so dedup is always accurate
        const existingRows = await queryOne(`SELECT GROUP_CONCAT(profile_id) as ids FROM leads WHERE lead_sheet_id = ? AND profile_id IS NOT NULL AND profile_id != ''`, [lead_sheet_id]);
        const existingProfileIds = new Set(existingRows?.ids ? existingRows.ids.split(",").filter(Boolean) : []);
        // Also add the ones we just imported this session
        for (const al of appwriteLeads) {
            if (al.profile_id)
                existingProfileIds.add(al.profile_id);
        }
        const getProfileId = (inv) => {
            const inviter = (inv.inviter || {});
            const raw = (inviter.inviter_id || inviter.inviter_public_id || inv.id || "");
            return raw || crypto.randomUUID();
        };
        const eligibleItems = newItems.filter((inv) => {
            const pid = getProfileId(inv);
            return pid && !existingProfileIds.has(pid);
        });
        const duplicatesThisPage = newItems.length - eligibleItems.length;
        duplicateCount += duplicatesThisPage;
        log.info({ pageCount, fetched: items.length, new: eligibleItems.length, duplicates: duplicatesThisPage, totalFetched, importedSoFar: importedCount }, "[IMPORT_INVITATIONS] Page processed");
        // Import this page
        for (const inv of eligibleItems) {
            const lead = mapInvitationToLead(inv, lead_sheet_id, workspaceId, assignedAccountId);
            try {
                const leadId = crypto.randomUUID();
                await execute(`INSERT INTO leads (id, lead_sheet_id, campaign_id, workspace_id, profile_id, name, first_name, last_name, profile_url, profile_picture_url, location, headline, status, assigned_account_id, invitation_id, invitation_shared_secret, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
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
                    lead.linkedin_account_id,
                    lead.invitation_id,
                    lead.invitation_shared_secret,
                ]);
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
                    invitation_id: lead.invitation_id,
                    invitation_shared_secret: lead.invitation_shared_secret,
                });
                // Partial sync every batch to keep Appwrite in sync during long imports
                if (appwriteLeads.length >= batchSize) {
                    await syncLeadsToAppwrite(appwriteLeads.splice(0, appwriteLeads.length), lead_sheet_id, log);
                }
            }
            catch (createErr) {
                const err = createErr;
                log.error({ error: err.message, code: err.code, errno: err.errno, profileId: lead.profile_id, name: lead.name }, "[IMPORT_INVITATIONS] Failed to create lead");
            }
        }
        cursor = data.cursor || null;
        hasMore = !!cursor && items.length > 0;
    }
    // Flush remaining Appwrite leads
    if (appwriteLeads.length > 0) {
        await syncLeadsToAppwrite(appwriteLeads, lead_sheet_id, log);
    }
    const finalCount = startCount + importedCount;
    await execute("UPDATE lead_sheets SET lead_count = ?, import_status = ?, import_progress = ? WHERE id = ?", [finalCount, "completed", 100, lead_sheet_id]);
    await syncLeadSheetToAppwrite({
        lead_sheet_id,
        import_status: "completed",
        import_progress: 100,
        lead_count: finalCount,
    }, log);
    log.info({ importedCount, duplicateCount, totalFetched, finalCount, target, pages: pageCount }, "[IMPORT_INVITATIONS] Import completed");
    return {
        success: true,
        imported_count: importedCount,
        duplicate_count: duplicateCount,
        total_lead_sheet_leads: finalCount,
    };
}
