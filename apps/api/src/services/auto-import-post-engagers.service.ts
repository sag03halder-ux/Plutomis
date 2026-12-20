import { randomUUID } from "node:crypto";
import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { resolveLeadSheetId, requireLeadSheetIdForDedup, getProfileIdFromReactionItem, queryExistingLeadsByProfileIds, filterByLeadSheetProfileDedup, markProfileImported, } from "./lib/lead-dedup.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { syncLeadSheetToAppwrite, syncCampaignToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const buildLeadFromReaction = (reaction, campaignId, leadSheetId, workspaceId) => {
    const author = reaction.author || {};
    const profileId = author.id;
    const fullName = author.name || "";
    const nameParts = fullName.split(" ");
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";
    const profileUrl = String(author.profile_url || "");
    const linkedinProfileId = profileId ? String(profileId) : null;
    return {
        campaign_id: campaignId,
        lead_sheet_id: leadSheetId || null,
        workspace_id: workspaceId,
        profile_id: linkedinProfileId,
        name: fullName,
        first_name: firstName,
        last_name: lastName,
        headline: author.headline || "",
        profile_url: profileUrl,
        status: "pending",
    };
};
const notifySettled = (onSettled: ((o: any) => void) | undefined, outcome: any) => {
    try {
        onSettled?.(outcome);
    }
    catch {
        // reporting how an import ended must never change how it ends
    }
};
export async function autoImportPostEngagers(_db, input, log) {
    const { target_count, account_id, social_id, campaign_id, lead_sheet_id, onSettled } = input;
    if (!campaign_id && !lead_sheet_id) {
        throw new Error("Either campaign_id or lead_sheet_id is required");
    }
    // `workspace_id` (every request path passes the verified one): only a list or campaign of that workspace is a target. Without it
    // a campaign_id that is really another customer's lead sheet id fell back to lead_sheets and the leads went into their list.
    const inWs = input.workspace_id ? " AND workspace_id = ?" : "";
    const wsArgs = (id: string) => (input.workspace_id ? [id, input.workspace_id] : [id]);
    let isLeadSheet = false;
    let entityId = null;
    let entityCollection = null;
    let targetEntity = null;
    let workspaceId = null;
    let startingLeadCount = 0;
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
    const resolvedLeadSheetId = resolveLeadSheetId({
        lead_sheet_id,
        isLeadSheet,
        entityId,
        targetEntity,
    });
    const { apiKey, apiUrl } = getUnipileConfig();
    // Resolve the caller-supplied `account_id` (which may be the linkedin_accounts.id UUID
    // or the Unipile account id string) to the actual Unipile-hosted account id we need to
    // send on every Unipile API call. Throws `account_not_found` if no row matches.
    // only an account of the list's own workspace: the engagers are read through that LinkedIn session
    const { unipileAccountId } = await resolveUnipileAccountId(account_id, workspaceId);
    await execute(`UPDATE ${entityCollection === "leadSheets" ? "lead_sheets" : "campaigns"} SET import_status = ?, import_progress = ?, import_target_count = ?, leads_at_start_of_import_job = ?, import_last_error = ? WHERE id = ?`, ["in_progress", 0, target_count, startingLeadCount, null, entityId]);
    log.info(`[AUTO_IMPORT_POST] Import started for ${isLeadSheet ? "Lead Sheet" : "Campaign"} ${entityId}, target: ${target_count}`);
    let importedCount = 0;
    let cursor = null;
    let batchNumber = 0;
    const limit = 100;
    const firstPageLimit = Math.min(target_count, limit);
    const appwriteLeads = [];
    const url = new URL(`${apiUrl}/api/v1/posts/${encodeURIComponent(social_id)}/reactions`);
    url.searchParams.set("account_id", unipileAccountId);
    url.searchParams.set("limit", String(firstPageLimit));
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
    const items = Array.isArray(data.items) ? data.items : [];
    const paging = data.paging;
    cursor = (paging?.cursor ?? data.cursor ?? paging?.next_cursor ?? data.next_cursor ?? null);
    if (items.length > 0) {
        requireLeadSheetIdForDedup(resolvedLeadSheetId, "autoImportPostEngagers");
        const authorIds = items.map(getProfileIdFromReactionItem).filter(Boolean);
        const existingIds = await queryExistingLeadsByProfileIds(_db, null, resolvedLeadSheetId, authorIds);
        const { items: newItems } = filterByLeadSheetProfileDedup(items, existingIds, getProfileIdFromReactionItem);
        const newLeads = newItems
            .map((item) => buildLeadFromReaction(item, campaign_id || null, resolvedLeadSheetId, workspaceId))
            .slice(0, target_count);
        for (const lead of newLeads) {
            if (!lead.profile_id)
                continue;
            try {
                const leadId = randomUUID();
                await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, name, first_name, last_name, headline, profile_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
                    leadId,
                    lead.campaign_id, lead.lead_sheet_id, lead.workspace_id, lead.profile_id,
                    lead.name, lead.first_name, lead.last_name, lead.headline, lead.profile_url, lead.status,
                ]);
                markProfileImported(existingIds, lead.profile_id);
                importedCount++;
                if (importedCount >= target_count)
                    break;
                appwriteLeads.push({
                    profile_id: lead.profile_id || null,
                    name: lead.name || null,
                    first_name: lead.first_name || null,
                    last_name: lead.last_name || null,
                    profile_url: lead.profile_url || null,
                    headline: lead.headline || null,
                    status: lead.status || "pending",
                    process_step: "profile_view",
                    lead_sheet_id: lead.lead_sheet_id || null,
                    campaign_id: lead.campaign_id || null,
                    workspace_id: lead.workspace_id || null,
                });
            }
            catch (createErr) {
                log.info(`[AUTO_IMPORT_POST] Failed to create lead: ${createErr.message}`);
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
    }
    const remaining = target_count - importedCount;
    if (remaining > 0 && cursor) {
        setTimeout(async () => {
            const backgroundLog = log;
            let bgImportedCount = 0;
            let bgCursor = cursor;
            const bgAppwriteLeads = [];
            try {
                while (bgImportedCount < remaining) {
                    batchNumber++;
                    const batchUrl = new URL(`${apiUrl}/api/v1/posts/${encodeURIComponent(social_id)}/reactions`);
                    batchUrl.searchParams.set("account_id", unipileAccountId);
                    // Pass `limit` so Unipile doesn't fall back to its small default page size (~10).
                    // Match the first page's effective batch size (capped at `limit`, capped at `remaining`).
                    batchUrl.searchParams.set("limit", String(Math.min(limit, Math.max(1, remaining - bgImportedCount))));
                    if (bgCursor) {
                        batchUrl.searchParams.set("cursor", bgCursor);
                    }
                    const batchResponse = await fetch(batchUrl.toString(), {
                        method: "GET",
                        headers: {
                            accept: "application/json",
                            "X-API-KEY": apiKey,
                        },
                    });
                    if (!batchResponse.ok) {
                        const text = await batchResponse.text();
                        throw new LinkedInServiceError(batchResponse.status, text);
                    }
                    const batchData = await batchResponse.json();
                    const batchItems = Array.isArray(batchData.items) ? batchData.items : [];
                    const batchPaging = batchData.paging;
                    if (batchItems.length === 0 && !batchPaging?.cursor && !batchData.cursor) {
                        break;
                    }
                    const profileIds = batchItems.map(getProfileIdFromReactionItem).filter(Boolean);
                    const existingIds = await queryExistingLeadsByProfileIds(_db, null, resolvedLeadSheetId, profileIds);
                    const { items: newBatchItems } = filterByLeadSheetProfileDedup(batchItems, existingIds, getProfileIdFromReactionItem);
                    const newBatchLeads = newBatchItems.map((item) => buildLeadFromReaction(item, campaign_id || null, resolvedLeadSheetId, workspaceId));
                    for (const lead of newBatchLeads) {
                        if (!lead.profile_id)
                            continue;
                        try {
                            const leadId = randomUUID();
                            await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, name, first_name, last_name, headline, profile_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
                                leadId,
                                lead.campaign_id, lead.lead_sheet_id, lead.workspace_id, lead.profile_id,
                                lead.name, lead.first_name, lead.last_name, lead.headline, lead.profile_url, lead.status,
                            ]);
                            markProfileImported(existingIds, lead.profile_id);
                            bgImportedCount++;
                            if (bgImportedCount >= remaining)
                                break;
                            bgAppwriteLeads.push({
                                profile_id: lead.profile_id || null,
                                name: lead.name || null,
                                first_name: lead.first_name || null,
                                last_name: lead.last_name || null,
                                profile_url: lead.profile_url || null,
                                headline: lead.headline || null,
                                status: lead.status || "pending",
                                process_step: "profile_view",
                                lead_sheet_id: lead.lead_sheet_id || null,
                                campaign_id: lead.campaign_id || null,
                                workspace_id: lead.workspace_id || null,
                            });
                        }
                        catch (createErr) {
                            backgroundLog.info(`[AUTO_IMPORT_POST] Failed to create lead: ${createErr.message}`);
                        }
                    }
                    const totalImported = importedCount + bgImportedCount;
                    const progress = Math.round(Math.min(100, (totalImported / (startingLeadCount + target_count)) * 100));
                    if (entityCollection === "leadSheets" && entityId) {
                        await execute(`UPDATE lead_sheets SET lead_count = ?, import_progress = ?, import_status = ? WHERE id = ?`, [totalImported, progress, "in_progress", entityId]);
                    }
                    else if (entityId) {
                        await execute(`UPDATE campaigns SET total_leads = ?, import_progress = ?, import_status = ? WHERE id = ?`, [totalImported, progress, "in_progress", entityId]);
                    }
                    bgCursor = (batchPaging?.cursor ?? batchData.cursor ?? batchPaging?.next_cursor ?? batchData.next_cursor ?? null);
                    if (!bgCursor)
                        break;
                    await sleep(1000);
                }
            }
            catch (err) {
                backgroundLog.info(`[AUTO_IMPORT_POST] Background error: ${err.message}`);
                notifySettled(onSettled, { status: "failed", created_count: importedCount + bgImportedCount, error: (err as Error).message });
                if (entityCollection === "leadSheets" && entityId) {
                    await execute(`UPDATE lead_sheets SET import_status = ?, import_last_error = ? WHERE id = ?`, ["failed", err.message, entityId]);
                }
                else if (entityId) {
                    await execute(`UPDATE campaigns SET import_status = ?, import_last_error = ? WHERE id = ?`, ["failed", err.message, entityId]);
                }
                return;
            }
            const finalTotal = startingLeadCount + importedCount + bgImportedCount;
            notifySettled(onSettled, { status: "completed", created_count: importedCount + bgImportedCount });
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
            backgroundLog.info(`[AUTO_IMPORT_POST] Background completed: ${bgImportedCount} leads imported`);
            // Sync to Appwrite (dual-write — non-fatal)
            if (bgAppwriteLeads.length > 0 && resolvedLeadSheetId) {
                await syncLeadsToAppwrite(bgAppwriteLeads, resolvedLeadSheetId, backgroundLog);
            }
            if (entityCollection === "leadSheets" && entityId) {
                await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "idle" }, backgroundLog);
            }
            else if (entityId) {
                await syncCampaignToAppwrite({ campaign_id: entityId, import_status: "idle" }, backgroundLog);
            }
        }, 0);
    }
    else {
        // nothing left for a background pass: the import is done
        notifySettled(onSettled, { status: "completed", created_count: importedCount });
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
        // Sync to Appwrite (dual-write)
        if (appwriteLeads.length > 0 && resolvedLeadSheetId) {
            await syncLeadsToAppwrite(appwriteLeads, resolvedLeadSheetId, log);
        }
        if (entityCollection === "leadSheets" && entityId) {
            await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "idle" }, log);
        }
        else if (entityId) {
            await syncCampaignToAppwrite({ campaign_id: entityId, import_status: "idle" }, log);
        }
    }
    const total = startingLeadCount + importedCount;
    log.info(`[AUTO_IMPORT_POST] Completed: ${importedCount}/${target_count} leads imported (total: ${total})`);
    return {
        success: true,
        message: "Import started in background",
        imported_count: importedCount,
        total,
    };
}
