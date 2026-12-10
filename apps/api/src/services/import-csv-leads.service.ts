import { randomUUID } from "node:crypto";
import { query, queryOne, execute } from "@plutomis/db";
import { Client, Storage } from "node-appwrite";
import { syncLeadSheetToAppwrite, syncLeadsToAppwrite } from "./lib/appwrite-sync.js";
import { normalizeLinkedInProfileUrl } from "../lib/linkedin-profile-url.js";
const BATCH_SIZE = 50;
/** The profile id from a LinkedIn profile or Sales Navigator lead URL, or null (see lib/linkedin-profile-url.ts). */
export function extractProfileIdFromUrl(url) {
    return normalizeLinkedInProfileUrl(url)?.profileId ?? null;
}
function splitName(fullName) {
    if (!fullName || typeof fullName !== "string")
        return { firstName: "", lastName: "" };
    const parts = fullName.trim().split(/\s+/);
    if (parts.length === 0)
        return { firstName: "", lastName: "" };
    if (parts.length === 1)
        return { firstName: parts[0], lastName: "" };
    return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}
function parseCsv(csvText) {
    const rows = [];
    let currentRow = [];
    let currentCell = "";
    let inQuotes = false;
    let headers = null;
    for (let i = 0; i < csvText.length; i++) {
        const char = csvText[i];
        const nextChar = csvText[i + 1];
        if (char === '"') {
            if (inQuotes && nextChar === '"') {
                currentCell += '"';
                i++;
            }
            else {
                inQuotes = !inQuotes;
            }
        }
        else if (char === "," && !inQuotes) {
            currentRow.push(currentCell);
            currentCell = "";
        }
        else if ((char === "\n" || (char === "\r" && nextChar === "\n")) && !inQuotes) {
            if (char === "\r")
                i++;
            currentRow.push(currentCell);
            currentCell = "";
            currentRow = currentRow.map((cell) => cell.trim());
            if (!headers) {
                headers = currentRow.map((h) => h.toLowerCase());
            }
            else {
                const rowObj = {};
                for (let j = 0; j < headers.length; j++) {
                    rowObj[headers[j]] = currentRow[j] || "";
                }
                rows.push(rowObj);
            }
            currentRow = [];
        }
        else {
            currentCell += char;
        }
    }
    if (currentCell || currentRow.length > 0) {
        currentRow.push(currentCell);
        currentRow = currentRow.map((cell) => cell.trim());
        if (headers && currentRow.length > 0) {
            const rowObj = {};
            for (let j = 0; j < headers.length; j++) {
                rowObj[headers[j]] = currentRow[j] || "";
            }
            rows.push(rowObj);
        }
    }
    return { rows, headers: headers || [] };
}
function detectColumnMapping(headers) {
    const columnPatterns = {
        profile_url: [
            "profile_url", "linkedin_url", "url", "linkedin", "profile link",
            "linkedin profile", "contact li profile url", "li profile url",
            "linkedin profile url", "contact linkedin profile url",
        ],
        name: ["name", "full_name", "fullname", "full name", "contact full name"],
        first_name: ["first_name", "firstname", "first name", "first"],
        last_name: ["last_name", "lastname", "last name", "last", "surname"],
        headline: ["headline", "title", "job_title", "job title", "position"],
        company: [
            "company", "current_company", "current company", "organization",
            "employer", "company name - cleaned",
        ],
        email: ["email", "email_address", "email address", "e-mail", "email 1"],
        location: ["location", "city", "region", "geography"],
    };
    const mapping = {};
    for (const [field, patterns] of Object.entries(columnPatterns)) {
        for (const header of headers) {
            const normalized = header.toLowerCase().trim();
            if (patterns.includes(normalized)) {
                mapping[field] = normalized;
                break;
            }
        }
    }
    return mapping;
}
async function downloadCsvFromStorage(csvUrl, log) {
    const client = new Client()
        .setEndpoint(process.env["APPWRITE_ENDPOINT"] || "https://cloud.appwrite.io/v1")
        .setProject(process.env["APPWRITE_PROJECT_ID"] || "")
        .setKey(process.env["APPWRITE_API_KEY"] || "");
    const storage = new Storage(client);
    const bucketId = process.env["VITE_APPWRITE_BUCKET_DATA_IMPORTS"] || "data-imports";
    const fileIdMatch = csvUrl.match(/files\/([^/]+)/);
    if (!fileIdMatch) {
        throw new Error("Invalid csv_url: could not extract file ID");
    }
    const fileId = fileIdMatch[1];
    log.info(`[IMPORT_CSV] Downloading file ${fileId} from bucket ${bucketId}`);
    const buffer = await storage.getFileDownload(bucketId, fileId);
    const bytes = new Uint8Array(buffer);
    return new TextDecoder("utf-8").decode(bytes);
}
async function queryExistingLeadsByProfileIds(_db, leadSheetId, profileIds) {
    const existingIds = new Set();
    if (!leadSheetId || !profileIds.length)
        return existingIds;
    const uniqueIds = [...new Set(profileIds)];
    for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
        const batch = uniqueIds.slice(i, i + BATCH_SIZE);
        const placeholders = batch.map(() => "?").join(",");
        const results = await query(`SELECT profile_id FROM leads WHERE lead_sheet_id = ? AND profile_id IN (${placeholders})`, [leadSheetId, ...batch]);
        for (const doc of results) {
            // raw rows come back snake_case: reading doc.profileId found nothing, so nothing was ever treated as a duplicate
            const pid = doc.profile_id ?? doc.profileId;
            if (pid)
                existingIds.add(String(pid).toLowerCase());
        }
    }
    return existingIds;
}
export async function importCsvLeads(_db, input, log) {
    const { lead_sheet_id, csv_url, rows: directRows } = input;
    if (!lead_sheet_id) {
        return { success: false, created_count: 0, skipped_count: 0, error: "Missing lead_sheet_id" };
    }
    const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ? LIMIT 1", [lead_sheet_id]);
    if (!leadSheet) {
        return { success: false, created_count: 0, skipped_count: 0, error: "Lead sheet not found" };
    }
    const workspaceId = leadSheet.workspace_id;
    let csvData = "";
    if (csv_url) {
        try {
            csvData = await downloadCsvFromStorage(csv_url, log);
        }
        catch (err) {
            return {
                success: false,
                created_count: 0,
                skipped_count: 0,
                error: `Failed to download CSV: ${err.message}`,
            };
        }
    }
    else if (directRows) {
        const headers = Object.keys(directRows[0] || {});
        const headerLine = headers.join(",");
        const dataLines = directRows.map((row) => headers.map((h) => `"${(row[h] || "").replace(/"/g, '""')}"`).join(","));
        csvData = headerLine + "\n" + dataLines.join("\n");
    }
    else {
        return { success: false, created_count: 0, skipped_count: 0, error: "Either csv_url or rows is required" };
    }
    const { rows: parsedRows, headers } = parseCsv(csvData);
    log.info(`[IMPORT_CSV] Parsed ${parsedRows.length} rows from CSV`);
    if (parsedRows.length === 0) {
        return { success: true, created_count: 0, skipped_count: 0 };
    }
    const mapping = detectColumnMapping(headers);
    log.info(`[IMPORT_CSV] Detected column mapping: ${JSON.stringify(mapping)}`);
    let importedCount = 0;
    let skippedCount = 0;
    let duplicateCount = 0;
    let invalidCount = 0;
    const errors = [];
    const appwriteLeads = [];
    for (let i = 0; i < parsedRows.length; i += BATCH_SIZE) {
        const batch = parsedRows.slice(i, i + BATCH_SIZE);
        const batchProfileIds = [];
        const batchMap = new Map();
        for (let j = 0; j < batch.length; j++) {
            const row = batch[j];
            const profileUrl = row[mapping.profile_url] || row["profile_url"] || row["linkedin_url"] || row["url"] || "";
            if (!profileUrl) {
                skippedCount++;
                invalidCount++;
                continue;
            }
            // store the URL we build from the id, never the raw cell: a raw value can be a javascript: link
            const normalized = normalizeLinkedInProfileUrl(profileUrl);
            if (!normalized) {
                skippedCount++;
                invalidCount++;
                if (errors.length < 5)
                    errors.push(`Row ${i + j}: Invalid LinkedIn URL`);
                continue;
            }
            const pid = normalized.profileId;
            const pidLower = pid.toLowerCase();
            batchProfileIds.push(pidLower);
            if (!batchMap.has(pidLower)) {
                batchMap.set(pidLower, { row, index: i + j, pid, profileUrl: normalized.profileUrl });
            }
        }
        if (batchProfileIds.length === 0)
            continue;
        const duplicates = new Set();
        try {
            const existing = await queryExistingLeadsByProfileIds(_db, lead_sheet_id, batchProfileIds);
            for (const profileId of existing) {
                duplicates.add(profileId.toLowerCase());
            }
        }
        catch (dbErr) {
            log.info(`[IMPORT_CSV] Duplicate check failed: ${dbErr.message}`);
        }
        for (const [pidLower, { row, index, pid, profileUrl }] of batchMap.entries()) {
            if (duplicates.has(pidLower)) {
                skippedCount++;
                duplicateCount++;
                continue;
            }
            try {
                let fullName = "";
                let firstName = "";
                let lastName = "";
                if (mapping.name) {
                    fullName = row[mapping.name] || "";
                    const parts = splitName(fullName);
                    firstName = parts.firstName;
                    lastName = parts.lastName;
                }
                else {
                    firstName = row[mapping.first_name] || "";
                    lastName = row[mapping.last_name] || "";
                    fullName = [firstName, lastName].filter(Boolean).join(" ");
                }
                // leads.name is NOT NULL: a row with no name was never importable (the insert failed and the row was not counted anywhere)
                if (!fullName) {
                    skippedCount++;
                    invalidCount++;
                    if (errors.length < 10)
                        errors.push(`Row ${index}: No name`);
                    continue;
                }
                const headline = mapping.headline ? row[mapping.headline] || null : null;
                const company = mapping.company ? row[mapping.company] || null : null;
                const email = mapping.email ? row[mapping.email] || null : null;
                const location = mapping.location ? row[mapping.location] || null : null;
                await execute(`INSERT INTO leads (id, campaign_id, lead_sheet_id, assigned_account_id, workspace_id, status,
           process_step, profile_url, profile_id, name, first_name, last_name, headline,
           current_company, location, email, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
                    randomUUID(),
                    leadSheet.campaign_id ?? null,
                    lead_sheet_id,
                    leadSheet.linkedin_account_id ?? null,
                    workspaceId,
                    "pending",
                    "profile_view",
                    profileUrl,
                    pid,
                    fullName || null,
                    firstName || null,
                    lastName || null,
                    headline,
                    company,
                    location,
                    email,
                ]);
                duplicates.add(pidLower);
                importedCount++;
                appwriteLeads.push({
                    profile_id: pid,
                    name: fullName || null,
                    first_name: firstName || null,
                    last_name: lastName || null,
                    profile_url: profileUrl,
                    headline,
                    current_company: company,
                    location,
                    email,
                    status: "pending",
                    process_step: "profile_view",
                    lead_sheet_id,
                    campaign_id: leadSheet.campaign_id ?? null,
                    workspace_id: workspaceId ?? "",
                    linkedin_account_id: leadSheet.linkedin_account_id ?? null,
                });
            }
            catch (rowErr) {
                if (rowErr.code === 409) {
                    skippedCount++;
                    duplicateCount++;
                }
                else if (errors.length < 10) {
                    errors.push(`Row ${index}: ${rowErr.message}`);
                }
            }
        }
    }
    const newTotalLeads = (leadSheet.lead_count ?? 0) + importedCount;
    await execute("UPDATE lead_sheets SET lead_count = ? WHERE id = ?", [newTotalLeads, lead_sheet_id]);
    // Sync leads and lead_sheet to Appwrite (dual-write)
    if (appwriteLeads.length > 0) {
        await syncLeadsToAppwrite(appwriteLeads, lead_sheet_id, log);
    }
    await syncLeadSheetToAppwrite({ lead_sheet_id, lead_count: newTotalLeads, import_last_error: undefined }, log);
    log.info(`[IMPORT_CSV] Completed: imported=${importedCount}, skipped=${skippedCount}, total=${newTotalLeads}`);
    // Surface real errors when nothing was imported — silent failures were the original bug.
    const allFailed = importedCount === 0 && (skippedCount > 0 || errors.length > 0);
    return {
        success: !allFailed,
        created_count: importedCount,
        skipped_count: skippedCount,
        duplicate_count: duplicateCount,
        invalid_count: invalidCount,
        lead_count: newTotalLeads,
        errors: errors.length > 0 ? errors : undefined,
        error: allFailed
            ? (errors[0] || "No leads imported — see errors for details")
            : undefined,
    };
}
