/**
 * The number of people in a list, from the leads table.
 *
 * `lead_sheets.lead_count` is a counter that importers, deletes and moves update by hand, and it drifts (an import that stopped
 * halfway, seeded data, a delete that did not decrement). A list showed 0 people while its page showed 1, and the Lists total
 * differed from the People total. The leads table is the truth, so every read that shows a count computes it from there:
 * one grouped COUNT over `leads_workspace_id_idx` / `leads_lead_sheet_id_idx`, workspace scoped (12,000 leads: a few ms).
 * When the stored counter disagrees, the row is corrected in the same call (a cheap reconciliation, only the rows that differ),
 * so the other readers of `lead_count` (campaign pickers, headers) heal too. A list that is still importing is left alone: the
 * importer owns its counter until it finishes.
 */
import { execute, query } from "@plutomis/db";

export async function leadCountsBySheet(workspaceId: string): Promise<Map<string, number>> {
    const rows = await query<any>("SELECT lead_sheet_id, COUNT(*) AS n FROM leads WHERE workspace_id = ? AND lead_sheet_id IS NOT NULL GROUP BY lead_sheet_id", [workspaceId]);
    return new Map((rows ?? []).map((r: any) => [String(r.lead_sheet_id), Number(r.n)]));
}

interface SheetLike {
    id: string;
    lead_count?: number | string | null;
    import_status?: string | null;
}

/**
 * Returns the sheets with `lead_count` set from the leads table, and writes the corrected counter back for the rows that drifted.
 * The write is best effort: a failure never fails the read.
 */
export async function withRealLeadCounts<T extends SheetLike>(workspaceId: string, sheets: T[], log?: { warn?: (...a: any[]) => void }): Promise<T[]> {
    if (sheets.length === 0) return sheets;
    const counts = await leadCountsBySheet(workspaceId);
    const drifted: { id: string; n: number }[] = [];
    const out = sheets.map((s) => {
        const real = counts.get(String(s.id)) ?? 0;
        if (Number(s.lead_count ?? 0) !== real && s.import_status !== "in_progress") drifted.push({ id: String(s.id), n: real });
        return s.import_status === "in_progress" ? s : { ...s, lead_count: real };
    });
    for (const d of drifted) {
        try {
            await execute("UPDATE lead_sheets SET lead_count = ? WHERE id = ? AND workspace_id = ? AND lead_count <> ?", [d.n, d.id, workspaceId, d.n]);
        } catch (err) {
            log?.warn?.({ err, lead_sheet_id: d.id }, "[lead-sheet-counts] could not reconcile lead_count");
        }
    }
    return out;
}
