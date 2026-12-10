/**
 * SQL for acting on many leads of one lead sheet at once: delete, ignore, stop ignoring.
 *
 * The leads are chosen either by id (the ones the user ticked) or by filter (everything the current status filter and
 * search match: "select all 217"). Pure and tested; every request value goes through a placeholder.
 */
import { buildLeadFilters } from "./lead-list-query.js";
import { LEAD_IGNORED } from "./lead-ignore.js";

export type BulkAction = "delete" | "ignore" | "unignore";

export interface BulkTarget {
    leadSheetId: string;
    /** The ticked leads. */
    leadIds?: string[];
    /** Or: every lead of the sheet matching this status filter / search (both optional). */
    allMatching?: { status?: string; q?: string };
}

export interface BulkStatement {
    sql: string;
    params: unknown[];
}

/** One statement can carry this many ids: keeps the statement small and the lock short. */
export const BULK_ID_CHUNK = 500;

/** "l.name" -> "name": UPDATE / DELETE on a single table do not need the alias the list query uses. */
const unalias = (sql: string) => sql.replace(/\bl\./g, "");

function targetClauses(target: BulkTarget): Array<{ where: string; params: unknown[] }> {
    if (target.leadIds) {
        const chunks: Array<{ where: string; params: unknown[] }> = [];
        for (let i = 0; i < target.leadIds.length; i += BULK_ID_CHUNK) {
            const ids = target.leadIds.slice(i, i + BULK_ID_CHUNK);
            chunks.push({ where: `lead_sheet_id = ? AND id IN (${ids.map(() => "?").join(", ")})`, params: [target.leadSheetId, ...ids] });
        }
        return chunks;
    }
    const { filters, filterParams } = buildLeadFilters(target.allMatching ?? {});
    return [{ where: ["lead_sheet_id = ?", ...filters.map(unalias)].join(" AND "), params: [target.leadSheetId, ...filterParams] }];
}

export function buildBulkStatements(action: BulkAction, target: BulkTarget, now: Date = new Date()): BulkStatement[] {
    return targetClauses(target).map(({ where, params }) => {
        switch (action) {
            case "delete":
                return { sql: `DELETE FROM leads WHERE ${where}`, params };
            case "ignore":
                // Assignments run left to right: the previous status/step are copied before they are overwritten.
                return {
                    sql: `UPDATE leads SET ignored_previous_status = status, ignored_previous_step = process_step,
                            status = '${LEAD_IGNORED}', process_step = '${LEAD_IGNORED}', updated_at = ?
                          WHERE (status IS NULL OR status <> '${LEAD_IGNORED}') AND ${where}`,
                    params: [now, ...params],
                };
            case "unignore":
                // Back to where each lead was; a lead with no remembered state restarts as pending.
                return {
                    sql: `UPDATE leads SET status = COALESCE(ignored_previous_status, 'pending'), process_step = ignored_previous_step,
                            ignored_previous_status = NULL, ignored_previous_step = NULL, updated_at = ?
                          WHERE status = '${LEAD_IGNORED}' AND ${where}`,
                    params: [now, ...params],
                };
        }
    });
}

/** Every bulk action changes leads, so a workspace viewer (read-only role) may not run any of them. */
export function bulkActionBlockedForRole(role: string | null | undefined): boolean {
    return role === "viewer";
}
