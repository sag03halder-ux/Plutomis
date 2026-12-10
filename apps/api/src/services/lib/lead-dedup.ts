import { query } from "@plutomis/db";
export const PROFILE_ID_QUERY_BATCH_SIZE = 50;
export function resolveLeadSheetId({ lead_sheet_id, isLeadSheet, entityId, targetEntity, }) {
    return (lead_sheet_id ||
        (isLeadSheet ? entityId : targetEntity?.lead_sheet_id) ||
        null);
}
export function requireLeadSheetIdForDedup(leadSheetId, context = "lead import") {
    if (!leadSheetId) {
        throw new Error(`lead_sheet_id is required for ${context} deduplication`);
    }
    return leadSheetId;
}
export function getProfileIdFromProfile(profile) {
    return profile?.id || profile?.profile_id || profile?.member_urn || null;
}
export function getProfileIdFromReactionItem(item) {
    return item?.author?.id || null;
}
export async function queryExistingLeadsByProfileIds(_db, _leadSheetsTable, leadSheetId, profileIds) {
    const existingIds = new Set();
    if (!leadSheetId || !profileIds?.length) {
        return existingIds;
    }
    const uniqueIds = [...new Set(profileIds.filter(Boolean))];
    for (let i = 0; i < uniqueIds.length; i += PROFILE_ID_QUERY_BATCH_SIZE) {
        const batch = uniqueIds.slice(i, i + PROFILE_ID_QUERY_BATCH_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        const results = await query(`SELECT profile_id FROM leads WHERE lead_sheet_id = ? AND profile_id IN (${placeholders})`, [leadSheetId, ...batch]);
        for (const doc of results) {
            const pid = doc.profile_id;
            if (pid)
                existingIds.add(pid);
        }
    }
    return existingIds;
}
export async function loadLeadSheetProfileIds(_db, _leadSheetsTable, leadSheetId) {
    if (!leadSheetId)
        return new Set();
    const results = await query("SELECT profile_id FROM leads WHERE lead_sheet_id = ?", [leadSheetId]);
    return new Set(results.map((r) => r.profile_id).filter(Boolean));
}
export function markProfileImported(existingIds, profileId) {
    if (profileId)
        existingIds.add(profileId);
}
export function filterByLeadSheetProfileDedup(items, existingIds, getProfileId) {
    const seenInBatch = new Set();
    const kept = [];
    let skipped = 0;
    for (const item of items) {
        const profileId = getProfileId(item);
        if (!profileId || existingIds.has(profileId) || seenInBatch.has(profileId)) {
            skipped++;
            continue;
        }
        seenInBatch.add(profileId);
        kept.push(item);
    }
    return { items: kept, skipped };
}
export async function profileExistsOnLeadSheet(db, leadSheetsTable, leadSheetId, profileId) {
    if (!leadSheetId || !profileId)
        return false;
    const existing = await queryExistingLeadsByProfileIds(db, leadSheetsTable, leadSheetId, [profileId]);
    return existing.has(profileId);
}
