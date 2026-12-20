import { randomUUID } from "node:crypto";
import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { cleanExcludedKeywords, withKeywordExclusions } from "../lib/keyword-exclusions.js";
import { getProfileIdFromProfile, queryExistingLeadsByProfileIds, filterByLeadSheetProfileDedup, markProfileImported, resolveLeadSheetId, requireLeadSheetIdForDedup, } from "./lib/lead-dedup.js";
import { toNetworkDistance, toLanguageCodes, toPlainIdList, toCompanyType, unsupportedExcludes, unsupportedExcludeMessage } from "../lib/salesnav-filters.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { syncLeadSheetToAppwrite, syncCampaignToAppwrite, syncLeadsToAppwrite, } from "./lib/appwrite-sync.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanArray = (arr) => Array.isArray(arr) ? arr.filter((value) => value !== null && value !== undefined && value !== "") : [];
export const buildSalesNavigatorPayload = (params) => {
    // LinkedIn cannot exclude by group or by "connections of"; running anyway would silently ignore the exclusion.
    const excludeNames = unsupportedExcludes(params);
    if (excludeNames.length > 0)
        throw new Error(unsupportedExcludeMessage(excludeNames));
    const degrees = toNetworkDistance(params.network_distance);
    const payload: Record<string, any> = {
        api: "sales_navigator",
        category: "people",
        network_distance: degrees.length ? degrees : [1, 2, 3],
    };
    const addIncludeExclude = (key, filterData) => {
        if (!filterData || typeof filterData !== "object")
            return;
        const filterObj = filterData;
        const includes = cleanArray(filterObj.include);
        const excludes = cleanArray(filterObj.exclude);
        if (!includes.length && !excludes.length)
            return;
        payload[key] = {};
        if (includes.length)
            payload[key].include = includes;
        if (excludes.length)
            payload[key].exclude = excludes;
    };
    if (params.keywords?.toString().trim())
        payload.keywords = params.keywords.toString().trim();
    addIncludeExclude("location", params.location);
    addIncludeExclude("industry", params.industry);
    addIncludeExclude("company", params.company);
    addIncludeExclude("past_company", params.past_company);
    addIncludeExclude("company_location", params.company_location);
    addIncludeExclude("function", params.function);
    addIncludeExclude("role", params.role);
    addIncludeExclude("past_role", params.past_role);
    // groups and connections_of are plain id arrays for Unipile, not { include: [...] }.
    const groupIds = toPlainIdList(params.groups);
    if (groupIds.length)
        payload.groups = groupIds;
    const connectionIds = toPlainIdList(params.connections_of);
    if (connectionIds.length)
        payload.connections_of = connectionIds;
    addIncludeExclude("school", params.school);
    if (Array.isArray(params.company_headcount) && params.company_headcount.length) {
        const mapRange = (range) => {
            switch (range) {
                case "1-10": return { min: 1, max: 10 };
                case "11-50": return { min: 11, max: 50 };
                case "51-200": return { min: 51, max: 200 };
                case "201-500": return { min: 201, max: 500 };
                case "501-1,000": return { min: 501, max: 1000 };
                case "1,001-5,000": return { min: 1001, max: 5000 };
                case "5,000-10,000": return { min: 5001, max: 10000 };
                case "10,000+": return { min: 10001 };
                default: return null;
            }
        };
        const headcounts = params.company_headcount.map(mapRange).filter(Boolean);
        if (headcounts.length)
            payload.company_headcount = headcounts;
    }
    if (Array.isArray(params.company_type) && params.company_type.length)
        payload.company_type = params.company_type.map(toCompanyType);
    if (Array.isArray(params.seniority) && params.seniority.length)
        payload.seniority = { include: params.seniority };
    if (params.first_name?.toString().trim())
        payload.first_name = params.first_name.toString().trim();
    if (params.last_name?.toString().trim())
        payload.last_name = params.last_name.toString().trim();
    const languageCodes = toLanguageCodes(params.profile_language);
    if (languageCodes.length)
        payload.profile_language = languageCodes;
    if (params.following_your_company === true)
        payload.following_your_company = true;
    if (params.viewed_your_profile_recently === true)
        payload.viewed_your_profile_recently = true;
    if (params.past_colleague === true)
        payload.past_colleague = true;
    if (params.shared_experiences === true)
        payload.shared_experiences = true;
    if (params.changed_jobs === true)
        payload.changed_jobs = true;
    if (params.posted_on_linkedin === true)
        payload.posted_on_linkedin = true;
    return payload;
};
/**
 * Normalize the search_params.filters shape so downstream code can always read
 * `filters[axis] = [{ id, name, urn }]` regardless of how the caller sent it
 * (snake_case or camelCase, JSON-string or plain object, single-value or array).
 *
 * Returns: {
 *   keywords: string | undefined,            // legacy: single string
 *   filters: { [axis]: [{ id, name, urn }] }
 * }
 */
const normalizeSearchParams = (search_params) => {
    let f = (search_params?.selectedFilters ?? search_params?.selected_filters) || {};
    if (typeof f === "string") {
        try {
            const parsed = JSON.parse(f);
            f = typeof parsed === "object" && parsed !== null ? parsed : {};
        }
        catch {
            f = {};
        }
    }
    // Coerce each axis's values to [{id,name,urn}] objects.
    const out = {};
    for (const [axis, raw] of Object.entries(f)) {
        if (!Array.isArray(raw))
            continue;
        out[axis] = raw
            .filter((item) => item != null)
            .map((item) => {
                if (typeof item === "string") {
                    return { id: item, name: item, urn: item };
                }
                if (typeof item === "object") {
                    return {
                        id: String(item.id ?? item.urn ?? ""),
                        name: String(item.name ?? item.title ?? ""),
                        urn: String(item.urn ?? item.id ?? ""),
                    };
                }
                return null;
            })
            .filter((x) => x && x.id);
    }
    // Normalize keywords: accept string OR array.
    let keywords = search_params?.keywords;
    if (Array.isArray(keywords)) {
        keywords = keywords.filter((k) => typeof k === "string" && k.trim()).map((k) => k.trim());
        if (keywords.length === 0)
            keywords = undefined;
    }
    else if (typeof keywords === "string") {
        keywords = keywords.trim() || undefined;
    }
    else {
        keywords = undefined;
    }
    // "Must exclude" keywords become `NOT "word"` on every keyword the import will search for.
    const excludedKeywords = cleanExcludedKeywords(search_params?.excluded_keywords);
    if (excludedKeywords.length > 0 && keywords) {
        keywords = Array.isArray(keywords)
            ? keywords.map((k) => withKeywordExclusions(k, excludedKeywords))
            : withKeywordExclusions(keywords, excludedKeywords);
    }
    return { keywords, filters: out };
};

const buildClassicPayload = (params) => {
    const payload = {
        api: "classic",
        category: "people",
        network_distance: [2, 3],
    };
    if (params.keywords?.toString().trim())
        payload.keywords = params.keywords.toString().trim();
    let filters = (params.selectedFilters || params.selected_filters) || {};
    if (typeof filters === "string") {
        try {
            const parsed = JSON.parse(filters);
            filters = typeof parsed === "object" && parsed !== null ? parsed : {};
        }
        catch {
            filters = {};
        }
    }
    const transform = (items) => Array.isArray(items)
        ? items.filter((item) => item && (item.id || item.urn))
            .map((item) => (item.id ?? item.urn))
        : [];
    const locations = transform(filters.locations);
    if (locations.length)
        payload.location = locations;
    const industries = transform(filters.industries);
    if (industries.length)
        payload.industry = industries;
    const currentCompanies = transform(filters.current_companies);
    if (currentCompanies.length)
        payload.company = currentCompanies;
    const pastCompanies = transform(filters.past_companies);
    if (pastCompanies.length)
        payload.past_company = pastCompanies;
    const schools = transform(filters.schools);
    if (schools.length)
        payload.school = schools;
    return payload;
};

/**
 * Build the list of variations (cartesian cells) for the cycle.
 *
 * LinkedIn classic (free) caps each Unipile search at ~250-470 results. To
 * exceed that cap, we run ONE Unipile search per variation. Each variation
 * is a single payload that the existing single-search paginator (Unipile
 * core) consumes. The deduped union across variations is the final result.
 *
 * If no axis has more than one value → return one variation with the user's
 * full search params (legacy single-query behavior).
 *
 * If keywords is a multi-word string like "agency founder" we keep it as a
 * single phrase — we don't split it. We only fan when the user explicitly
 * provided an array of keywords or multiple values of a filter axis.
 */
const buildVariations = (normalized) => {
    const AXES = [
        "locations", "industries", "current_companies", "past_companies",
        "schools", "skills", "connections_of", "followers_of", "profile_languages",
    ];
    const { keywords, filters } = normalized;

    const candidates = [];
    if (Array.isArray(keywords) && keywords.length >= 2) {
        candidates.push({ axis: "keywords", values: keywords });
    }
    for (const axis of AXES) {
        const vals = filters[axis];
        if (Array.isArray(vals) && vals.length >= 2) {
            candidates.push({ axis, values: vals });
        }
    }

    if (candidates.length === 0) {
        return [{ keywords, filters }];
    }

    // Pick the largest axis to fan across. This minimizes total API calls
    // (single-axis fan-out = N variations, full cartesian = N×M×...).
    candidates.sort((a, b) => b.values.length - a.values.length);
    const primary = candidates[0];

    const variations = [];
    for (const value of primary.values) {
        const cellKeywords = primary.axis === "keywords" ? value : keywords;
        const cellFilters = { ...filters };
        if (primary.axis !== "keywords") {
            cellFilters[primary.axis] = [value];
        }
        variations.push({ keywords: cellKeywords, filters: cellFilters });
    }
    return variations;
};
const buildLeadFromProfile = (profile, campaignId, leadSheetId, workspaceId) => {
    const profileId = String(profile.id || profile.profile_id || profile.member_urn || "");
    const fullName = String(profile.name || "");
    const nameParts = fullName.split(" ");
    const firstName = nameParts[0] || "";
    const lastName = nameParts.slice(1).join(" ") || "";
    const profileUrl = String(profile.profile_url || profile.profileUrl || "");
    return {
        id: randomUUID(),
        campaignId: campaignId || null,
        leadSheetId,
        workspaceId,
        profileId,
        memberUrn: profile.member_urn || null,
        name: fullName,
        firstName,
        lastName,
        profileUrl: profileUrl || null,
        profilePictureUrl: profile.profile_picture_url ?? profile.profilePictureUrl ?? null,
        location: String(profile.location || "") || null,
        headline: String(profile.headline || "") || null,
        occupation: String(profile.occupation || profile.headline || "") || null,
        currentCompany: String(profile.current_company || "") || null,
        sharedConnectionsCount: typeof profile.shared_connections_count === "number" ? profile.shared_connections_count : 0,
        status: "pending",
        hasConnectionNote: false,
        createdAt: new Date(),
        updatedAt: new Date(),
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
export async function autoImportLeads(db, input, log) {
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
    let isSalesNavigator = false;
    let entityCollection = null;
    if (lead_sheet_id) {
        isLeadSheet = true;
        entityId = lead_sheet_id;
        entityCollection = "leadSheets";
        targetEntity = await queryOne(`SELECT * FROM lead_sheets WHERE id = ?${inWs}`, wsArgs(lead_sheet_id));
        if (!targetEntity) {
            throw new Error("Lead sheet not found");
        }
        workspaceId = targetEntity.workspace_id ?? null;
        startingLeadCount = targetEntity.lead_count || 0;
        isSalesNavigator = targetEntity.source_type === "sales_navigator";
    }
    else if (campaign_id) {
        entityId = campaign_id;
        entityCollection = "campaigns";
        targetEntity = await queryOne(`SELECT * FROM campaigns WHERE id = ?${inWs}`, wsArgs(campaign_id));
        if (!targetEntity) {
            const lsResult = await queryOne(`SELECT * FROM lead_sheets WHERE id = ?${inWs}`, wsArgs(campaign_id));
            if (lsResult) {
                targetEntity = lsResult;
                isLeadSheet = true;
                entityCollection = "leadSheets";
            }
        }
        if (!targetEntity) {
            throw new Error("Campaign not found");
        }
        workspaceId = targetEntity.workspace_id ?? null;
        startingLeadCount = isLeadSheet
            ? targetEntity.lead_count || 0
            : targetEntity.total_leads || 0;
        isSalesNavigator = targetEntity.source_type === "sales_navigator";
    }
    if (!entityId || !workspaceId || !entityCollection) {
        throw new Error("Failed to resolve entity");
    }
    const { apiKey, apiUrl } = getUnipileConfig();
    // Resolve the caller's `account_id` (which may be the linkedin_accounts.id UUID) to
    // the Unipile-hosted account id before talking to Unipile.
    // only an account of the list's own workspace: the search runs through that LinkedIn session
    const { unipileAccountId } = await resolveUnipileAccountId(search_params.account_id, workspaceId);
    const updateData = {
        importStatus: "in_progress",
        importProgress: 0,
        importTargetCount: target_count,
        leadsAtStartOfImportJob: startingLeadCount,
        importLastError: null,
    };
    if (entityCollection === "leadSheets") {
        await execute("UPDATE lead_sheets SET import_status = ?, import_progress = ?, leads_at_start_of_import_job = ?, import_target_count = ?, import_last_error = ? WHERE id = ?", [updateData.importStatus, updateData.importProgress, updateData.leadsAtStartOfImportJob, updateData.importTargetCount, updateData.importLastError, entityId]);
    }
    else {
        await execute("UPDATE campaigns SET import_status = ?, import_progress = ?, leads_at_start_of_import_job = ?, import_target_count = ?, import_last_error = ? WHERE id = ?", [updateData.importStatus, updateData.importProgress, updateData.leadsAtStartOfImportJob, updateData.importTargetCount, updateData.importLastError, entityId]);
    }
    const resolvedLeadSheetId = resolveLeadSheetId({
        lead_sheet_id,
        isLeadSheet,
        entityId,
        targetEntity,
    });
    requireLeadSheetIdForDedup(resolvedLeadSheetId, "autoImportLeads");
    // Match V1: campaign_id is optional, pass whatever was provided (null if not set)
    const effectiveCampaignId = campaign_id || null;
    // V1 also writes debug snapshot to import_last_error before starting the loop
    const debugSnapshot = `[AUTO_IMPORT] ========================================\n` +
        `[AUTO_IMPORT] BACKGROUND JOB STARTING\n` +
        `[AUTO_IMPORT] Entity: ${isLeadSheet ? "LeadSheet" : "Campaign"} ID: ${entityId}\n` +
        `[AUTO_IMPORT] lead_sheet_id for dedup: ${resolvedLeadSheetId}\n` +
        `[AUTO_IMPORT] Target count: ${target_count}\n` +
        `[AUTO_IMPORT] Starting lead count: ${startingLeadCount}\n` +
        `[AUTO_IMPORT] Workspace ID: ${workspaceId}\n` +
        `[AUTO_IMPORT] Source type: ${isSalesNavigator ? "sales_navigator" : "classic"}\n` +
        `[AUTO_IMPORT] Initial cursor: ${search_params.cursor ?? search_params.cursor_id ?? "null"}\n` +
        `[AUTO_IMPORT] Account ID: ${search_params.account_id}\n` +
        `[AUTO_IMPORT] ========================================`;
    if (entityCollection === "leadSheets") {
        await execute("UPDATE lead_sheets SET import_last_error = ? WHERE id = ?", [debugSnapshot, entityId]);
    }
    else {
        await execute("UPDATE campaigns SET import_last_error = ? WHERE id = ?", [debugSnapshot, entityId]);
    }
    log.info(`[AUTO_IMPORT] Import started for ${isLeadSheet ? "Lead Sheet" : "Campaign"} ${entityId}, target: ${target_count}, lead_sheet_id: ${resolvedLeadSheetId}`);
    setTimeout(() => {
        void (async () => {
            let importedCount = 0;
            let batchNumber = 0;
            const appwriteLeads = [];
            const markFailed = async (message) => {
                if (entityCollection === "leadSheets" && entityId) {
                    await execute("UPDATE lead_sheets SET import_status = ?, import_last_error = ? WHERE id = ?", ["failed", message, entityId]);
                }
                else if (entityId) {
                    await execute("UPDATE campaigns SET import_status = ?, import_last_error = ? WHERE id = ?", ["failed", message, entityId]);
                }
            };

            // ============================================================================
            // UNIPILE CORE (single-search paginator)
            // ----------------------------------------------------------------------------
            // Takes ONE search payload, paginates through Unipile's cursor chain,
            // dedups against existing leads in the sheet, inserts them. The cycle
            // orchestrator below calls this ONCE PER VARIATION. The core code
            // itself is unchanged from the previous design — it's just been
            // extracted into a closure so the orchestrator can drive it.
            // ============================================================================
            const runVariationCore = async (variation) => {
                let cursor = (search_params.cursor ?? search_params.cursor_id ?? null);
                let consecutiveEmpty = 0;
                const MAX_EMPTY = 5;

                // Build this variation's payload from the supplied cell shape.
                // buildClassicPayload takes (params) with `keywords` (string OR
                // array) and `selectedFilters`/`selected_filters`. We pass a
                // synthetic params object that includes the variation's
                // single-value filter so the inner payload reflects only this
                // variation's data.
                const variationParams = {
                    ...search_params,
                    keywords: variation.keywords,
                    // buildClassicPayload reads selectedFilters OR selected_filters
                    selectedFilters: variation.filters,
                };
                const buildPayload = isSalesNavigator
                    ? () => buildSalesNavigatorPayload(variationParams)
                    : () => buildClassicPayload(variationParams);

                const fetchOnePage = async (pageCursor) => {
                    const pageUrl = new URL(`${apiUrl}/api/v1/linkedin/search`);
                    pageUrl.searchParams.set("limit", isSalesNavigator ? "50" : "10");
                    pageUrl.searchParams.set("account_id", unipileAccountId);
                    const pagePayload = pageCursor
                        ? { cursor: pageCursor }
                        : buildPayload();
                    const r = await fetch(pageUrl.toString(), {
                        method: "POST",
                        headers: {
                            accept: "application/json",
                            "content-type": "application/json",
                            "X-API-KEY": apiKey,
                        },
                        body: JSON.stringify(pagePayload),
                    });
                    if (!r.ok) {
                        const text = await r.text();
                        throw new LinkedInServiceError(r.status, text);
                    }
                    const j = await r.json();
                    return {
                        items: Array.isArray(j.items) ? j.items : [],
                        nextCursor: j.cursor ?? j.paging?.cursor ?? j.paging?.next_cursor ?? j.next_cursor ?? null,
                    };
                };

                while (importedCount < target_count) {
                    batchNumber++;
                    log.info(`[AUTO_IMPORT] BATCH #${batchNumber}: imported=${importedCount}/${target_count}`);
                    // SEQUENTIAL pagination — one Unipile call per page, cursor
                    // threaded into the next call. Unipile LinkedIn classic search
                    // is hard-capped at 10 items/page; we can't get more per
                    // call. Previous design tried 5-way parallel pages but the
                    // cursor-threading across parallel IIFEs was racy (all
                    // 5 calls started with the same cursor → all returned the
                    // same first page → dedup ate them).
                    const { items, nextCursor: pageNextCursor } = await fetchOnePage(cursor);
                    const profiles = items.filter((item) => (item.name || "").toLowerCase() !== "linkedin member");
                    const profileIds = profiles
                        .map((p) => getProfileIdFromProfile(p))
                        .filter(Boolean);
                    let existingIds = new Set();
                    if (profileIds.length && resolvedLeadSheetId) {
                        existingIds = await queryExistingLeadsByProfileIds(undefined, undefined, resolvedLeadSheetId, profileIds);
                    }
                    const { items: newProfiles } = filterByLeadSheetProfileDedup(profiles, existingIds, getProfileIdFromProfile);
                    const newLeads = newProfiles
                        .map((profile) => buildLeadFromProfile(profile, effectiveCampaignId, resolvedLeadSheetId, workspaceId))
                        .filter((lead) => Boolean(lead.profileId));
                    if (newLeads.length === 0) {
                        consecutiveEmpty++;
                    }
                    else {
                        consecutiveEmpty = 0;
                    }
                    let createdCount = 0;
                    let failedCount = 0;
                    for (const lead of newLeads) {
                        try {
                            await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, workspace_id, profile_id, member_urn, name, first_name, last_name, profile_url, profile_picture_url, location, headline, occupation, current_company, shared_connections_count, status, has_connection_note, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                                lead.id, lead.campaignId, lead.leadSheetId, lead.workspaceId,
                                lead.profileId, lead.memberUrn, lead.name, lead.firstName, lead.lastName,
                                lead.profileUrl, lead.profilePictureUrl, lead.location, lead.headline,
                                lead.occupation, lead.currentCompany, lead.sharedConnectionsCount,
                                lead.status, lead.hasConnectionNote, lead.createdAt, lead.updatedAt,
                            ]);
                            markProfileImported(existingIds, lead.profileId);
                            importedCount++;
                            createdCount++;
                            appwriteLeads.push({
                                profile_id: lead.profileId || null,
                                name: lead.name || null,
                                first_name: lead.firstName || null,
                                last_name: lead.lastName || null,
                                profile_url: lead.profileUrl || null,
                                profile_picture_url: lead.profilePictureUrl || null,
                                location: lead.location || null,
                                headline: lead.headline || null,
                                occupation: lead.occupation || null,
                                current_company: lead.currentCompany || null,
                                status: lead.status,
                                process_step: "profile_view",
                                lead_sheet_id: lead.leadSheetId,
                                campaign_id: lead.campaignId,
                                workspace_id: lead.workspaceId,
                                member_urn: lead.memberUrn,
                                shared_connections_count: lead.sharedConnectionsCount,
                            });
                            if (importedCount >= target_count) {
                                break;
                            }
                        }
                        catch (createErr) {
                            failedCount++;
                        }
                    }
                    log.info(`[AUTO_IMPORT] BATCH #${batchNumber} SUMMARY: received=${profiles.length} new=${newLeads.length} imported=${importedCount}/${target_count}`);
                    const newTotal = startingLeadCount + importedCount;
                    const targetTotal = startingLeadCount + target_count;
                    const progress = Math.round(Math.min(100, (newTotal / Math.max(targetTotal, 1)) * 100));
                    if (entityCollection === "leadSheets" && entityId) {
                        await execute("UPDATE lead_sheets SET lead_count = ?, import_progress = ?, import_status = ? WHERE id = ?", [newTotal, progress, "in_progress", entityId]);
                    }
                    else if (entityId) {
                        await execute("UPDATE campaigns SET total_leads = ?, import_progress = ?, import_status = ? WHERE id = ?", [newTotal, progress, "in_progress", entityId]);
                    }
                    if (importedCount >= target_count) {
                        log.info(`[AUTO_IMPORT] TARGET REACHED ${importedCount}/${target_count}`);
                        return;
                    }
                    if (!pageNextCursor) {
                        log.info(`[AUTO_IMPORT] Variation exhausted at imported=${importedCount}/${target_count}`);
                        return;
                    }
                    if (consecutiveEmpty >= MAX_EMPTY) {
                        log.info(`[AUTO_IMPORT] Variation stuck (${consecutiveEmpty} empty pages) — moving on`);
                        return;
                    }
                    cursor = pageNextCursor;
                    await sleep(1500);
                }
            };

            // ============================================================================
            // CYCLE ORCHESTRATOR
            // ----------------------------------------------------------------------------
            // Build the variation list from the user's search params, then call the
            // Unipile core ONCE PER VARIATION. Cross-variation dedup is implicit
            // (DB unique constraint on profile_id+lead_sheet_id).
            // ============================================================================
            try {
                const normalized = normalizeSearchParams(search_params);
                const variations = buildVariations(normalized);
                log.info(`[AUTO_IMPORT] Cycle started: ${variations.length} variation(s)`);
                for (let vIdx = 0; vIdx < variations.length; vIdx++) {
                    if (importedCount >= target_count) {
                        log.info(`[AUTO_IMPORT] Target reached, stopping cycle at variation ${vIdx + 1}/${variations.length}`);
                        break;
                    }
                    const variation = variations[vIdx];
                    const variationLabel = JSON.stringify(variation).substring(0, 100);
                    log.info(`[AUTO_IMPORT] ===== VARIATION ${vIdx + 1}/${variations.length} ===== ${variationLabel}`);
                    try {
                        await runVariationCore(variation);
                    }
                    catch (variationErr) {
                        log.warn(`[AUTO_IMPORT] Variation ${vIdx + 1} failed: ${variationErr instanceof Error ? variationErr.message : String(variationErr)} — continuing to next variation`);
                    }
                }
                const reachedTarget = importedCount >= target_count;
                log.info(`[AUTO_IMPORT] CYCLE COMPLETED: imported=${importedCount}/${target_count} batches=${batchNumber} reached=${reachedTarget}`);
                const finalProgress = Math.round((importedCount / Math.max(target_count, 1)) * 100);
                const finalStatus = reachedTarget ? "completed" : "partial";
                // JSON-shaped stop reason so the UI / future debugging can read it as data.
                const stopReason = JSON.stringify({
                    imported: importedCount,
                    target: target_count,
                    batches: batchNumber,
                    variations: variations.length,
                    reached: reachedTarget,
                    timestamp: new Date().toISOString(),
                });
                // the import run (import_runs) ends here too: people added, completed
                notifySettled(onSettled, { status: "completed", created_count: importedCount });
                if (entityCollection === "leadSheets" && entityId) {
                    await execute("UPDATE lead_sheets SET import_status = ?, import_progress = ?, import_last_error = ? WHERE id = ?", [finalStatus, finalProgress, stopReason, entityId]);
                }
                else if (entityId) {
                    await execute("UPDATE campaigns SET import_status = ?, import_progress = ?, import_last_error = ? WHERE id = ?", [finalStatus, finalProgress, stopReason, entityId]);
                }
                await sleep(4000);
                if (entityCollection === "leadSheets" && entityId) {
                    await execute("UPDATE lead_sheets SET import_status = ? WHERE id = ?", ["idle", entityId]);
                }
                else if (entityId) {
                    await execute("UPDATE campaigns SET import_status = ? WHERE id = ?", ["idle", entityId]);
                }
                log.info(`[AUTO_IMPORT] Status set to 'idle'`);
                if (appwriteLeads.length > 0 && resolvedLeadSheetId) {
                    await syncLeadsToAppwrite(appwriteLeads, resolvedLeadSheetId, log);
                }
                if (entityCollection === "leadSheets" && entityId) {
                    await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "idle" }, log);
                }
                else if (campaign_id) {
                    await syncCampaignToAppwrite({ campaign_id, import_status: "idle" }, log);
                }
                log.info(`[AUTO_IMPORT] Completed: ${importedCount}/${target_count} leads imported`);
            }
            catch (backgroundErr) {
                const message = backgroundErr instanceof Error ? backgroundErr.message : String(backgroundErr);
                log.error(`[AUTO_IMPORT] ========================================\n` +
                    `[AUTO_IMPORT] ❌ BACKGROUND JOB ERROR\n` +
                    `[AUTO_IMPORT] Error message: ${message}\n` +
                    `[AUTO_IMPORT] Imported before error: ${importedCount}/${target_count}\n` +
                    `[AUTO_IMPORT] Batches processed: ${batchNumber}\n` +
                    `[AUTO_IMPORT] ========================================`);
                notifySettled(onSettled, { status: "failed", created_count: importedCount, error: message });
                await markFailed(message);
                log.info(`[AUTO_IMPORT] Status set to 'failed'`);
                if (entityCollection === "leadSheets" && entityId) {
                    await syncLeadSheetToAppwrite({ lead_sheet_id: entityId, import_status: "failed", import_last_error: message }, log);
                }
                else if (campaign_id) {
                    await syncCampaignToAppwrite({ campaign_id, import_status: "failed", import_last_error: message }, log);
                }
            }
        })();
    });
    return { success: true, message: "Lead import started in the background." };
}
