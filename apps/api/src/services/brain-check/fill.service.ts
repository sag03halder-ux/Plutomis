/**
 * "Fill from your SOPs" (migration 68): the model reads the SOP docs (as quoted, untrusted data) and proposes
 *   - profile_fill      fields of the Business Profile, each with the quote it came from
 *   - settings_sync     suggestions for the bot (draft knowledge items, banned topics, handoff rules), content setup drift, and booking
 * Both are stored as proposal sets (profile_proposals) and NEVER applied silently. A person decides each field: accept, edit then accept, or dismiss.
 * Applying a profile field goes through the profile service with the revision check and a version note "from SOP: <doc title>"; applying a settings
 * suggestion goes through fixes.ts (the same services as the screens, ledger row, undo). A second run keeps what is still undecided, adds what is new,
 * leaves out what a person already decided (fingerprint per field) and marks the older set stale.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { LlmFn } from "../bot/llm.js";
import { applyProposedChanges, ProfileError, loadProfile, realDb, type ProfileCtx } from "../business-profile/profile.service.js";
import { applyChangesToSnapshot, diffProfile, type ProposedChanges } from "../../lib/business-profile.js";
import { amountsStated, clip, fingerprint, fold, hashOf, type FixKind } from "../../lib/brain-check.js";
import {
    buildFillEntries, cleanEditedValue, entriesToChanges, noteFromSources, parseFillOutput, verifySources, type CurrentProfile, type ProposalEntry,
} from "../../lib/profile-fill.js";
import { BrainError, conflict, invalid, iso, notFound, parseJson, permissionsOf, requireAdmin, requireRunner, type BrainCtx } from "./common.js";
import { collectInputs, type Inputs } from "./collect.js";
import { contentDrift } from "./drift.js";
import { applyFix } from "./fixes.js";
import { askJson, ModelUnavailable } from "./model.js";
import { PROMPT_VERSION, fillMessages, parseSyncOutput, syncMessages } from "./prompts.js";
import { BudgetError, budgetView, createMeter, getSettings } from "./settings.service.js";
import { currentVersions, docMap, versionsOf, type SopDoc } from "./sources.js";

export type FillDeps = { llm: LlmFn; onStage?: (stage: string, detail?: string) => Promise<void> | void };
type Kind = "profile_fill" | "settings_sync";

export type ProposalView = {
    id: string; kind: Kind; status: "proposed" | "applied" | "dismissed" | "stale"; created_at: string | null; created_by: string | null; decided_at: string | null; decided_by: string | null;
    base_revision: number; sources: { doc_id: string; title: string; version: number; role: string | null }[]; entries: ProposalEntry[];
    counts: { pending: number; applied: number; dismissed: number }; model: string | null; calls: number;
};

const countsOf = (entries: ProposalEntry[]) => ({
    pending: entries.filter((e) => e.decision.status === "pending" || e.decision.status === "failed").length,
    applied: entries.filter((e) => e.decision.status === "applied").length,
    dismissed: entries.filter((e) => e.decision.status === "dismissed").length,
});

function view(r: any): ProposalView {
    const entries = parseJson<ProposalEntry[]>(r.diff_json, []);
    return {
        id: String(r.id), kind: r.kind, status: r.status, created_at: iso(r.created_at), created_by: r.created_by ?? null, decided_at: iso(r.decided_at), decided_by: r.decided_by ?? null,
        base_revision: Number(r.base_revision), sources: parseJson(r.source_versions, []), entries, counts: countsOf(entries), model: r.model ?? null, calls: Number(r.calls ?? 0),
    };
}

async function latest(ws: string, kind: Kind, status?: string): Promise<any | null> {
    return (await queryOne(`SELECT * FROM profile_proposals WHERE workspace_id = ? AND kind = ? ${status ? "AND status = ?" : ""} ORDER BY created_at DESC, id DESC LIMIT 1`, status ? [ws, kind, status] : [ws, kind])) as any;
}

async function knownFingerprints(ws: string): Promise<Set<string>> {
    const rows = (await query(`SELECT diff_json FROM profile_proposals WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30`, [ws])) as any[];
    const out = new Set<string>();
    for (const r of rows) for (const e of parseJson<ProposalEntry[]>(r.diff_json, [])) if (e.decision?.status === "applied" || e.decision?.status === "dismissed") out.add(e.fingerprint);
    return out;
}

export const currentProfileOf = (p: NonNullable<Inputs["profile"]>): CurrentProfile => ({
    core: p.profile, segments: p.segments, keywords: p.keywords, voice: p.default_voice ? { voice_prompt: p.default_voice.voice_prompt, tone: p.default_voice.tone } : null,
});
const emptyCurrent = (): CurrentProfile => ({
    core: { what_we_do: "", what_we_sell: "", offer_summary: "", proof_points: [], competitors: [], how_we_sell: "", red_lines: { forbidden_words: [], forbidden_claims: [], forbidden_topics: [] } },
    segments: [], keywords: [], voice: null,
});

// ---------------------------------------------------------------------------
// settings sync entries
// ---------------------------------------------------------------------------

const entryBase = (fp: string) => ({ id: fp.slice(0, 12), fingerprint: fp, decision: { status: "pending" as const } });

export function buildSyncEntries(a: { raw: ReturnType<typeof parseSyncOutput>; docs: Map<string, any>; inputs: Inputs; known: Set<string> }): ProposalEntry[] {
    const out: ProposalEntry[] = [];
    const { inputs } = a;
    const haveTitles = new Set(inputs.bot.items.map((i) => `${i.kind}|${fold(i.title)}`));
    const banned = new Set([...(inputs.bot.settings.banned_topics ?? []), ...(inputs.profile?.profile.red_lines.forbidden_topics ?? [])].map(fold));
    const rules = new Set((inputs.bot.settings.handoff_rules ?? []).map((r) => fold(r.trigger)));
    const add = (e: ProposalEntry) => { if (!a.known.has(e.fingerprint) && !out.some((o) => o.fingerprint === e.fingerprint)) out.push(e); };

    for (const r of a.raw ?? []) {
        const sources = verifySources(r.sources, a.docs);
        if (sources.length === 0) continue;
        if (r.kind === "faq" || r.kind === "objection" || r.kind === "pricing_item") {
            const title = clip(r.title ?? "", 300);
            const body = clip(r.body ?? "", 1500);
            if (!title || (r.kind !== "pricing_item" && !body)) continue;
            if (haveTitles.has(`${r.kind}|${fold(title)}`)) continue;
            const amount = r.kind === "pricing_item" && r.amount_text && sources.some((s) => amountsStated(r.amount_text!, s.quote)) ? clip(r.amount_text, 120) : null;
            const fp = fingerprint("sync", "knowledge", r.kind, fold(title), fold(body), amount ?? "");
            add({
                ...entryBase(fp), label: r.kind === "faq" ? "FAQ" : r.kind === "objection" ? "Objection" : "Price item", area: "knowledge", fix_kind: "knowledge_item_create",
                payload: { item_kind: r.kind, title, body: body || clip(sources[0]!.quote, 1500), amount_text: amount, quote_allowed: false, quote_eligible: !!amount, sop_quote: sources[0]!.quote },
                quote_eligible: !!amount, current: null, proposed: `${title}\n${body}${amount ? `\nPrice: ${amount}` : ""}`.trim(), sources, confidence: r.confidence,
            });
        } else if (r.kind === "banned_topic") {
            const topic = clip(r.topic ?? "", 100);
            if (!topic || banned.has(fold(topic))) continue;
            add({ ...entryBase(fingerprint("sync", "banned", fold(topic))), label: "Banned topic", area: "safety", fix_kind: "bot_banned_topics_add", payload: { topics: [topic] }, current: (inputs.bot.settings.banned_topics ?? []).join(", ") || "(none)", proposed: topic, sources, confidence: r.confidence });
        } else if (r.kind === "handoff_rule") {
            const trigger = clip(r.trigger ?? "", 200);
            if (!trigger || rules.has(fold(trigger))) continue;
            add({ ...entryBase(fingerprint("sync", "handoff", fold(trigger))), label: "Handoff rule", area: "safety", fix_kind: "bot_handoff_rule_add", payload: { trigger }, current: `${rules.size} custom rule(s)`, proposed: `Hand over to a person when ${trigger}`, sources, confidence: r.confidence });
        }
    }

    // content drift: only what differs (deterministic, from the profile)
    for (const d of contentDrift(inputs.profile, inputs.content)) {
        add({
            ...entryBase(fingerprint("sync", "content", d.part, fold(d.profile_text), fold(d.content_text))), label: `Content setup: ${d.label}`, area: "content", fix_kind: "content_sync", payload: { parts: [d.part] },
            current: d.content_text, proposed: d.profile_text, sources: [], confidence: "high",
        });
    }

    // booking: a segment no meeting type is made for (propose, never create)
    const specific = inputs.meetingTypes.filter((m) => m.is_active && !m.link_only_url && m.segment_ids.length > 0);
    for (const seg of inputs.profile?.segments ?? []) {
        if (inputs.meetingTypes.some((m) => m.is_active && m.segment_ids.includes(seg.id))) continue;
        const target = specific[0];
        if (target) {
            add({
                ...entryBase(fingerprint("sync", "booking", seg.id, target.id)), label: `Meeting type for ${seg.name}`, area: "booking", fix_kind: "meeting_type_assign_segment",
                payload: { meeting_type_id: target.id, segment_id: seg.id }, current: `No meeting type is made for ${seg.name}`, proposed: `Offer ${target.name} to ${seg.name} as well`, sources: [], confidence: "medium",
            });
        } else {
            add({
                ...entryBase(fingerprint("sync", "booking", seg.id, "none")), label: `Meeting type for ${seg.name}`, area: "booking", payload: { info_only: true, segment_id: seg.id, href: "/calendar?tab=settings" },
                current: `No meeting type is made for ${seg.name}`, proposed: `Create a meeting type for ${seg.name} in Calendar settings (length and hosts suit that buyer).`, sources: [], confidence: "medium",
            });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// run
// ---------------------------------------------------------------------------

export type FillResult = {
    reused: boolean;
    model_state: "used" | "budget" | "unavailable" | "reused";
    profile_fill: ProposalView | null;
    settings_sync: ProposalView | null;
    dropped: { reason: string; count: number }[];
    omitted_passages: number;
    calls: number;
    tokens: number;
};

export async function persist(ctx: BrainCtx, kind: Kind, a: { hash: string; baseRevision: number; docs: SopDoc[]; entries: ProposalEntry[]; model: string | null; calls: number; tin: number; tout: number }): Promise<ProposalView> {
    const prev = await latest(ctx.workspaceId, kind, "proposed");
    const prevFps = new Set(parseJson<ProposalEntry[]>(prev?.diff_json, []).map((e) => e.fingerprint));
    const entries = a.entries.map((e) => ({ ...e, is_new: prev ? !prevFps.has(e.fingerprint) : undefined }));
    const id = randomUUID();
    const status = entries.length > 0 ? "proposed" : "applied";
    await execute(`UPDATE profile_proposals SET status = 'stale' WHERE workspace_id = ? AND kind = ? AND status = 'proposed'`, [ctx.workspaceId, kind]);
    await execute(
        `INSERT INTO profile_proposals (workspace_id, id, kind, status, inputs_hash, base_revision, source_versions, diff_json, model, calls, tokens_in, tokens_out, created_by, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${status === "applied" ? "NOW(3)" : "NULL"})`,
        [ctx.workspaceId, id, kind, status, a.hash, a.baseRevision, JSON.stringify(versionsOf(a.docs)), JSON.stringify(entries), a.model, a.calls, a.tin, a.tout, ctx.userId],
    );
    return view((await queryOne(`SELECT * FROM profile_proposals WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id])) as any);
}

export async function runFill(ctx: BrainCtx, deps: FillDeps, opts: { force?: boolean } = {}): Promise<FillResult> {
    requireRunner(ctx);
    const ws = ctx.workspaceId;
    const inputs = await collectInputs(ws);
    const docs = inputs.sopDocs;
    if (docs.length === 0) throw new BrainError(422, "no_sops", "There is no SOP to read yet. Import or write an SOP in Docs and mark it as an SOP, then try again.");
    await deps.onStage?.("read", `${docs.length} document${docs.length === 1 ? "" : "s"}`);
    const profile = inputs.profile;
    const current = profile ? currentProfileOf(profile) : emptyCurrent();
    const hash = hashOf({
        v: PROMPT_VERSION, docs: docs.map((d) => [d.doc_id, d.version]), rev: profile?.revision ?? 0, items: inputs.bot.items.map((i) => [i.id, i.title]), banned: inputs.bot.settings.banned_topics,
        rules: inputs.bot.settings.handoff_rules, mt: inputs.meetingTypes.map((m) => [m.id, m.segment_ids, m.is_active]), drift: contentDrift(inputs.profile, inputs.content).map((d) => d.part),
    });
    const lastFill = await latest(ws, "profile_fill");
    const lastSync = await latest(ws, "settings_sync");
    if (!opts.force && lastFill?.inputs_hash === hash && lastSync?.inputs_hash === hash) {
        return { reused: true, model_state: "reused", profile_fill: view(lastFill), settings_sync: view(lastSync), dropped: [], omitted_passages: 0, calls: 0, tokens: 0 };
    }

    const settings = await getSettings(ws);
    const meter = await createMeter(ws, settings.budget.fill_max_calls);
    const known = await knownFingerprints(ws);
    const map = docMap(docs);
    let state: FillResult["model_state"] = "used";
    let model: string | null = null;
    let fillEntries: ProposalEntry[] = [];
    let dropped: { reason: string; count: number }[] = [];
    let omitted = 0;
    let rawSync: ReturnType<typeof parseSyncOutput> = null;
    try {
        const m = fillMessages(docs, current);
        omitted = m.omitted;
        const s = syncMessages(docs);
        omitted = Math.max(omitted, s.omitted);
        // The two questions do not depend on each other, so they are asked at the same time: one after the other a slow model took longer than the
        // 100 seconds the web proxy waits for an answer. If one fails, what the other returned is kept.
        await deps.onStage?.("ask");
        const [fillRes, syncRes] = await Promise.allSettled([
            askJson(deps.llm, meter, { system: m.system, user: m.user, parse: parseFillOutput, userId: ctx.userId, maxTokens: 4000 }),
            askJson(deps.llm, meter, { system: s.system, user: s.user, parse: parseSyncOutput, userId: ctx.userId, maxTokens: 4000 }),
        ]);
        if (fillRes.status === "fulfilled") {
            model = fillRes.value.model;
            const built = buildFillEntries(fillRes.value.value, { docs: map, current, known });
            fillEntries = built.entries;
            dropped = built.dropped;
        }
        if (syncRes.status === "fulfilled") rawSync = syncRes.value.value;
        const failed = [fillRes, syncRes].find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failed) throw failed.reason;
    } catch (err) {
        if (err instanceof BudgetError) state = "budget";
        else if (err instanceof ModelUnavailable) state = "unavailable";
        else throw err;
    }
    if (state !== "used" && meter.calls === 0 && contentDrift(inputs.profile, inputs.content).length === 0) {
        throw new BrainError(state === "budget" ? 429 : 503, state === "budget" ? "budget_exhausted" : "model_unavailable",
            state === "budget" ? "The daily model budget for the Brain is used up. It resets at midnight UTC, or an admin can raise it in the Brain check settings." : "The model could not be reached. Nothing was changed. Try again in a few minutes.");
    }
    await deps.onStage?.("save");
    const syncEntries = buildSyncEntries({ raw: rawSync, docs: map, inputs, known });
    const base = { hash, baseRevision: profile?.revision ?? 0, docs, model, calls: meter.calls, tin: meter.tokensIn, tout: meter.tokensOut };
    // a fill that could not run keeps the last set instead of replacing it with an empty one
    const fill = state === "used" ? await persist(ctx, "profile_fill", { ...base, entries: fillEntries }) : lastFill ? view(lastFill) : null;
    const sync = await persist(ctx, "settings_sync", { ...base, entries: syncEntries });
    return { reused: false, model_state: state, profile_fill: fill, settings_sync: sync, dropped, omitted_passages: omitted, calls: meter.calls, tokens: meter.tokensIn + meter.tokensOut };
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

export async function getFillOverview(ctx: BrainCtx) {
    const ws = ctx.workspaceId;
    const [fill, sync] = [await latest(ws, "profile_fill"), await latest(ws, "settings_sync")];
    const sopCount = ((await queryOne(
        `SELECT COUNT(*) AS n FROM docs d WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.visibility = 'workspace' AND d.agent_visible = 1
           AND (d.doc_role IN ('sop','playbook','policy','pricing','faq','icp','brand_voice') OR EXISTS (SELECT 1 FROM doc_ai_jobs j WHERE j.workspace_id = d.workspace_id AND j.doc_id = d.id AND j.job = 'copilot'))`, [ws])) as any)?.n ?? 0;
    const changed = await sopChangedSince(ws, fill ? view(fill) : null);
    return {
        profile_fill: fill ? view(fill) : null, settings_sync: sync ? view(sync) : null, sop_changed: changed, sop_count: Number(sopCount),
        budget: await budgetView(ws), permissions: permissionsOf(ctx),
    };
}

/** Did an SOP change (a new version, a removed doc, a new doc) since the last fill? Drives the banner. */
export async function sopChangedSince(ws: string, last: ProposalView | null): Promise<{ changed: boolean; docs: { title: string; reason: "edited" | "new" | "removed" }[] }> {
    if (!last) return { changed: false, docs: [] };
    const snap = last.sources;
    const now = await currentVersions(ws, snap.map((s) => s.doc_id));
    const docs: { title: string; reason: "edited" | "new" | "removed" }[] = [];
    for (const s of snap) {
        const v = now.get(s.doc_id);
        if (v === null || v === undefined) docs.push({ title: s.title, reason: "removed" });
        else if (v !== s.version) docs.push({ title: s.title, reason: "edited" });
    }
    const { loadSopDocs } = await import("./sources.js");
    for (const d of await loadSopDocs(ws)) if (!snap.some((s) => s.doc_id === d.doc_id)) docs.push({ title: d.title, reason: "new" });
    return { changed: docs.length > 0, docs };
}

export async function getProposal(ctx: BrainCtx, id: string): Promise<ProposalView> {
    const r = (await queryOne(`SELECT * FROM profile_proposals WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, String(id).slice(0, 64)])) as any;
    if (!r) throw notFound("Proposal");
    return view(r);
}

// ---------------------------------------------------------------------------
// decisions
// ---------------------------------------------------------------------------

export type Decision = { entry_id: string; action: "accept" | "dismiss"; value?: unknown; edits?: unknown };

async function writeBack(ws: string, id: string, before: string, entries: ProposalEntry[], ctx: BrainCtx): Promise<void> {
    const json = JSON.stringify(entries);
    const c = countsOf(entries);
    const done = c.pending === 0;
    const anyApplied = c.applied > 0;
    const res: any = await execute(
        `UPDATE profile_proposals SET diff_json = ?, status = ?, decided_by = ?, decided_at = ${done ? "NOW(3)" : "decided_at"} WHERE workspace_id = ? AND id = ? AND status = 'proposed' AND diff_json = ?`,
        [json, done ? (anyApplied ? "applied" : "dismissed") : "proposed", done ? ctx.userId : null, ws, id, before],
    );
    if (Number(res?.affectedRows ?? 0) === 0) throw conflict("changed", "Someone else decided on this proposal at the same moment. Reload to see it.");
}

/**
 * Applies the person's decisions on some entries of a set. Accepted profile fields are applied together through the profile service (revision check, version
 * note "from SOP: <title>"); a field whose current value changed since the proposal is refused with nothing written. Settings suggestions run one by one
 * through fixes.ts. Entries are claimed (marked applied) BEFORE they run so a double click cannot run one twice, and put back when the run fails.
 */
export async function decide(ctx: BrainCtx, proposalId: string, body: { decisions: Decision[]; revision?: number }) {
    requireAdmin(ctx, "decide on a proposal");
    if (!Array.isArray(body.decisions) || body.decisions.length === 0 || body.decisions.length > 100) throw invalid("decisions", "Give 1 to 100 decisions");
    const row = (await queryOne(`SELECT * FROM profile_proposals WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, String(proposalId).slice(0, 64)])) as any;
    if (!row) throw notFound("Proposal");
    if (row.status !== "proposed") throw conflict("not_open", row.status === "stale" ? "A newer fill replaced this one. Open the latest." : "This proposal was already decided.");
    const before = String(row.diff_json);
    const entries = parseJson<ProposalEntry[]>(before, []);
    const picked = body.decisions.map((d) => {
        const entry = entries.find((e) => e.id === d.entry_id);
        if (!entry) throw notFound("Field");
        if (entry.decision.status === "applied" || entry.decision.status === "dismissed") throw conflict("already_decided", `"${entry.label}" was already decided.`);
        return { d, entry };
    });
    if (new Set(picked.map((p) => p.entry.id)).size !== picked.length) throw invalid("decisions", "A field appears twice");
    const now = new Date().toISOString();
    const mark = (entry: ProposalEntry, decision: ProposalEntry["decision"]) => { entry.decision = { ...decision, by: ctx.userId, at: now }; };

    const dismissed = picked.filter((p) => p.d.action === "dismiss");
    const accepted = picked.filter((p) => p.d.action === "accept");
    const results: { entry_id: string; status: "applied" | "dismissed"; summary?: string; action_id?: string | null; undoable?: boolean; notes?: string[] }[] = [];

    // 1. validate everything before anything is written
    const prepared: { entry: ProposalEntry; value: string | string[] }[] = [];
    const settingsRuns: { entry: ProposalEntry; edits: unknown }[] = [];
    for (const { d, entry } of accepted) {
        if (row.kind === "profile_fill") {
            const edited = d.value !== undefined;
            const cleaned = edited ? cleanEditedValue(entry, d.value) : ({ ok: true, value: entry.proposed as string | string[] } as const);
            if (!cleaned.ok) throw invalid(`field:${entry.id}`, cleaned.message);
            prepared.push({ entry: Object.assign(entry, { _edited: edited }) as ProposalEntry, value: cleaned.value });
        } else {
            if (entry.payload?.info_only || !entry.fix_kind) throw new BrainError(422, "info_only", `"${entry.label}" is a suggestion to act on yourself, there is nothing to apply. Dismiss it when you have dealt with it.`);
            settingsRuns.push({ entry, edits: d.edits });
        }
    }

    let profileChange: { revision: number; diff_count: number } | null = null;
    if (prepared.length > 0) {
        if (typeof body.revision !== "number") throw invalid("revision", "Send the profile revision you reviewed");
        const live = await loadProfile(realDb, ctx.workspaceId);
        const liveCurrent = currentProfileOf(live);
        // a field whose current value is no longer what the proposal was made against
        const stale: string[] = [];
        for (const { entry } of prepared) {
            if (entry.section === "segments" && entry.current === null) {
                // a proposed NEW segment: it may exist now only because an earlier field of this same set created it; otherwise someone else made it meanwhile
                if (liveValueOf(liveCurrent, entry) === null) continue;
                const sibling = entries.some((o) => o.id !== entry.id && o.section === "segments" && fold(o.segment_name ?? "") === fold(entry.segment_name ?? "") && (o.decision.status === "applied" || prepared.some((p) => p.entry.id === o.id)));
                if (!sibling) stale.push(entry.id);
                continue;
            }
            const nowValue = liveValueOf(liveCurrent, entry);
            if (JSON.stringify(nowValue ?? null) !== JSON.stringify(entry.current ?? null) && !(entry.current === null && nowValue === null)) stale.push(entry.id);
        }
        if (stale.length) throw conflict("conflict", "The business profile changed since this was proposed, so nothing was applied. Reload to see the current values.", { stale_fields: stale, current_revision: live.revision });
        let changes: ProposedChanges;
        try {
            changes = entriesToChanges(prepared, noteFromSources(prepared.map((p) => p.entry)));
        } catch (err: any) {
            throw invalid("decisions", String(err?.issues?.[0]?.message ?? err?.message ?? "Those values are not valid"));
        }
        // check the result is a real change and valid BEFORE claiming
        try {
            const diff = diffProfile(snapshotOfLive(live), applyChangesToSnapshot(snapshotOfLive(live), changes));
            if (diff.length === 0) throw conflict("no_change", "The profile already says that. Dismiss the field instead.");
        } catch (err: any) {
            if (err instanceof BrainError) throw err;
            throw invalid("decisions", String(err?.message ?? "Those values are not valid"));
        }
        // claim
        for (const { entry } of prepared) mark(entry, { status: "applied", edited: Boolean((entry as any)._edited) });
        for (const p of prepared) delete (p.entry as any)._edited;
        for (const p of dismissed) mark(p.entry, { status: "dismissed" });
        await writeBack(ctx.workspaceId, proposalId, before, entries, ctx);
        try {
            // a workspace without a profile shows revision 0; the profile row is created at revision 1 by the first write
            const expected = body.revision === 0 && !live.exists ? 1 : body.revision;
            const out = await applyProposedChanges(realDb, ctx as ProfileCtx, { ...changes, base_revision: expected } as ProposedChanges, { note: noteFromSources(prepared.map((p) => p.entry)) });
            profileChange = { revision: out.revision, diff_count: out.diff.length };
        } catch (err: any) {
            // put the claimed entries back
            for (const { entry } of prepared) mark(entry, { status: "pending" });
            for (const p of dismissed) mark(p.entry, { status: "dismissed" });
            await execute(`UPDATE profile_proposals SET diff_json = ?, status = 'proposed', decided_at = NULL WHERE workspace_id = ? AND id = ?`, [JSON.stringify(entries.map((e) => (e.decision.status === "pending" ? { ...e, decision: { status: "pending" } } : e))), ctx.workspaceId, proposalId]);
            if (err instanceof ProfileError) throw new BrainError(err.status, err.code === "conflict" ? "conflict" : err.code, err.message, { violations: err.violations, data: err.data });
            throw err;
        }
        for (const { entry } of prepared) results.push({ entry_id: entry.id, status: "applied", summary: `Saved to the Business profile (${entry.label})` });
        for (const p of dismissed) results.push({ entry_id: p.entry.id, status: "dismissed" });
    } else {
        for (const p of dismissed) mark(p.entry, { status: "dismissed" });
        if (dismissed.length) await writeBack(ctx.workspaceId, proposalId, before, entries, ctx);
        for (const p of dismissed) results.push({ entry_id: p.entry.id, status: "dismissed" });
    }

    // settings suggestions: claim each, run it, and put it back when it fails
    for (const { entry, edits } of settingsRuns) {
        const cur = await queryOne(`SELECT diff_json FROM profile_proposals WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, proposalId]) as any;
        const list = parseJson<ProposalEntry[]>(cur?.diff_json, []);
        const mine = list.find((e) => e.id === entry.id)!;
        mark(mine, { status: "applied" });
        await writeBack(ctx.workspaceId, proposalId, String(cur.diff_json), list, ctx).catch((e) => { throw e; });
        try {
            const out = await applyFix(ctx, { kind: entry.fix_kind as FixKind, payload: entry.payload }, { edits, source: { type: "settings_sync", proposal_id: proposalId, entry_id: entry.id } });
            const after = (await queryOne(`SELECT diff_json FROM profile_proposals WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, proposalId])) as any;
            const l2 = parseJson<ProposalEntry[]>(after.diff_json, []);
            const m2 = l2.find((e) => e.id === entry.id)!;
            m2.decision = { ...m2.decision, action_id: out.action_id };
            await execute(`UPDATE profile_proposals SET diff_json = ? WHERE workspace_id = ? AND id = ?`, [JSON.stringify(l2), ctx.workspaceId, proposalId]);
            results.push({ entry_id: entry.id, status: "applied", summary: out.summary, action_id: out.action_id, undoable: out.undoable, notes: out.notes });
        } catch (err) {
            const after = (await queryOne(`SELECT diff_json FROM profile_proposals WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, proposalId])) as any;
            const l2 = parseJson<ProposalEntry[]>(after.diff_json, []);
            const m2 = l2.find((e) => e.id === entry.id)!;
            m2.decision = { status: "pending" };
            await execute(`UPDATE profile_proposals SET diff_json = ?, status = 'proposed', decided_at = NULL WHERE workspace_id = ? AND id = ?`, [JSON.stringify(l2), ctx.workspaceId, proposalId]);
            throw err;
        }
    }
    return { results, profile: profileChange, proposal: await getProposal(ctx, proposalId) };
}

function liveValueOf(cur: CurrentProfile, e: ProposalEntry): unknown {
    switch (e.section) {
        case "company": return (cur.core as any)[e.field!];
        case "how_we_sell": return cur.core.how_we_sell;
        case "keywords": return cur.keywords;
        case "red_lines": return (cur.core.red_lines as any)[e.field!];
        case "voice": return e.field === "tone" ? cur.voice?.tone ?? "" : cur.voice?.voice_prompt ?? "";
        case "segments": {
            const seg = cur.segments.find((s) => (e.segment_id ? s.id === e.segment_id : fold(s.name) === fold(e.segment_name ?? "")));
            return seg ? (seg as any)[e.field!] : null;
        }
    }
    return null;
}

function snapshotOfLive(p: Awaited<ReturnType<typeof loadProfile>>) {
    return { profile: p.profile, segments: p.segments.map(({ position: _p, ...r }) => r), keywords: p.keywords, voice: p.default_voice ?? { user_id: null, voice_prompt: "", tone: "professional", post_style: "conversational", audience: "", forbidden_words: [], example_post_ids: [] } };
}
