/**
 * Learning settings and learning signals (migration 72).
 *
 *   scanSignals   collects drafts of signals from the app's own data (collectors.ts) and upserts them by fingerprint. The count is what the window shows now;
 *                 first and last seen widen, evidence refs are merged (25 at most), a dismissed signal stays dismissed and a used one stays used.
 *   list          the signals of a workspace with the threshold applied: `qualifies` says whether the count reached the workspace's minimum.
 * No model is called here. Only redacted text is ever stored; a last check refuses anything that still looks like an address, a link or a number.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import {
    LEARNING_DEFAULTS, LEARNING_RANGES, SIGNAL_KINDS, SIGNAL_LABEL, leaksPersonalData, signalQualifies, type SignalKind, type SignalStatus,
} from "../../lib/learning.js";
import { collectAll, type CollectOpts, type SignalDraft } from "./collectors.js";
import { conflict, dbTime, invalid, iso, notFound, parseJson, requireAdmin, requireMember, type LearningCtx } from "./common.js";

export type LearningSettings = { weekly_enabled: boolean; min_occurrences: number; experiment_min_sample: number; last_scan_at: string | null; last_weekly_at: string | null };

export async function getSettings(ws: string): Promise<LearningSettings> {
    const r = (await queryOne(`SELECT * FROM learning_settings WHERE workspace_id = ? LIMIT 1`, [ws])) as any;
    return {
        weekly_enabled: r ? Number(r.weekly_enabled) === 1 : true,
        min_occurrences: Number(r?.min_occurrences ?? LEARNING_DEFAULTS.min_occurrences),
        experiment_min_sample: Number(r?.experiment_min_sample ?? LEARNING_DEFAULTS.experiment_min_sample),
        last_scan_at: iso(r?.last_scan_at), last_weekly_at: iso(r?.last_weekly_at),
    };
}

export async function updateSettings(ctx: LearningCtx, body: Partial<Pick<LearningSettings, "weekly_enabled" | "min_occurrences" | "experiment_min_sample">>): Promise<LearningSettings> {
    requireAdmin(ctx, "change the learning settings");
    const violations: { field: string; message: string }[] = [];
    for (const k of ["min_occurrences", "experiment_min_sample"] as const) {
        const v = body[k];
        if (v === undefined) continue;
        const r = LEARNING_RANGES[k];
        if (!Number.isInteger(v) || v < r.min || v > r.max) violations.push({ field: k, message: `${k} must be a whole number from ${r.min} to ${r.max}` });
    }
    if (violations.length) throw invalid(violations[0]!.field, violations.map((v) => v.message).join("; "));
    const cur = await getSettings(ctx.workspaceId);
    await execute(
        `INSERT INTO learning_settings (workspace_id, weekly_enabled, min_occurrences, experiment_min_sample, updated_by) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE weekly_enabled = VALUES(weekly_enabled), min_occurrences = VALUES(min_occurrences), experiment_min_sample = VALUES(experiment_min_sample), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, (body.weekly_enabled ?? cur.weekly_enabled) ? 1 : 0, body.min_occurrences ?? cur.min_occurrences, body.experiment_min_sample ?? cur.experiment_min_sample, ctx.userId],
    );
    return getSettings(ctx.workspaceId);
}

export type SignalView = {
    id: string; kind: SignalKind; kind_label: string; summary: string; count: number; first_seen_at: string | null; last_seen_at: string | null; evidence_count: number;
    status: SignalStatus; qualifies: boolean; needs: number; meta: Record<string, unknown>;
};
const toView = (r: any, min: number): SignalView => {
    const evidence = parseJson<string[]>(r.evidence_json, []);
    const kind = r.kind as SignalKind;
    return {
        id: String(r.id), kind, kind_label: SIGNAL_LABEL[kind] ?? kind, summary: String(r.redacted_summary), count: Number(r.count), first_seen_at: iso(r.first_seen_at), last_seen_at: iso(r.last_seen_at),
        evidence_count: evidence.length, status: r.status, qualifies: signalQualifies({ kind, count: Number(r.count), status: r.status }, min), needs: Math.max(0, min - Number(r.count)), meta: parseJson(r.meta_json, {}),
    };
};

export async function listSignals(ctx: LearningCtx, f: { status?: string; kind?: string; limit?: number } = {}): Promise<SignalView[]> {
    const min = (await getSettings(ctx.workspaceId)).min_occurrences;
    const where = ["workspace_id = ?"];
    const params: any[] = [ctx.workspaceId];
    if (f.status && f.status !== "all") { where.push("status = ?"); params.push(f.status); }
    if (f.kind && (SIGNAL_KINDS as readonly string[]).includes(f.kind)) { where.push("kind = ?"); params.push(f.kind); }
    const rows = (await query(`SELECT * FROM learning_signals WHERE ${where.join(" AND ")} ORDER BY count DESC, last_seen_at DESC LIMIT ${Math.min(Math.max(f.limit ?? 200, 1), 500)}`, params)) as any[];
    return rows.map((r) => toView(r, min));
}

export async function signalCounts(ws: string, min: number): Promise<{ total: number; qualifying: number; by_kind: Record<string, number>; dismissed: number }> {
    const rows = (await query(`SELECT kind, status, count FROM learning_signals WHERE workspace_id = ?`, [ws])) as any[];
    const by: Record<string, number> = {};
    let qualifying = 0;
    let dismissed = 0;
    for (const r of rows) {
        if (r.status === "dismissed") { dismissed++; continue; }
        by[r.kind] = (by[r.kind] ?? 0) + 1;
        if (signalQualifies({ kind: r.kind, count: Number(r.count), status: r.status }, min)) qualifying++;
    }
    return { total: rows.length - dismissed, qualifying, by_kind: by, dismissed };
}

async function loadSignal(ws: string, id: string) {
    const r = (await queryOne(`SELECT * FROM learning_signals WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, String(id).slice(0, 64)])) as any;
    if (!r) throw notFound("Signal");
    return r;
}

export async function dismissSignal(ctx: LearningCtx, id: string): Promise<SignalView> {
    requireMember(ctx, "dismiss signals");
    const r = await loadSignal(ctx.workspaceId, id);
    await execute(`UPDATE learning_signals SET status = 'dismissed' WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, r.id]);
    return toView({ ...r, status: "dismissed" }, (await getSettings(ctx.workspaceId)).min_occurrences);
}
export async function reopenSignal(ctx: LearningCtx, id: string): Promise<SignalView> {
    requireMember(ctx, "reopen signals");
    const r = await loadSignal(ctx.workspaceId, id);
    if (r.status !== "dismissed") throw conflict("not_dismissed", "That signal is not dismissed");
    await execute(`UPDATE learning_signals SET status = 'new' WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, r.id]);
    return toView({ ...r, status: "new" }, (await getSettings(ctx.workspaceId)).min_occurrences);
}

export async function markSignalsUsed(ws: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await execute(`UPDATE learning_signals SET status = 'used' WHERE workspace_id = ? AND status = 'new' AND id IN (${ids.map(() => "?").join(",")})`, [ws, ...ids]);
}

export async function upsertSignal(ws: string, d: SignalDraft): Promise<"created" | "updated" | "skipped"> {
    if (leaksPersonalData(d.summary) || leaksPersonalData(JSON.stringify(d.meta ?? {}))) return "skipped";
    const existing = (await queryOne(`SELECT id, evidence_json, first_seen_at, last_seen_at, meta_json FROM learning_signals WHERE workspace_id = ? AND fingerprint = ? LIMIT 1`, [ws, d.fingerprint])) as any;
    if (!existing) {
        await execute(
            `INSERT INTO learning_signals (id, workspace_id, kind, fingerprint, count, first_seen_at, last_seen_at, redacted_summary, evidence_json, meta_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`,
            [randomUUID(), ws, d.kind, d.fingerprint, d.count, dbTime(Date.parse(d.first_seen_at)), dbTime(Date.parse(d.last_seen_at)), d.summary.slice(0, 400), JSON.stringify(d.evidence.slice(0, LEARNING_DEFAULTS.max_evidence_refs)), JSON.stringify(d.meta ?? {})],
        );
        return "created";
    }
    const evidence = [...new Set([...d.evidence, ...parseJson<string[]>(existing.evidence_json, [])])].slice(0, LEARNING_DEFAULTS.max_evidence_refs);
    const first = Math.min(Date.parse(d.first_seen_at), Date.parse(iso(existing.first_seen_at) ?? d.first_seen_at));
    const last = Math.max(Date.parse(d.last_seen_at), Date.parse(iso(existing.last_seen_at) ?? d.last_seen_at));
    await execute(
        `UPDATE learning_signals SET count = ?, first_seen_at = ?, last_seen_at = ?, redacted_summary = ?, evidence_json = ?, meta_json = ? WHERE workspace_id = ? AND id = ?`,
        [d.count, dbTime(first), dbTime(last), d.summary.slice(0, 400), JSON.stringify(evidence), JSON.stringify({ ...parseJson(existing.meta_json, {}), ...(d.meta ?? {}) }), ws, existing.id],
    );
    return "updated";
}

export type ScanResult = { created: number; updated: number; skipped: number; failed_sources: string[]; total_seen: number };

/** Collects and stores signals. Safe to run any time: the counts are what the window shows now, so running it twice changes nothing. */
export async function scanSignals(ctx: Pick<LearningCtx, "workspaceId">, opts: CollectOpts = {}): Promise<ScanResult> {
    const { drafts, failed } = await collectAll(ctx.workspaceId, opts);
    const out: ScanResult = { created: 0, updated: 0, skipped: 0, failed_sources: failed, total_seen: drafts.length };
    for (const d of drafts) out[await upsertSignal(ctx.workspaceId, d)]++;
    await execute(
        `INSERT INTO learning_settings (workspace_id, last_scan_at) VALUES (?, NOW(3)) ON DUPLICATE KEY UPDATE last_scan_at = NOW(3)`,
        [ctx.workspaceId],
    );
    return out;
}
