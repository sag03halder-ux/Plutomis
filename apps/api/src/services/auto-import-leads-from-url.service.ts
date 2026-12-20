import { randomUUID } from "node:crypto";
import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { queryExistingLeadsByProfileIds, filterByLeadSheetProfileDedup, markProfileImported } from "./lib/lead-dedup.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { syncLeadSheetToAppwrite, syncCampaignToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// V1 uses 'name', V2 uses 'full_name'. We store BOTH so reads from either side work.
const buildLeadFromProfile = (profile, campaignId, leadSheetId, workspaceId) => {
    const profileId = profile.id || profile.profile_id || profile.member_urn;
    const fullName = String(profile.name || "");
    const nameParts = fullName.split(" ");
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";
    const profileUrl = String(profile.profile_url || profile.profileUrl || "");
    const linkedinProfileId = profileId ? String(profileId) : null;
    return {
        campaign_id: campaignId,
        lead_sheet_id: leadSheetId || null,
        workspace_id: workspaceId,
        profile_id: linkedinProfileId,
        member_urn: profile.member_urn || null,
        // V1 uses 'name', V2 uses 'full_name' — store both
        name: fullName,
        full_name: fullName,
        first_name: firstName,
        last_name: lastName,
        profile_url: profileUrl,
        // V2-specific: derived URL
        linkedin_url: profileUrl || (linkedinProfileId ? `https://www.linkedin.com/in/${linkedinProfileId}` : ""),
        profile_picture_url: profile.profile_picture_url || profile.profilePictureUrl || "",
        location: profile.location || "",
        headline: profile.headline || "",
        occupation: profile.occupation || profile.headline || "",
        current_company: profile.current_company || "",
        shared_connections_count: typeof profile.shared_connections_count === "number" ? profile.shared_connections_count : 0,
        status: "pending",
        has_connection_note: false,
    };
};
function resolveLeadSheetId(params) {
    return (params.lead_sheet_id ||
        (params.isLeadSheet ? params.entityId : params.targetEntity?.lead_sheet_id) ||
        null);
}
function requireLeadSheetIdForDedup(leadSheetId, context = "lead import") {
    if (!leadSheetId) {
        throw new Error(`lead_sheet_id is required for ${context} deduplication`);
    }
    return leadSheetId;
}
// ── Async background worker ────────────────────────────────────────────────
const notifySettled = (onSettled: ((o: any) => void) | undefined, outcome: any) => {
    try {
        onSettled?.(outcome);
    }
    catch {
        // reporting how an import ended must never change how it ends
    }
};
async function runBackgroundImport(params) {
    const { entityId, entityCollection, isLeadSheet, workspaceId, startingLeadCount, target_count, search_params, campaign_id, resolvedLeadSheetId, apiKey, apiUrl, log, onSettled, } = params;
    let importedCount = 0;
    let cursor = null;
    let batchNumber = 0;
    let consecutiveEmpty = 0;
    const MAX_EMPTY = 5;
    const limit = 50;
    let unipileAccountId = null;
    const appwriteLeads = [];
    log.info(`[URL_IMPORT] ========================================`);
    log.info(`[URL_IMPORT] BACKGROUND JOB STARTED`);
    log.info(`[URL_IMPORT] ${isLeadSheet ? "Lead Sheet" : "Campaign"} ID: ${entityId}`);
    log.info(`[URL_IMPORT] Campaign ID: ${campaign_id || "null"}`);
    log.info(`[URL_IMPORT] Lead Sheet ID: ${resolvedLeadSheetId}`);
    log.info(`[URL_IMPORT] Dedupe by lead_sheet_id: ${resolvedLeadSheetId}`);
    log.info(`[URL_IMPORT] Target Count: ${target_count}`);
    log.info(`[URL_IMPORT] Starting Lead Count: ${startingLeadCount}`);
    log.info(`[URL_IMPORT] Workspace ID: ${workspaceId}`);
    log.info(`[URL_IMPORT] Account ID: ${search_params.account_id}`);
    log.info(`[URL_IMPORT] Search URL: ${search_params.url}`);
    log.info(`[URL_IMPORT] Unipile API URL: ${apiUrl}`);
    log.info(`[URL_IMPORT] Initial Cursor: null (first request)`);
    log.info(`[URL_IMPORT] ========================================`);
    try {
        while (importedCount < target_count) {
            batchNumber++;
            const remaining = target_count - importedCount;
            log.info(`[URL_IMPORT] ========================================`);
            log.info(`[URL_IMPORT] BATCH #${batchNumber} STARTING`);
            log.info(`[URL_IMPORT] Imported so far: ${importedCount}/${target_count}`);
            log.info(`[URL_IMPORT] Remaining needed: ${remaining}`);
            log.info(`[URL_IMPORT] Current cursor: ${cursor ? cursor.substring(0, 50) + "..." : "null (first request)"}`);
            log.info(`[URL_IMPORT] Consecutive empty batches: ${consecutiveEmpty}/${MAX_EMPTY}`);
            const url = new URL(`${apiUrl}/api/v1/linkedin/search`);
            url.searchParams.set("limit", String(limit));
            // Resolve the caller's account_id (may be the linkedin_accounts.id UUID) to the
            // Unipile-hosted account id once per loop. If we already resolved earlier, reuse
            // it; otherwise resolve now (and swallow misses after the first attempt).
            if (!unipileAccountId) {
                try {
                    unipileAccountId = (await resolveUnipileAccountId(search_params.account_id, workspaceId)).unipileAccountId;
                }
                catch (err) {
                    log.error?.(`[URL_IMPORT] Failed to resolve Unipile account_id: ${err?.message}`);
                    break;
                }
            }
            url.searchParams.set("account_id", unipileAccountId);
            const requestBody = {
                api: "classic",
                category: "people",
                url: search_params.url,
            };
            if (cursor) {
                requestBody.cursor = cursor;
            }
            log.info(`[URL_IMPORT] API REQUEST DETAILS:`);
            log.info(`[URL_IMPORT] URL: ${url.toString()}`);
            log.info(`[URL_IMPORT] Method: POST`);
            log.info(`[URL_IMPORT] Has cursor in body: ${cursor ? "YES" : "NO"}`);
            log.info(`[URL_IMPORT] Request body: ${JSON.stringify(requestBody).substring(0, 300)}...`);
            const response = await fetch(url.toString(), {
                method: "POST",
                headers: {
                    accept: "application/json",
                    "content-type": "application/json",
                    "X-API-KEY": apiKey,
                },
                body: JSON.stringify(requestBody),
            });
            log.info(`[URL_IMPORT] API RESPONSE STATUS: ${response.status} ${response.statusText}`);
            if (!response.ok) {
                const text = await response.text();
                log.error(`[URL_IMPORT] API ERROR: ${response.status} - ${text}`);
                throw new LinkedInServiceError(response.status, text);
            }
            const data = await response.json();
            log.info(`[URL_IMPORT] API RESPONSE RECEIVED`);
            log.info(`[URL_IMPORT] Response keys: ${Object.keys(data).join(", ")}`);
            log.info(`[URL_IMPORT] data.items type: ${Array.isArray(data.items) ? "array" : typeof data.items}`);
            log.info(`[URL_IMPORT] data.items length: ${Array.isArray(data.items) ? data.items.length : "N/A"}`);
            const items = Array.isArray(data.items) ? data.items : [];
            const profiles = items.filter((item) => (item.name || "").toLowerCase() !== "linkedin member");
            log.info(`[URL_IMPORT] Total items in response: ${items.length}`);
            log.info(`[URL_IMPORT] Valid profiles (after filtering): ${profiles.length}`);
            log.info(`[URL_IMPORT] Filtered out ${items.length - profiles.length} "linkedin member" items`);
            const profileIds = profiles.map((p) => (p.id || p.profile_id || p.member_urn)).filter(Boolean);
            log.info(`[URL_IMPORT] Profile IDs extracted: ${profileIds.length}`);
            // Dedup guard — fail fast if lead_sheet_id is missing
            requireLeadSheetIdForDedup(resolvedLeadSheetId, "autoImportLeadsFromUrl");
            let existingIds = new Set();
            try {
                existingIds = await queryExistingLeadsByProfileIds(null, null, resolvedLeadSheetId, profileIds);
                log.info(`[URL_IMPORT] Found ${existingIds.size} existing profile_id(s) on lead sheet`);
            }
            catch (queryErr) {
                log.error(`[URL_IMPORT] Error querying existing leads: ${queryErr.message}`);
                log.error(`[URL_IMPORT] Query error stack: ${queryErr.stack}`);
                throw queryErr;
            }
            const { items: newProfiles } = filterByLeadSheetProfileDedup(profiles, existingIds, (p) => p.id || p.profile_id || p.member_urn || null);
            const newLeads = newProfiles.map((profile) => buildLeadFromProfile(profile, campaign_id, resolvedLeadSheetId, workspaceId));
            log.info(`[URL_IMPORT] ========================================`);
            log.info(`[URL_IMPORT] BATCH #${batchNumber} PROCESSING`);
            log.info(`[URL_IMPORT] Items received: ${items.length}`);
            log.info(`[URL_IMPORT] Valid profiles: ${profiles.length}`);
            log.info(`[URL_IMPORT] Existing leads found: ${existingIds.size}`);
            log.info(`[URL_IMPORT] New leads to create: ${newLeads.length}`);
            log.info(`[URL_IMPORT] Duplicates skipped: ${profiles.length - newLeads.length}`);
            if (newLeads.length === 0) {
                consecutiveEmpty++;
                log.info(`[URL_IMPORT] No new leads in this batch. Consecutive empty: ${consecutiveEmpty}/${MAX_EMPTY}`);
            }
            else {
                consecutiveEmpty = 0;
                log.info(`[URL_IMPORT] Resetting consecutive empty counter (got ${newLeads.length} new leads)`);
            }
            log.info(`[URL_IMPORT] Creating ${newLeads.length} leads in database...`);
            let createdCount = 0;
            let failedCount = 0;
            for (const lead of newLeads) {
                if (!lead.profile_id) {
                    log.warn(`[URL_IMPORT] Skipping lead without profile_id: ${JSON.stringify(lead).substring(0, 100)}`);
                    continue;
                }
                try {
                    const leadId = randomUUID();
                    await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, member_urn, name, first_name, last_name, profile_url, profile_picture_url, location, headline, occupation, current_company, shared_connections_count, status, has_connection_note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                        leadId,
                        lead.campaign_id, lead.lead_sheet_id, lead.workspace_id, lead.profile_id,
                        lead.member_urn, lead.name, lead.first_name, lead.last_name,
                        lead.profile_url || lead.linkedin_url || "", lead.profile_picture_url, lead.location,
                        lead.headline, lead.occupation, lead.current_company, lead.shared_connections_count,
                        lead.status, lead.has_connection_note, new Date(), new Date(),
                    ]);
                    markProfileImported(existingIds, lead.profile_id);
                    importedCount++;
                    createdCount++;
                    appwriteLeads.push({
                        profile_id: lead.profile_id || null,
                        name: lead.name || null,
                        first_name: lead.first_name || null,
                        last_name: lead.last_name || null,
                        profile_url: (lead.profile_url || lead.linkedin_url || "") || null,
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
                    if (importedCount >= target_count) {
                        log.info(`[URL_IMPORT] TARGET REACHED during lead creation! ${importedCount}/${target_count}`);
                        break;
                    }
                }
                catch (createErr) {
                    failedCount++;
                    log.error(`[URL_IMPORT] Failed to create lead ${lead.profile_id}: ${createErr.message}`);
                    log.error(`[URL_IMPORT] Create error stack: ${createErr.stack}`);
                    log.error(`[URL_IMPORT] Lead data: ${JSON.stringify(lead).substring(0, 200)}`);
                }
            }
            log.info(`[URL_IMPORT] Lead creation summary: ${createdCount} created, ${failedCount} failed`);
            log.info(`[URL_IMPORT] Total imported after this batch: ${importedCount}/${target_count}`);
            const newTotal = startingLeadCount + importedCount;
            const targetTotal = startingLeadCount + target_count;
            const progress = Math.round(Math.min(100, (newTotal / Math.max(targetTotal, 1)) * 100));
            log.info(`[URL_IMPORT] Updating ${isLeadSheet ? "lead sheet" : "campaign"} progress...`);
            const updateField = isLeadSheet ? "lead_count" : "total_leads";
            log.info(`[URL_IMPORT] Update field: ${updateField}`);
            log.info(`[URL_IMPORT] New total: ${newTotal} (was ${startingLeadCount}, imported ${importedCount})`);
            log.info(`[URL_IMPORT] Progress: ${progress}%`);
            try {
                if (entityCollection === "leadSheets") {
                    await execute(`UPDATE lead_sheets SET ${updateField} = ?, import_progress = ?, import_status = ? WHERE id = ?`, [newTotal, progress, "in_progress", entityId]);
                }
                else {
                    await execute(`UPDATE campaigns SET ${updateField} = ?, import_progress = ?, import_status = ? WHERE id = ?`, [newTotal, progress, "in_progress", entityId]);
                }
                log.info(`[URL_IMPORT] Progress update successful`);
            }
            catch (updateErr) {
                log.error(`[URL_IMPORT] Error updating progress: ${updateErr.message}`);
                log.error(`[URL_IMPORT] Update error stack: ${updateErr.stack}`);
                // Continue - don't fail the whole import if progress update fails
            }
            if (importedCount >= target_count) {
                log.info(`[URL_IMPORT] TARGET COUNT REACHED! ${importedCount}/${target_count}`);
                log.info(`[URL_IMPORT] Breaking loop - target achieved`);
                break;
            }
            // ── Cursor extraction with full logging ──────────────────────────────
            log.info(`[URL_IMPORT] ========================================`);
            log.info(`[URL_IMPORT] CURSOR EXTRACTION`);
            log.info(`[URL_IMPORT] Checking data.cursor: ${data.cursor ? "EXISTS (" + String(data.cursor).substring(0, 50) + "...)" : "NULL"}`);
            log.info(`[URL_IMPORT] Checking data.paging?.cursor: ${data.paging?.cursor ? "EXISTS (" + String(data.paging.cursor).substring(0, 50) + "...)" : "NULL"}`);
            log.info(`[URL_IMPORT] Checking data.paging?.next_cursor: ${data.paging?.next_cursor ? "EXISTS (" + String(data.paging.next_cursor).substring(0, 50) + "...)" : "NULL"}`);
            log.info(`[URL_IMPORT] Checking data.next_cursor: ${data.next_cursor ? "EXISTS (" + String(data.next_cursor).substring(0, 50) + "...)" : "NULL"}`);
            log.info(`[URL_IMPORT] Full paging object: ${data.paging ? JSON.stringify(data.paging) : "NULL"}`);
            const nextCursor = (data.cursor ?? data.paging?.cursor ?? data.paging?.next_cursor ?? data.next_cursor);
            if (nextCursor) {
                log.info(`[URL_IMPORT] CURSOR FOUND: ${nextCursor.substring(0, 50)}...`);
                log.info(`[URL_IMPORT] Cursor length: ${nextCursor.length} characters`);
            }
            else {
                log.info(`[URL_IMPORT] NO CURSOR FOUND in response`);
            }
            log.info(`[URL_IMPORT] ========================================`);
            log.info(`[URL_IMPORT] DECISION LOGIC`);
            log.info(`[URL_IMPORT] Has cursor: ${nextCursor ? "YES" : "NO"}`);
            log.info(`[URL_IMPORT] Items received: ${items.length}`);
            log.info(`[URL_IMPORT] Profiles after filter: ${profiles.length}`);
            log.info(`[URL_IMPORT] Imported: ${importedCount}/${target_count}`);
            log.info(`[URL_IMPORT] Consecutive empty: ${consecutiveEmpty}/${MAX_EMPTY}`);
            if (!nextCursor) {
                if (profiles.length === 0) {
                    log.info(`[URL_IMPORT] BREAKING: No cursor AND no profiles - truly exhausted`);
                    log.info(`[URL_IMPORT] Exhausted results at ${importedCount}/${target_count}`);
                    break;
                }
                log.warn(`[URL_IMPORT] NO CURSOR but got ${profiles.length} profiles`);
                log.warn(`[URL_IMPORT] This likely means we've exhausted all available results`);
                log.warn(`[URL_IMPORT] Breaking loop - no more pages available`);
                break;
            }
            cursor = nextCursor;
            log.info(`[URL_IMPORT] CURSOR SAVED for next batch`);
            log.info(`[URL_IMPORT] Next batch will include cursor in body`);
            // ── Consecutive empty check ──────────────────────────────────────────
            log.info(`[URL_IMPORT] ========================================`);
            log.info(`[URL_IMPORT] CONSECUTIVE EMPTY CHECK`);
            log.info(`[URL_IMPORT] Consecutive empty batches: ${consecutiveEmpty}/${MAX_EMPTY}`);
            log.info(`[URL_IMPORT] Remaining needed: ${target_count - importedCount}`);
            if (consecutiveEmpty >= MAX_EMPTY) {
                const remainingNeeded = target_count - importedCount;
                if (remainingNeeded > 10) {
                    log.warn(`[URL_IMPORT] ${MAX_EMPTY} consecutive empty batches, but still need ${remainingNeeded} more`);
                    log.warn(`[URL_IMPORT] Resetting counter and continuing...`);
                    consecutiveEmpty = 0;
                }
                else {
                    log.info(`[URL_IMPORT] BREAKING: ${MAX_EMPTY} consecutive empty batches`);
                    log.info(`[URL_IMPORT] Stopped at ${importedCount}/${target_count}`);
                    break;
                }
            }
            log.info(`[URL_IMPORT] ========================================`);
            log.info(`[URL_IMPORT] BATCH #${batchNumber} COMPLETE`);
            log.info(`[URL_IMPORT] Will continue to next batch...`);
            log.info(`[URL_IMPORT] Waiting 1.5s before next request...`);
            log.info(`[URL_IMPORT] ========================================`);
            await sleep(1500);
        }
        log.info(`[URL_IMPORT] ========================================`);
        log.info(`[URL_IMPORT] IMPORT LOOP COMPLETED`);
        log.info(`[URL_IMPORT] Final imported count: ${importedCount}/${target_count}`);
        log.info(`[URL_IMPORT] Total batches processed: ${batchNumber}`);
        log.info(`[URL_IMPORT] Success: ${importedCount >= target_count ? "TARGET REACHED" : "STOPPED EARLY"}`);
        log.info(`[URL_IMPORT] ========================================`);
        // the import run (import_runs) ends here too: people added, completed
        notifySettled(onSettled, { status: "completed", created_count: importedCount });
        // Mark completed
        if (entityCollection === "leadSheets") {
            await execute(`UPDATE lead_sheets SET import_status = ?, import_progress = 100, import_last_error = NULL WHERE id = ?`, ["completed", entityId]);
        }
        else {
            await execute(`UPDATE campaigns SET import_status = ?, import_progress = 100, import_last_error = NULL WHERE id = ?`, ["completed", entityId]);
        }
        log.info(`[URL_IMPORT] Status set to 'completed'`);
        await sleep(4000);
        // Mark idle
        if (entityCollection === "leadSheets") {
            await execute(`UPDATE lead_sheets SET import_status = ?, import_last_error = NULL WHERE id = ?`, ["idle", entityId]);
        }
        else {
            await execute(`UPDATE campaigns SET import_status = ?, import_last_error = NULL WHERE id = ?`, ["idle", entityId]);
        }
        log.info(`[URL_IMPORT] Status set to 'idle'`);
        log.info(`[URL_IMPORT] Background job finished successfully`);
        // Sync to Appwrite (dual-write)
        if (appwriteLeads.length > 0 && resolvedLeadSheetId) {
            await syncLeadsToAppwrite(appwriteLeads, resolvedLeadSheetId, log);
        }
        if (entityCollection === "leadSheets") {
            await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "idle" }, log);
        }
        else {
            await syncCampaignToAppwrite({ campaign_id: entityId, import_status: "idle" }, log);
        }
    }
    catch (backgroundErr) {
        log.error(`[URL_IMPORT] ========================================`);
        log.error(`[URL_IMPORT] BACKGROUND JOB ERROR`);
        log.error(`[URL_IMPORT] Error message: ${backgroundErr?.message || String(backgroundErr)}`);
        log.error(`[URL_IMPORT] Error stack: ${backgroundErr?.stack || "N/A"}`);
        log.error(`[URL_IMPORT] Imported before error: ${importedCount}/${target_count}`);
        log.error(`[URL_IMPORT] Batches processed: ${batchNumber}`);
        log.error(`[URL_IMPORT] ========================================`);
        const errorMsg = backgroundErr?.message || String(backgroundErr);
        notifySettled(onSettled, { status: "failed", created_count: importedCount, error: errorMsg });
        if (entityCollection === "leadSheets") {
            await execute(`UPDATE lead_sheets SET import_status = ?, import_last_error = ? WHERE id = ?`, ["failed", errorMsg, entityId]);
        }
        else {
            await execute(`UPDATE campaigns SET import_status = ?, import_last_error = ? WHERE id = ?`, ["failed", errorMsg, entityId]);
        }
        log.info(`[URL_IMPORT] Status set to 'failed'`);
        // Sync failed status to Appwrite (non-fatal)
        if (entityCollection === "leadSheets") {
            await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "failed", import_last_error: errorMsg }, log);
        }
        else {
            await syncCampaignToAppwrite({ campaign_id: entityId, import_status: "failed", import_last_error: errorMsg }, log);
        }
    }
}
// ── Main export ─────────────────────────────────────────────────────────────
export async function autoImportLeadsFromUrl(_db, input, log) {
    try {
        const { target_count, search_params, campaign_id, lead_sheet_id, onSettled } = input;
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
            try {
                targetEntity = await queryOne(`SELECT * FROM campaigns WHERE id = ?${inWs} LIMIT 1`, wsArgs(campaign_id));
            }
            catch (e) {
                // Only fall back to lead_sheets on "not found" type errors
                const isNotFound = e?.code === 'EMPTY_RESULT' || e?.code === 'NOT_FOUND' ||
                    e?.message?.includes('not found') ||
                    e?.message?.includes('EMPTY_RESULT') ||
                    e?.message?.includes('does not exist');
                if (!isNotFound)
                    throw e;
            }
            if (!targetEntity) {
                const lsResult = await queryOne(`SELECT * FROM lead_sheets WHERE id = ?${inWs} LIMIT 1`, wsArgs(campaign_id));
                if (lsResult) {
                    targetEntity = lsResult;
                    isLeadSheet = true;
                    entityCollection = "leadSheets";
                }
            }
            if (!targetEntity) {
                throw new Error("Campaign not found");
            }
            workspaceId = targetEntity.workspace_id;
            startingLeadCount = isLeadSheet
                ? targetEntity.lead_count || 0
                : targetEntity.total_leads || 0;
        }
        if (!entityId || !workspaceId || !entityCollection) {
            throw new Error("Failed to resolve entity");
        }
        // Only an account of the target's own workspace (the search runs through that LinkedIn session). Checked here, before anything
        // is marked in progress; the background loop resolves it again with the same scope.
        await resolveUnipileAccountId(search_params.account_id, workspaceId);
        const resolvedLeadSheetId = resolveLeadSheetId({
            lead_sheet_id,
            isLeadSheet,
            entityId,
            targetEntity,
        });
        const { apiKey, apiUrl } = getUnipileConfig();
        // Update entity to in_progress BEFORE starting background work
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
        log.info(`[URL_IMPORT] ========================================`);
        log.info(`[URL_IMPORT] REQUEST RECEIVED`);
        log.info(`[URL_IMPORT] Entity Type: ${isLeadSheet ? "Lead Sheet" : "Campaign"}`);
        log.info(`[URL_IMPORT] Entity ID: ${entityId}`);
        log.info(`[URL_IMPORT] Dedupe lead_sheet_id: ${resolvedLeadSheetId || "MISSING"}`);
        log.info(`[URL_IMPORT] Target Count: ${target_count}`);
        log.info(`[URL_IMPORT] Starting Lead Count: ${startingLeadCount}`);
        log.info(`[URL_IMPORT] Account ID: ${search_params.account_id}`);
        log.info(`[URL_IMPORT] Search URL: ${search_params.url}`);
        log.info(`[URL_IMPORT] Workspace ID: ${workspaceId}`);
        log.info(`[URL_IMPORT] ========================================`);
        log.info(`[URL_IMPORT] Starting background job via setImmediate...`);
        // Fire-and-forget: run the import in the background and return immediately
        // setImmediate defers execution to the next iteration of the event loop,
        // allowing the HTTP response to be sent right away
        setImmediate(() => {
            runBackgroundImport({
                entityId: entityId,
                entityCollection: entityCollection,
                isLeadSheet,
                workspaceId: workspaceId,
                startingLeadCount,
                target_count,
                search_params,
                campaign_id: campaign_id || null,
                resolvedLeadSheetId: resolvedLeadSheetId,
                apiKey,
                apiUrl,
                log,
                onSettled,
            }).catch((err) => {
                log.error(`[URL_IMPORT] Unhandled rejection in background import: ${err}`);
            });
        });
        return { success: true, message: "URL import started in background" };
    }
    catch (e) {
        log.error(`[URL_IMPORT] Service error: ${e?.message || String(e)}`);
        log.error(`[URL_IMPORT] Stack: ${e?.stack || "N/A"}`);
        throw e; // Re-throw so Fastify route handler returns a proper 500
    }
}
