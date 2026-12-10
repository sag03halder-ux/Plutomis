/**
 * The dry run of a CSV import: which rows the real import would add and which it would skip or reject, worked out without writing
 * anything. Pure; the route fetches the profile ids that already exist and passes them in.
 *
 * The rules mirror services/import-csv-leads.service.ts:
 *  - a row with no profile URL, or a URL that is not a LinkedIn profile or Sales Navigator lead, is rejected;
 *  - a profile id (case-insensitive) that is already in the target list, or that appeared earlier in the same file, is skipped;
 *  - a row with no name is rejected too (leads.name is required, so the real import cannot store it);
 *  - a person who is already in ANOTHER list is added by the real import too (it only de-duplicates inside one list), so it is a
 *    warning with the row numbers: the wizard can leave those rows out before it sends anything.
 */
import { extractProfileIdFromUrl } from "../services/import-csv-leads.service.js";

export type PreviewRow = Record<string, string | undefined>;

export type RejectReason = "missing_url" | "not_linkedin_profile" | "missing_name" | "duplicate_in_file" | "duplicate_in_list";

export const REJECT_LABEL: Record<RejectReason, string> = {
    missing_url: "No profile URL",
    not_linkedin_profile: "Not a LinkedIn profile URL",
    missing_name: "No name",
    duplicate_in_file: "Appears earlier in this file",
    duplicate_in_list: "Already in this list",
};

export interface ClassifyInput {
    rows: PreviewRow[];
    /** lower-cased profile ids already in the target list */
    inList: Set<string>;
    /** lower-cased profile id -> ids of OTHER lists of the workspace that hold it */
    inOtherLists: Map<string, string[]>;
}

export interface ClassifyResult {
    total: number;
    /** rows the real import would add */
    new_count: number;
    duplicate_in_list: number;
    duplicate_in_file: number;
    /** missing or not a LinkedIn URL, or no name */
    invalid: number;
    /** of the invalid rows, those with a usable URL but no name */
    missing_name: number;
    /** new rows whose person is already in another list */
    in_other_lists: number;
    /** zero-based row numbers (data rows, header excluded) of the new rows that are in another list */
    other_list_rows: number[];
    /** other lists and how many of the new rows each holds */
    other_lists: { id: string; count: number }[];
    rejected: { index: number; reason: RejectReason }[];
    /** zero-based row numbers of the new rows, the first few of them for the sample */
    new_rows: number[];
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The name the real import would store. When the file has a full-name column that column is used and first and last name are not read. */
export function rowName(row: PreviewRow, hasNameColumn = true): string {
    if (hasNameColumn) return text(row.name);
    return [text(row.first_name), text(row.last_name)].filter(Boolean).join(" ");
}

export function classifyImportRows({ rows, inList, inOtherLists }: ClassifyInput): ClassifyResult {
    const seen = new Set<string>();
    const out: ClassifyResult = {
        total: rows.length, new_count: 0, duplicate_in_list: 0, duplicate_in_file: 0, invalid: 0, missing_name: 0, in_other_lists: 0,
        other_list_rows: [], other_lists: [], rejected: [], new_rows: [],
    };
    const perList = new Map<string, number>();
    // the real import reads the column names from the first row
    const hasNameColumn = rows.length > 0 && "name" in rows[0]!;
    rows.forEach((row, index) => {
        const url = text(row.profile_url);
        if (!url) {
            out.invalid++;
            out.rejected.push({ index, reason: "missing_url" });
            return;
        }
        const pid = extractProfileIdFromUrl(url);
        if (!pid) {
            out.invalid++;
            out.rejected.push({ index, reason: "not_linkedin_profile" });
            return;
        }
        const key = pid.toLowerCase();
        if (seen.has(key)) {
            out.duplicate_in_file++;
            out.rejected.push({ index, reason: "duplicate_in_file" });
            return;
        }
        // the real import checks the name after the duplicate checks, so a duplicate without a name is a duplicate
        seen.add(key);
        if (inList.has(key)) {
            out.duplicate_in_list++;
            out.rejected.push({ index, reason: "duplicate_in_list" });
            return;
        }
        if (!rowName(row, hasNameColumn)) {
            out.invalid++;
            out.missing_name++;
            out.rejected.push({ index, reason: "missing_name" });
            return;
        }
        out.new_count++;
        out.new_rows.push(index);
        const elsewhere = inOtherLists.get(key);
        if (elsewhere && elsewhere.length > 0) {
            out.in_other_lists++;
            out.other_list_rows.push(index);
            for (const id of new Set(elsewhere)) perList.set(id, (perList.get(id) ?? 0) + 1);
        }
    });
    out.other_lists = [...perList.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
    return out;
}

/** A campaign that reads leads from the list: an active one starts on new people within minutes (cron:initialize-leads). */
export interface FeedingCampaign {
    id: string;
    name: string;
    status: string;
}

export function importGate(campaigns: FeedingCampaign[]): { running: FeedingCampaign[]; paused: FeedingCampaign[]; blocks_without_confirmation: boolean } {
    const running = campaigns.filter((c) => c.status === "active");
    const paused = campaigns.filter((c) => c.status === "paused");
    return { running, paused, blocks_without_confirmation: running.length > 0 };
}

export const MAX_PREVIEW_ROWS = 50_000;
export const MAX_REJECTED_RETURNED = 5_000;
