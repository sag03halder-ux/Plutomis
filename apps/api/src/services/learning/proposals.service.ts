/**
 * Improvement proposals (migration 72): generate, list, accept, dismiss, keep honest.
 *
 *   generate   reads the qualifying signals, offers the model the SOPs, rules and templates by handle, makes ONE model call through the Brain's meter (a run
 *              may make at most 3, the workspace has a daily budget), validates the reply (lib/learning.ts), looks every handle up in the workspace, builds
 *              the diff, drops what a person dismissed in the last 30 days, and stores the rest as `proposed`. For an SOP edit it also creates the Docs suggestion,
 *              so the document is not edited until a person accepts.
 *   accept     admins and owners. Runs the change through the existing service (appliers.ts), writes a ledger row with Undo, marks the proposal accepted.
 *              A target that changed since the proposal was made makes it `stale` (409) instead of overwriting someone's work.
 *   dismiss    members and up. Remembered by fingerprint: the same idea does not come back for 30 days.
 *   sync       keeps the proposal and its Docs suggestion in step when a person decides in the Docs panel instead.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { LlmFn } from "../bot/llm.js";
import { jsonObject, askJson, ModelUnavailable } from "../brain-check/model.js";
import { BudgetError, createMeter, getSettings as getBrainSettings } from "../brain-check/settings.service.js";
import { insertAction } from "../agent/suite/actions.service.js";
import {
    LEARNING_DEFAULTS, PROPOSAL_KINDS, PROPOSAL_LABEL, PROPOSAL_STATUSES, lineDiff, parseProposalReply, proposalFingerprint, signalQualifies, type ProposalKind, type ProposalSource, type ProposalStatus,
} from "../../lib/learning.js";
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { applyProposal, createDocSuggestion, releaseTarget, suggestionState } from "./appliers.js";
import { conflict, invalid, iso, notFound, parseJson, permissionsOf, requireAdmin, requireMember, LearningError, type LearningCtx } from "./common.js";
import { proposalMessages, PROMPT_VERSION } from "./prompts.js";
import { getSettings, listSignals, markSignalsUsed, type SignalView } from "./signals.service.js";
import { Drop, buildProposal, currentBase, loadTargets } from "./targets.js";

export type ProposalView = {
    id: string; kind: ProposalKind; kind_label: string; title: string; rationale: string | null; status: ProposalStatus; source: ProposalSource;
    target: { type: string | null; id: string | null; label: string | null }; diff: Record<string, any>; lines: { op: "same" | "add" | "del"; text: string }[];
    signals: { id: string; kind: string; summary: string; count: number }[]; evidence_total: number;
    decided_by: string | null; decided_at: string | null; applied_ref: { type: string | null; id: string | null }; ledger_action_id: string | null; undoable: boolean;
    experiment_id: string | null; note: string | null; created_at: string | null; open_url: string | null;
};

const OPEN_URL: Record<ProposalKind, (d: any) => string> = {
    sop_edit: (d) => `/docs/${d.doc_id}`, new_objection_answer: () => "/bot", new_faq: () => "/bot", playbook_rule_tweak: () => "/settings?tab=playbooks", template_edit: () => "/templates", profile_red_line: () => "/settings?tab=business-profile",
};

/** Text that is only added: every line is an addition (a diff against nothing). */
const added = (text: string) => String(text).split(/\r?\n/).map((t) => ({ op: "add" as const, text: t }));

function linesOf(kind: ProposalKind, d: any) {
    switch (kind) {
        case "sop_edit": return added(String(d.add_markdown ?? ""));
        case "new_objection_answer": return added(`Objection: ${d.title}\nAnswer: ${d.body}`);
        case "new_faq": return added(`Question: ${d.title}\nAnswer: ${d.body}`);
        case "playbook_rule_tweak": return lineDiff(String(d.before ?? ""), String(d.after ?? ""));
        case "template_edit": return lineDiff(String(d.before ?? ""), String(d.after ?? ""));
        case "profile_red_line": return added(String(d.phrase ?? ""));
    }
}

async function viewOf(ws: string, r: any, sigCache?: Map<string, any>): Promise<ProposalView> {
    const diff = parseJson<Record<string, any>>(r.diff_json, {});
    const ids = parseJson<string[]>(r.signal_ids_json, []);
    const sigs: ProposalView["signals"] = [];
    let evidence = 0;
    for (const id of ids.slice(0, 10)) {
        let s = sigCache?.get(id);
        if (!s) {
            s = (await queryOne(`SELECT id, kind, redacted_summary, count, evidence_json FROM learning_signals WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, id])) as any;
            if (s) sigCache?.set(id, s);
        }
        if (s) { sigs.push({ id: String(s.id), kind: String(s.kind), summary: String(s.redacted_summary), count: Number(s.count) }); evidence += parseJson<string[]>(s.evidence_json, []).length; }
    }
    const kind = r.kind as ProposalKind;
    return {
        id: String(r.id), kind, kind_label: PROPOSAL_LABEL[kind], title: String(r.title), rationale: r.rationale ?? null, status: r.status, source: r.source,
        target: { type: r.target_type ?? null, id: r.target_id ?? null, label: r.target_label ?? null }, diff, lines: linesOf(kind, diff), signals: sigs, evidence_total: evidence,
        decided_by: r.decided_by ?? null, decided_at: iso(r.decided_at), applied_ref: { type: r.applied_ref_type ?? null, id: r.applied_ref_id ?? null }, ledger_action_id: r.ledger_action_id ?? null,
        undoable: Boolean(r.ledger_action_id) && r.status === "accepted", experiment_id: r.experiment_id ?? null, note: r.note ?? null, created_at: iso(r.created_at), open_url: OPEN_URL[kind](diff),
    };
}

async function loadRow(ws: string, id: string) {
    const r = (await queryOne(`SELECT * FROM improvement_proposals WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, String(id).slice(0, 64)])) as any;
    if (!r) throw notFound("Proposal");
    return r;
}

/** Marks stale what changed under a proposal, and brings proposals in step with decisions made in the Docs panel. Cheap: at most 100 open proposals. */
export async function syncProposals(ws: string): Promise<void> {
    const open = (await query(`SELECT * FROM improvement_proposals WHERE workspace_id = ? AND status = 'proposed' ORDER BY created_at DESC LIMIT 100`, [ws])) as any[];
    for (const r of open) {
        const kind = r.kind as ProposalKind;
        const diff = parseJson<Record<string, any>>(r.diff_json, {});
        if (kind === "sop_edit" && diff.suggestion_id) {
            const s = await suggestionState(ws, String(diff.doc_id), String(diff.suggestion_id));
            if (s?.status === "accepted") {
                await execute(`UPDATE improvement_proposals SET status = 'accepted', decided_by = ?, decided_at = NOW(3), applied_ref_type = 'doc_suggestion', applied_ref_id = ?, note = 'Accepted in the document' WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [s.resolved_by, diff.suggestion_id, ws, r.id]);
                continue;
            }
            if (s?.status === "rejected") {
                await execute(`UPDATE improvement_proposals SET status = 'dismissed', decided_by = ?, decided_at = NOW(3), note = 'Dismissed in the document' WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [s.resolved_by, ws, r.id]);
                continue;
            }
            if (!s || s.status === "stale") {
                await execute(`UPDATE improvement_proposals SET status = 'stale', note = 'The document changed after this was proposed' WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [ws, r.id]);
                continue;
            }
        }
        if (kind !== "new_faq" && kind !== "new_objection_answer" && r.base_hash) {
            const now = await currentBase(ws, kind, r.target_id ?? null);
            if (now === "gone" || (now !== null && now !== r.base_hash)) {
                await execute(`UPDATE improvement_proposals SET status = 'stale', note = ? WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [now === "gone" ? "The target was removed" : "The target changed after this was proposed", ws, r.id]);
            }
        }
    }
}

export async function listProposals(ctx: LearningCtx, f: { status?: string; kind?: string; limit?: number } = {}): Promise<ProposalView[]> {
    await syncProposals(ctx.workspaceId).catch((err) => ctx.log?.warn?.({ err: String(err?.message ?? err) }, "[LEARNING] sync failed"));
    const where = ["workspace_id = ?"];
    const params: any[] = [ctx.workspaceId];
    if (f.status && f.status !== "all") { where.push("status = ?"); params.push(f.status); }
    if (f.kind && (PROPOSAL_KINDS as readonly string[]).includes(f.kind)) { where.push("kind = ?"); params.push(f.kind); }
    const rows = (await query(`SELECT * FROM improvement_proposals WHERE ${where.join(" AND ")} ORDER BY FIELD(status, 'proposed', 'stale', 'accepted', 'dismissed'), created_at DESC LIMIT ${Math.min(Math.max(f.limit ?? 100, 1), 200)}`, params)) as any[];
    const cache = new Map<string, any>();
    return Promise.all(rows.map((r) => viewOf(ctx.workspaceId, r, cache)));
}

export async function getProposal(ctx: LearningCtx, id: string): Promise<ProposalView> {
    await syncProposals(ctx.workspaceId).catch(() => {});
    return viewOf(ctx.workspaceId, await loadRow(ctx.workspaceId, id));
}

export async function proposalCounts(ws: string): Promise<{ proposed: number; accepted: number; dismissed: number; stale: number }> {
    const rows = (await query(`SELECT status, COUNT(*) AS n FROM improvement_proposals WHERE workspace_id = ? GROUP BY status`, [ws])) as any[];
    const out = { proposed: 0, accepted: 0, dismissed: 0, stale: 0 };
    for (const r of rows) if ((PROPOSAL_STATUSES as readonly string[]).includes(r.status)) (out as any)[r.status] = Number(r.n);
    return out;
}

/** The count behind the Docs header strip and the Today row: open proposals. */
export async function openProposalCount(ws: string): Promise<{ n: number; oldest: string | null }> {
    await syncProposals(ws).catch(() => {});
    const r = (await queryOne(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM improvement_proposals WHERE workspace_id = ? AND status = 'proposed'`, [ws])) as any;
    return { n: Number(r?.n ?? 0), oldest: iso(r?.oldest) };
}

/** Was this idea dismissed in the last 30 days? */
export async function recentlyDismissed(ws: string, fingerprint: string): Promise<boolean> {
    const r = (await queryOne(
        `SELECT 1 AS x FROM improvement_proposals WHERE workspace_id = ? AND fingerprint = ? AND status = 'dismissed' AND decided_at >= (NOW(3) - INTERVAL ${LEARNING_DEFAULTS.suppress_days} DAY) LIMIT 1`,
        [ws, fingerprint],
    )) as any;
    return !!r;
}

export type GenerateState = "ok" | "no_signals" | "budget" | "unavailable" | "no_targets";
export type GenerateResult = { state: GenerateState; created: ProposalView[]; suppressed: number; dropped: { reason: string }[]; calls: number; message: string | null };

/** Inserts one proposal row (already validated and built). */
async function insertProposal(ws: string, a: {
    kind: ProposalKind; fingerprint: string; title: string; rationale: string | null; built: { target_type: string; target_id: string | null; target_label: string | null; diff: Record<string, any>; base_hash: string | null };
    signalIds: string[]; source: ProposalSource; model: string | null; createdBy: string | null; experimentId?: string | null;
}): Promise<string> {
    const id = randomUUID();
    await execute(
        `INSERT INTO improvement_proposals (id, workspace_id, kind, fingerprint, title, rationale, target_type, target_id, target_label, diff_json, signal_ids_json, base_hash, status, source, experiment_id, model, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)`,
        [id, ws, a.kind, a.fingerprint, a.title.slice(0, 200), a.rationale ? a.rationale.slice(0, 600) : null, a.built.target_type, a.built.target_id, a.built.target_label, JSON.stringify(a.built.diff), JSON.stringify(a.signalIds), a.built.base_hash, a.source, a.experimentId ?? null, a.model, a.createdBy],
    );
    return id;
}

export type GenerateDeps = { llm: LlmFn };

/**
 * One scan for proposals. `manual` and `agent` runs need a member; the weekly sweep runs as the system. No qualifying signal means no model call.
 */
export async function generateProposals(ctx: LearningCtx, deps: GenerateDeps, opts: { source?: ProposalSource } = {}): Promise<GenerateResult> {
    const source = opts.source ?? "manual";
    if (source !== "weekly") requireMember(ctx, "look for improvements");
    const ws = ctx.workspaceId;
    const settings = await getSettings(ws);
    const all = await listSignals(ctx, { limit: 300 });
    const live = all.filter((s) => s.status !== "dismissed");
    const qualifying = live.filter((s) => signalQualifies(s, settings.min_occurrences));
    const empty = (state: GenerateState, message: string | null, extra: Partial<GenerateResult> = {}): GenerateResult => ({ state, created: [], suppressed: 0, dropped: [], calls: 0, message, ...extra });
    if (qualifying.length === 0) return empty("no_signals", `Nothing has come up ${settings.min_occurrences} times yet, so there is nothing to propose.`);

    const targets = await loadTargets(ws);
    const prof = await loadProfile(realDb, ws);
    // the model reads the strongest qualifying signals, plus a few below the minimum and the outcome statistics, marked as context only, so it can weigh them
    const context = live.filter((s) => !qualifying.includes(s)).sort((a, b) => b.count - a.count).slice(0, 8);
    const ordered = [...qualifying.sort((a, b) => b.count - a.count).slice(0, LEARNING_DEFAULTS.max_signals_for_model), ...context];
    const handles = new Map<string, SignalView>(ordered.map((s, i) => [`S${i + 1}`, s]));
    const msgs = proposalMessages(ordered, targets, { forbidden_words: prof.profile.red_lines.forbidden_words, forbidden_claims: prof.profile.red_lines.forbidden_claims, forbidden_topics: prof.profile.red_lines.forbidden_topics }, settings.min_occurrences);

    const brain = await getBrainSettings(ws);
    const meter = await createMeter(ws, Math.min(LEARNING_DEFAULTS.max_calls_per_scan, brain.budget.run_max_calls));
    let parsed: { proposals: ReturnType<typeof parseProposalReply> extends infer R ? (R extends { proposals: infer P } ? P : never) : never; dropped: { index: number; reason: string }[] };
    let model = "";
    try {
        const out = await askJson(deps.llm, meter, { system: msgs.system, user: msgs.user, maxTokens: 2500, userId: ctx.userId.startsWith("system") ? null : ctx.userId, parse: (reply) => { const j = jsonObject(reply); return j ? (parseProposalReply(j) as any) : null; } });
        parsed = out.value as any;
        model = out.model;
    } catch (err: any) {
        if (err instanceof BudgetError) return empty("budget", err.message, { calls: meter.calls });
        if (err instanceof ModelUnavailable) return empty("unavailable", "The model could not be reached. Try again later.", { calls: meter.calls });
        throw err;
    }

    const created: ProposalView[] = [];
    const dropped: { reason: string }[] = parsed.dropped.map((d) => ({ reason: d.reason }));
    let suppressed = 0;
    const usedSignals = new Set<string>();
    for (const p of parsed.proposals) {
        if (created.length >= LEARNING_DEFAULTS.max_proposals_per_scan) break;
        const cited = p.signals.map((h) => handles.get(h));
        if (cited.some((s) => !s)) { dropped.push({ reason: "cites a signal that was not offered" }); continue; }
        const supports = (cited as SignalView[]).filter((s) => signalQualifies(s, settings.min_occurrences));
        if (supports.length === 0) { dropped.push({ reason: "no cited signal reached the minimum count" }); continue; }
        let built;
        try { built = await buildProposal(ws, p, targets); } catch (err: any) {
            if (err instanceof Drop) { dropped.push({ reason: err.message }); continue; }
            throw err;
        }
        const fp = proposalFingerprint(p.kind, built.target_key, p.change);
        if (await recentlyDismissed(ws, fp)) { suppressed++; continue; }
        if ((await queryOne(`SELECT 1 AS x FROM improvement_proposals WHERE workspace_id = ? AND fingerprint = ? AND status = 'proposed' LIMIT 1`, [ws, fp])) as any) { dropped.push({ reason: "already proposed" }); continue; }
        if (p.kind === "sop_edit") {
            try { built.diff.suggestion_id = await createDocSuggestion(ctx, built.diff, p.rationale); } catch (err: any) {
                dropped.push({ reason: err instanceof LearningError ? err.message : "the document could not take a suggestion" });
                continue;
            }
        }
        const id = await insertProposal(ws, { kind: p.kind, fingerprint: fp, title: p.title, rationale: p.rationale, built, signalIds: (cited as SignalView[]).map((s) => s.id), source, model: model ? `${model} (${PROMPT_VERSION})` : null, createdBy: ctx.userId.startsWith("system") ? null : ctx.userId });
        for (const s of cited as SignalView[]) usedSignals.add(s.id);
        created.push(await viewOf(ws, await loadRow(ws, id)));
    }
    await markSignalsUsed(ws, [...usedSignals]);
    return { state: "ok", created, suppressed, dropped, calls: meter.calls, message: created.length === 0 ? "The model found nothing well enough supported to propose." : null };
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

export type AcceptResult = { proposal: ProposalView; summary: string; action_id: string; undoable: boolean; open_url: string; notes: string[] };

export async function acceptProposal(ctx: LearningCtx, id: string, input: { edits?: { title?: string; body?: string } } = {}): Promise<AcceptResult> {
    requireAdmin(ctx, "accept a proposal");
    const ws = ctx.workspaceId;
    await syncProposals(ws).catch(() => {});
    const row = await loadRow(ws, id);
    if (row.status === "stale") throw conflict("stale", row.note ? `This is out of date: ${String(row.note).toLowerCase()}. Run a new scan.` : "This is out of date. Run a new scan.");
    if (row.status !== "proposed") throw conflict("already_decided", `This proposal was already ${row.status}`);
    const kind = row.kind as ProposalKind;
    const diff = parseJson<Record<string, any>>(row.diff_json, {});
    const edits = input.edits ?? {};
    if ((edits.title !== undefined || edits.body !== undefined) && kind !== "new_faq" && kind !== "new_objection_answer") throw invalid("edits", "Only the title and the answer of a new FAQ or objection can be edited before accepting");
    if (kind !== "new_faq" && kind !== "new_objection_answer" && row.base_hash) {
        const now = await currentBase(ws, kind, row.target_id ?? null);
        if (now === "gone" || (now !== null && now !== row.base_hash)) {
            await execute(`UPDATE improvement_proposals SET status = 'stale', note = 'The target changed after this was proposed' WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [ws, row.id]);
            throw conflict("stale", "That changed after this was proposed, so nothing was applied. Run a new scan.");
        }
    }
    // claim first, so two people pressing Accept cannot both apply it
    const claim: any = await execute(`UPDATE improvement_proposals SET status = 'accepted', decided_by = ?, decided_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [ctx.userId, ws, row.id]);
    if (Number(claim?.affectedRows ?? 0) === 0) throw conflict("already_decided", "This proposal was already decided");
    let applied;
    try {
        applied = await applyProposal(ctx, { kind, rationale: row.rationale }, diff, edits);
    } catch (err: any) {
        await execute(`UPDATE improvement_proposals SET status = ?, decided_by = NULL, decided_at = NULL, note = ? WHERE workspace_id = ? AND id = ? AND status = 'accepted'`, [err?.code === "stale" ? "stale" : "proposed", err?.code === "stale" ? "The target changed after this was proposed" : null, ws, row.id]);
        throw err;
    }
    const action = await insertAction({ workspaceId: ws, userId: ctx.userId, role: ctx.role, log: ctx.log }, {
        tool: `learning.${kind}`, kind: "write", status: "done", tier: "T1", summary: applied.summary, entity: null, openUrl: applied.open_url,
        result: { details: applied.details, proposal_id: row.id, signals: parseJson<string[]>(row.signal_ids_json, []).length }, undo: applied.undo,
    });
    await execute(`UPDATE improvement_proposals SET applied_ref_type = ?, applied_ref_id = ?, ledger_action_id = ? WHERE workspace_id = ? AND id = ?`, [applied.applied_ref.type, applied.applied_ref.id, action, ws, row.id]);
    return { proposal: await viewOf(ws, await loadRow(ws, row.id)), summary: applied.summary, action_id: action, undoable: !!applied.undo, open_url: applied.open_url, notes: applied.notes };
}

export async function dismissProposal(ctx: LearningCtx, id: string, input: { note?: string | null } = {}): Promise<ProposalView> {
    requireMember(ctx, "dismiss a proposal");
    const ws = ctx.workspaceId;
    const row = await loadRow(ws, id);
    if (row.status !== "proposed" && row.status !== "stale") throw conflict("already_decided", `This proposal was already ${row.status}`);
    const claim: any = await execute(
        `UPDATE improvement_proposals SET status = 'dismissed', decided_by = ?, decided_at = NOW(3), note = ? WHERE workspace_id = ? AND id = ? AND status IN ('proposed','stale')`,
        [ctx.userId, input.note ? String(input.note).slice(0, 300) : null, ws, row.id],
    );
    if (Number(claim?.affectedRows ?? 0) === 0) throw conflict("already_decided", "This proposal was already decided");
    await releaseTarget(ctx, row.kind, parseJson(row.diff_json, {}));
    return viewOf(ws, await loadRow(ws, row.id));
}

export async function dismissMany(ctx: LearningCtx, ids: string[]): Promise<{ dismissed: number; skipped: number }> {
    requireMember(ctx, "dismiss proposals");
    let dismissed = 0;
    let skipped = 0;
    for (const id of [...new Set(ids)].slice(0, 100)) {
        try { await dismissProposal(ctx, id); dismissed++; } catch (err: any) {
            if (err instanceof LearningError && (err.status === 404 || err.status === 409)) skipped++; else throw err;
        }
    }
    return { dismissed, skipped };
}

/** For the experiment tracker: stores a template edit that adopts the winner of an experiment. Only a person's accept applies it. */
export async function createExperimentProposal(ctx: LearningCtx, a: { experimentId: string; title: string; rationale: string; templateId: string; before: string; after: string }): Promise<ProposalView> {
    const ws = ctx.workspaceId;
    const tpl = (await queryOne(`SELECT id, name, type, message, current_version FROM message_templates WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, a.templateId])) as any;
    if (!tpl) throw notFound("Template");
    const { templateHash } = await import("./targets.js");
    const fp = proposalFingerprint("template_edit", `experiment:${a.experimentId}`, { message: a.after });
    const existing = (await queryOne(`SELECT id FROM improvement_proposals WHERE workspace_id = ? AND fingerprint = ? AND status = 'proposed' LIMIT 1`, [ws, fp])) as any;
    if (existing) return viewOf(ws, await loadRow(ws, existing.id));
    const id = await insertProposal(ws, {
        kind: "template_edit", fingerprint: fp, title: a.title, rationale: a.rationale, signalIds: [], source: "experiment", model: null, createdBy: ctx.userId.startsWith("system") ? null : ctx.userId, experimentId: a.experimentId,
        built: { target_type: "template", target_id: String(tpl.id), target_label: String(tpl.name).slice(0, 160), base_hash: templateHash(tpl), diff: { template_id: String(tpl.id), template_name: String(tpl.name), template_type: String(tpl.type), version: Number(tpl.current_version ?? 1), before: a.before, after: a.after, experiment_id: a.experimentId } },
    });
    return viewOf(ws, await loadRow(ws, id));
}

export { permissionsOf };
