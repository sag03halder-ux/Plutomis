/**
 * import_runs (migration 58): one row per import into a list, who ran it and the counts, plus the dry run that comes before it.
 * Every query is scoped by workspace_id; a list id that is not in the workspace is treated as missing.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { classifyImportRows, importGate, MAX_REJECTED_RETURNED, rowName, type ClassifyResult, type FeedingCampaign, type PreviewRow } from "../lib/import-preview.js";
import { extractProfileIdFromUrl } from "./import-csv-leads.service.js";
import { withRealLeadCounts } from "./lead-sheet-counts.service.js";

export type ImportRunStatus = "started" | "completed" | "failed";

export interface RunCounts {
    rows_total?: number | null;
    created_count?: number | null;
    skipped_count?: number | null;
    duplicate_count?: number | null;
    invalid_count?: number | null;
}

const LOOKUP_CHUNK = 500;

export async function campaignsFeedingList(workspaceId: string, leadSheetId: string): Promise<FeedingCampaign[]> {
    const rows = await query<any>(
        `SELECT id, name, status FROM campaigns WHERE workspace_id = ? AND (lead_sheet_id = ? OR id = (SELECT campaign_id FROM lead_sheets WHERE id = ? AND workspace_id = ?))
         AND status IN ('active', 'paused') ORDER BY (status = 'active') DESC, name ASC LIMIT 20`,
        [workspaceId, leadSheetId, leadSheetId, workspaceId],
    );
    return (rows ?? []).map((r: any) => ({ id: r.id, name: r.name ?? "Untitled campaign", status: r.status }));
}

/** Lower-cased profile ids (of those asked about) that exist in the list, and in the workspace's other lists. */
async function existingProfiles(workspaceId: string, leadSheetId: string, ids: string[]) {
    const inList = new Set<string>();
    const inOtherLists = new Map<string, string[]>();
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
        const batch = ids.slice(i, i + LOOKUP_CHUNK);
        const rows = await query<any>(
            `SELECT lead_sheet_id, LOWER(profile_id) AS pid FROM leads WHERE workspace_id = ? AND profile_id IN (${batch.map(() => "?").join(",")})`,
            [workspaceId, ...batch],
        );
        for (const r of rows ?? []) {
            const pid = String(r.pid);
            if (r.lead_sheet_id === leadSheetId) inList.add(pid);
            else if (r.lead_sheet_id) inOtherLists.set(pid, [...(inOtherLists.get(pid) ?? []), String(r.lead_sheet_id)]);
        }
    }
    return { inList, inOtherLists };
}

export interface ImportPreview extends Omit<ClassifyResult, "new_rows" | "rejected"> {
    lead_sheet: { id: string; name: string; lead_count: number };
    rejected: ClassifyResult["rejected"];
    rejected_truncated: boolean;
    other_lists: { id: string; name: string; count: number }[];
    sample: { index: number; name: string; headline: string; company: string; profile_url: string }[];
    gate: { running: FeedingCampaign[]; paused: FeedingCampaign[]; requires_confirmation: boolean };
}

/** The dry run: validates and de-duplicates the rows against the list and the workspace. Writes nothing. Null when the list is not in the workspace. */
export async function previewCsvImport(workspaceId: string, leadSheetId: string, rows: PreviewRow[]): Promise<ImportPreview | null> {
    const sheet = await queryOne<any>("SELECT id, name, lead_count FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1", [leadSheetId, workspaceId]);
    if (!sheet) return null;
    const ids = [...new Set(rows.map((r) => extractProfileIdFromUrl(String(r.profile_url ?? ""))).filter((x): x is string => !!x).map((x) => x.toLowerCase()))];
    const { inList, inOtherLists } = await existingProfiles(workspaceId, leadSheetId, ids);
    const result = classifyImportRows({ rows, inList, inOtherLists });

    const otherIds = result.other_lists.map((l) => l.id);
    const names = new Map<string, string>();
    if (otherIds.length > 0) {
        const found = await query<any>(`SELECT id, name FROM lead_sheets WHERE workspace_id = ? AND id IN (${otherIds.map(() => "?").join(",")})`, [workspaceId, ...otherIds]);
        for (const r of found ?? []) names.set(r.id, r.name ?? "Untitled list");
    }
    const gate = importGate(await campaignsFeedingList(workspaceId, leadSheetId));
    const { new_rows, rejected, ...rest } = result;
    const hasNameColumn = rows.length > 0 && "name" in rows[0]!;
    return {
        ...rest,
        lead_sheet: { id: sheet.id, name: sheet.name ?? "Untitled list", lead_count: Number(sheet.lead_count ?? 0) },
        rejected: rejected.slice(0, MAX_REJECTED_RETURNED),
        rejected_truncated: rejected.length > MAX_REJECTED_RETURNED,
        other_lists: result.other_lists.slice(0, 5).map((l) => ({ id: l.id, name: names.get(l.id) ?? "Another list", count: l.count })),
        sample: new_rows.slice(0, 5).map((index) => {
            const r = rows[index]!;
            return { index, name: rowName(r, hasNameColumn), headline: String(r.headline ?? ""), company: String(r.company ?? ""), profile_url: String(r.profile_url ?? "") };
        }),
        gate: { running: gate.running, paused: gate.paused, requires_confirmation: gate.blocks_without_confirmation },
    };
}

export interface RecordRunInput {
    workspaceId: string;
    userId: string | null;
    leadSheetId: string | null;
    source: string;
    /** the id the caller chose for a multi-request import, so every chunk adds to the same run */
    runId?: string | null;
    fileName?: string | null;
    status?: ImportRunStatus;
    counts?: RunCounts;
    error?: string | null;
    feedsRunningCampaign?: boolean;
}

const n = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** Writes (or adds to) the run and returns its id. Never throws: recording a run must not fail an import that already happened. */
export async function recordImportRun(input: RecordRunInput, log?: { warn?: (...a: any[]) => void }): Promise<string | null> {
    try {
        const counts = input.counts ?? {};
        let id = input.runId && /^[0-9a-f-]{36}$/i.test(input.runId) ? input.runId : randomUUID();
        let existing = await queryOne<any>("SELECT * FROM import_runs WHERE id = ? LIMIT 1", [id]);
        // an id that belongs to another workspace is not ours to add to: start a fresh run instead of touching it
        if (existing && existing.workspace_id !== input.workspaceId) {
            id = randomUUID();
            existing = null;
        }
        const now = new Date();
        if (!existing) {
            await execute(
                `INSERT INTO import_runs (id, workspace_id, lead_sheet_id, source, file_name, status, rows_total, created_count, skipped_count, duplicate_count, invalid_count, feeds_running_campaign, error, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [id, input.workspaceId, input.leadSheetId, input.source.slice(0, 40), input.fileName?.slice(0, 255) ?? null, input.status ?? "completed", n(counts.rows_total), n(counts.created_count), n(counts.skipped_count), n(counts.duplicate_count), n(counts.invalid_count), input.feedsRunningCampaign ? 1 : 0, input.error?.slice(0, 1000) ?? null, input.userId, now, now],
            );
            return id;
        }
        // a later chunk of the same import: counts add up, a failed chunk makes the run failed, the first error is kept
        const failed = input.status === "failed" || existing.status === "failed";
        await execute(
            `UPDATE import_runs SET rows_total = ?, created_count = ?, skipped_count = ?, duplicate_count = ?, invalid_count = ?, status = ?, error = ?, updated_at = ?
             WHERE id = ? AND workspace_id = ?`,
            [
                add(n(existing.rows_total), n(counts.rows_total)), add(n(existing.created_count), n(counts.created_count)), add(n(existing.skipped_count), n(counts.skipped_count)),
                add(n(existing.duplicate_count), n(counts.duplicate_count)), add(n(existing.invalid_count), n(counts.invalid_count)),
                failed ? "failed" : (input.status ?? existing.status), existing.error ?? input.error?.slice(0, 1000) ?? null, now, id, input.workspaceId,
            ],
        );
        return id;
    } catch (err) {
        log?.warn?.({ err: (err as Error).message }, "[IMPORT_RUNS] could not record the run");
        return null;
    }
}

/** How a background import ended, as reported by the importer to its run. */
export interface ImportOutcome {
    status: "completed" | "failed";
    /** people added before it ended (also for a failed run: what got in before the error) */
    created_count?: number | null;
    error?: string | null;
}

/**
 * Closes a run that was opened as "started" by a background importer: the final status, the number of people added and the error.
 * Only a run that is still "started" is touched, so a run that already ended is never rewritten. Never throws.
 */
export async function finishImportRun(runId: string, workspaceId: string, outcome: ImportOutcome, log?: { warn?: (...a: any[]) => void }): Promise<void> {
    try {
        await execute(
            `UPDATE import_runs SET status = ?, created_count = COALESCE(?, created_count), error = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND status = 'started'`,
            [outcome.status, n(outcome.created_count), outcome.status === "failed" ? (outcome.error ?? "Import failed").slice(0, 1000) : null, new Date(), runId, workspaceId],
        );
    } catch (err) {
        log?.warn?.({ err: (err as Error).message }, "[IMPORT_RUNS] could not finish the run");
    }
}

/**
 * The link between a route and a background importer. The route hands `onSettled` to the importer, records the run, then calls
 * `bind(runId)`; whenever the importer ends (before or after the run exists) its outcome lands on that run. `onSettled` never
 * waits and never throws, so an importer can call it from any path.
 */
export function createRunSettler(workspaceId: string, log?: { warn?: (...a: any[]) => void }) {
    let resolveId: (id: string | null) => void = () => {};
    const idPromise = new Promise<string | null>((resolve) => { resolveId = resolve; });
    return {
        bind: (runId: string | null) => resolveId(runId),
        onSettled: (outcome: ImportOutcome): void => {
            void idPromise.then((id) => (id ? finishImportRun(id, workspaceId, outcome, log) : undefined)).catch(() => undefined);
        },
    };
}

export interface ImportRunRow {
    id: string;
    lead_sheet_id: string | null;
    lead_sheet_name: string | null;
    source: string;
    file_name: string | null;
    status: string;
    rows_total: number | null;
    created_count: number | null;
    skipped_count: number | null;
    duplicate_count: number | null;
    invalid_count: number | null;
    feeds_running_campaign: boolean;
    error: string | null;
    created_by: string | null;
    created_by_name: string | null;
    created_at: string;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : "");

export async function listImportRuns(workspaceId: string, opts: { leadSheetId?: string | null; limit?: number } = {}): Promise<ImportRunRow[]> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = await query<any>(
        `SELECT r.*, s.name AS lead_sheet_name, u.name AS created_by_name
         FROM import_runs r LEFT JOIN lead_sheets s ON s.id = r.lead_sheet_id AND s.workspace_id = r.workspace_id LEFT JOIN \`user\` u ON u.id = r.created_by
         WHERE r.workspace_id = ? ${opts.leadSheetId ? "AND r.lead_sheet_id = ?" : ""} ORDER BY r.created_at DESC LIMIT ?`,
        opts.leadSheetId ? [workspaceId, opts.leadSheetId, limit] : [workspaceId, limit],
    );
    return (rows ?? []).map((r: any) => ({
        id: r.id, lead_sheet_id: r.lead_sheet_id ?? null, lead_sheet_name: r.lead_sheet_name ?? null, source: r.source, file_name: r.file_name ?? null, status: r.status,
        rows_total: r.rows_total ?? null, created_count: r.created_count ?? null, skipped_count: r.skipped_count ?? null, duplicate_count: r.duplicate_count ?? null, invalid_count: r.invalid_count ?? null,
        feeds_running_campaign: Boolean(r.feeds_running_campaign), error: r.error ?? null, created_by: r.created_by ?? null, created_by_name: r.created_by_name ?? null, created_at: iso(r.created_at),
    }));
}

export interface ListSummary {
    id: string;
    used_by: FeedingCampaign[];
    grades: { elite: number; hot: number; warm: number; cold: number; unscored: number };
    last_import: { at: string; status: string; created_count: number | null; source: string } | null;
    health: string[];
    /** People in the list, counted from the leads table (the stored lead_count on the sheet can be stale). */
    lead_count: number;
}

/** What the Lists table adds to each sheet: the campaigns that use it, the quality mix, the last import and anything that needs a look. */
export async function summarizeLists(workspaceId: string): Promise<ListSummary[]> {
    const [sheetRows, campaigns, grades, runs] = await Promise.all([
        query<any>("SELECT id, lead_count, import_status, import_last_error, linkedin_account_id, source_type, type FROM lead_sheets WHERE workspace_id = ?", [workspaceId]),
        query<any>("SELECT id, name, status, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND lead_sheet_id IS NOT NULL AND status IN ('active', 'paused', 'draft', 'completed')", [workspaceId]),
        query<any>(
            `SELECT l.lead_sheet_id AS sheet_id, LOWER(COALESCE(ls.score_grade, '')) AS grade, COUNT(*) AS n
             FROM leads l LEFT JOIN lead_scores ls ON ls.lead_id = l.id WHERE l.workspace_id = ? GROUP BY l.lead_sheet_id, grade`,
            [workspaceId],
        ),
        query<any>(
            `SELECT r.lead_sheet_id, r.status, r.created_count, r.source, r.created_at FROM import_runs r
             WHERE r.workspace_id = ? AND r.id = (SELECT r2.id FROM import_runs r2 WHERE r2.workspace_id = r.workspace_id AND r2.lead_sheet_id = r.lead_sheet_id ORDER BY r2.created_at DESC LIMIT 1)`,
            [workspaceId],
        ),
    ]);
    // counts from the leads table; a drifted stored counter is corrected on the way
    const sheets = await withRealLeadCounts(workspaceId, sheetRows ?? []);
    const usedBy = new Map<string, FeedingCampaign[]>();
    for (const c of campaigns ?? []) usedBy.set(c.lead_sheet_id, [...(usedBy.get(c.lead_sheet_id) ?? []), { id: c.id, name: c.name ?? "Untitled campaign", status: c.status }]);
    const gradeMap = new Map<string, ListSummary["grades"]>();
    for (const g of grades ?? []) {
        const cur = gradeMap.get(g.sheet_id) ?? { elite: 0, hot: 0, warm: 0, cold: 0, unscored: 0 };
        const key = g.grade === "elite" || g.grade === "hot" || g.grade === "warm" || g.grade === "cold" ? g.grade : "unscored";
        cur[key as keyof typeof cur] += Number(g.n);
        gradeMap.set(g.sheet_id, cur);
    }
    const lastRun = new Map<string, any>();
    for (const r of runs ?? []) lastRun.set(r.lead_sheet_id, r);
    return (sheets ?? []).map((s: any) => {
        const health: string[] = [];
        if (s.import_status === "failed") health.push("Import failed");
        if (!s.linkedin_account_id && !["custom_list", "csv", "manual"].includes(String(s.source_type ?? s.type ?? ""))) health.push("No account linked");
        if (Number(s.lead_count ?? 0) === 0 && s.import_status !== "in_progress") health.push("Empty");
        const run = lastRun.get(s.id);
        return {
            id: s.id,
            used_by: usedBy.get(s.id) ?? [],
            grades: gradeMap.get(s.id) ?? { elite: 0, hot: 0, warm: 0, cold: 0, unscored: 0 },
            last_import: run ? { at: iso(run.created_at), status: run.status, created_count: run.created_count ?? null, source: run.source } : null,
            health,
            lead_count: Number(s.lead_count ?? 0),
        };
    });
}
