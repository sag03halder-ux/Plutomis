/**
 * Appwrite Sync Helper
 *
 * Dual-write bridge: after every MariaDB write, sync the affected
 * Appwrite documents so the frontend (which reads Appwrite via the REST
 * helpers) always sees consistent, fresh data.
 *
 * This is a resilience-first layer — Appwrite failures are logged but
 * never crash the import. The MariaDB write is always the source of truth.
 */
import { Client, Databases, ID } from "node-appwrite";
// ── Config ──────────────────────────────────────────────────────────────────
const APPWRITE_ENDPOINT = process.env["APPWRITE_ENDPOINT"] ||
    process.env["VITE_APPWRITE_ENDPOINT"] ||
    "https://cloud.appwrite.io/v1";
const APPWRITE_PROJECT_ID = process.env["APPWRITE_PROJECT_ID"] ||
    process.env["VITE_APPWRITE_PROJECT_ID"] ||
    "";
const APPWRITE_API_KEY = process.env["APPWRITE_API_KEY"] ||
    process.env["VITE_APPWRITE_API_KEY"] ||
    "";
// Collection IDs (same project, different collections)
const APPWRITE_DATABASE_ID = process.env["APPWRITE_DATABASE_ID"] ||
    process.env["VITE_APPWRITE_DATABASE_ID"] ||
    "69e14297002ea3cbb390"; // fallback to current prod value
const COLLECTION_LEADS = "leads";
const COLLECTION_LEAD_SHEETS = "lead_sheets";
const COLLECTION_CAMPAIGNS = "campaigns";
// ── Toggle ──────────────────────────────────────────────────────────────────
/**
 * Set APPWRITE_SYNC_ENABLED=false to disable Appwrite writes during import.
 * Useful for local dev where Appwrite credentials aren't available.
 */
export const APPWRITE_SYNC_ENABLED = process.env["APPWRITE_SYNC_ENABLED"] !== "false" &&
    Boolean(APPWRITE_PROJECT_ID && APPWRITE_API_KEY);
// ── Client singleton ───────────────────────────────────────────────────────────
let _client = null;
let _databases = null;
function getDatabases() {
    if (!_databases) {
        _client = new Client()
            .setEndpoint(APPWRITE_ENDPOINT)
            .setProject(APPWRITE_PROJECT_ID)
            .setKey(APPWRITE_API_KEY);
        _databases = new Databases(_client);
    }
    return _databases;
}
export async function syncLeadSheetToAppwrite(payload, log) {
    if (!APPWRITE_SYNC_ENABLED)
        return;
    const attrs = {};
    if (payload.import_status !== undefined)
        attrs["import_status"] = payload.import_status;
    if (payload.import_progress !== undefined)
        attrs["import_progress"] = payload.import_progress;
    if (payload.import_last_error !== undefined)
        attrs["import_last_error"] = payload.import_last_error ?? "";
    if (payload.lead_count !== undefined)
        attrs["lead_count"] = payload.lead_count;
    if (payload.$updatedAt !== undefined)
        attrs["$updatedAt"] = payload.$updatedAt;
    if (Object.keys(attrs).length === 0)
        return;
    try {
        await getDatabases().updateDocument(APPWRITE_DATABASE_ID, COLLECTION_LEAD_SHEETS, payload.lead_sheet_id, attrs);
        log.info({ lead_sheet_id: payload.lead_sheet_id, attrs }, "[APPWRITE_SYNC] lead_sheet updated");
    }
    catch (err) {
        log.error({ err, lead_sheet_id: payload.lead_sheet_id }, "[APPWRITE_SYNC] lead_sheet update failed (non-fatal)");
    }
}
export async function syncCampaignToAppwrite(payload, log) {
    if (!APPWRITE_SYNC_ENABLED)
        return;
    const attrs = {};
    if (payload.import_status !== undefined)
        attrs["import_status"] = payload.import_status;
    if (payload.import_progress !== undefined)
        attrs["import_progress"] = payload.import_progress;
    if (payload.import_last_error !== undefined)
        attrs["import_last_error"] = payload.import_last_error ?? "";
    if (payload.total_leads !== undefined)
        attrs["total_leads"] = payload.total_leads;
    if (payload.$updatedAt !== undefined)
        attrs["$updatedAt"] = payload.$updatedAt;
    if (Object.keys(attrs).length === 0)
        return;
    try {
        await getDatabases().updateDocument(APPWRITE_DATABASE_ID, COLLECTION_CAMPAIGNS, payload.campaign_id, attrs);
        log.info({ campaign_id: payload.campaign_id, attrs }, "[APPWRITE_SYNC] campaign updated");
    }
    catch (err) {
        log.error({ err, campaign_id: payload.campaign_id }, "[APPWRITE_SYNC] campaign update failed (non-fatal)");
    }
}
/**
 * Batch-create Appwrite lead documents from an array of lead records.
 * Splits into chunks of 100 (Appwrite bulk limit) and logs failures
 * without crashing the import.
 */
export async function syncLeadsToAppwrite(leads, lead_sheet_id, log) {
    if (!APPWRITE_SYNC_ENABLED || leads.length === 0)
        return { created: 0, failed: 0 };
    const CHUNK = 100;
    let created = 0;
    let failed = 0;
    for (let i = 0; i < leads.length; i += CHUNK) {
        const chunk = leads.slice(i, i + CHUNK);
        // Appwrite doesn't have a true bulk-create API in v11 without tasks.
        // We create documents one-by-one but in parallel within the chunk.
        const results = await Promise.allSettled(chunk.map(async (lead) => {
            const attrs = {
                id: ID.unique(),
                profile_id: lead.profile_id ?? "",
                name: lead.name ?? "",
                first_name: lead.first_name ?? "",
                last_name: lead.last_name ?? "",
                profile_url: lead.profile_url ?? "",
                profile_picture_url: lead.profile_picture_url ?? "",
                location: lead.location ?? "",
                headline: lead.headline ?? "",
                current_company: lead.current_company ?? "",
                email: lead.email ?? "",
                industry: lead.industry ?? "",
                status: lead.status ?? "pending",
                process_step: lead.process_step ?? "profile_view",
                lead_sheet_id: lead.lead_sheet_id ?? lead_sheet_id,
                campaign_id: lead.campaign_id ?? "",
                workspace_id: lead.workspace_id ?? "",
                linkedin_account_id: lead.linkedin_account_id ?? "",
                invitation_id: lead.invitation_id ?? "",
                invitation_shared_secret: lead.invitation_shared_secret ?? "",
                member_urn: lead.member_urn ?? "",
                shared_connections_count: lead.shared_connections_count ?? 0,
            };
            if (lead.accepted_date)
                attrs["accepted_date"] = lead.accepted_date;
            if (lead.experience)
                attrs["experience"] =
                    typeof lead.experience === "string"
                        ? lead.experience
                        : JSON.stringify(lead.experience);
            if (lead.skills)
                attrs["skills"] =
                    typeof lead.skills === "string"
                        ? lead.skills
                        : JSON.stringify(lead.skills);
            if (lead.education)
                attrs["education"] =
                    typeof lead.education === "string"
                        ? lead.education
                        : JSON.stringify(lead.education);
            await getDatabases().createDocument(APPWRITE_DATABASE_ID, COLLECTION_LEADS, attrs["id"], attrs);
        }));
        for (const result of results) {
            if (result.status === "fulfilled") {
                created++;
            }
            else {
                failed++;
                log.warn({ err: result.reason?.message }, "[APPWRITE_SYNC] lead create failed (non-fatal)");
            }
        }
    }
    log.info({ lead_sheet_id, created, failed }, "[APPWRITE_SYNC] batch leads synced to Appwrite");
    return { created, failed };
}
