/**
 * "Compile from my SOPs": reads the SOP documents tagged for after meeting, follow ups or Pluto (and documents whose role is SOP or playbook) as
 * transient passages and proposes playbook rules, stored as a DRAFT playbook (source "sop", AI created) with the quote and the document version each rule
 * came from. The model call goes through the Brain's meter (a budget per run and per day). A rule without a verified quote is dropped; every rule is
 * created "needs review" and the playbook cannot be switched on until a person accepted or dismissed each one. A rule shows "SOP changed since this rule
 * was made" when the document's version moves. Admins and owners only (it writes a playbook).
 */
import { query } from "@plutomis/db";
import type { LlmFn } from "../bot/llm.js";
import { BrainError } from "../brain-check/common.js";
import { askJson, ModelUnavailable } from "../brain-check/model.js";
import { BudgetError, budgetView, createMeter, getSettings as getBrainSettings } from "../brain-check/settings.service.js";
import { docMap, loadSopDocs } from "../brain-check/sources.js";
import { buildCompiledRules, compileMessages, parseCompileOutput, ruleSignature, type CompileDrop } from "../../lib/playbook-compile.js";
import type { RuleAction } from "../../lib/playbooks.js";
import { PlaybookError, parseJson, requireAdmin, type PbCtx } from "./common.js";
import { createPlaybookFromInput, type RuleSource } from "./store.service.js";

export const COMPILE_JOBS = ["after_meeting", "follow_ups", "copilot"] as const;
export type CompileDeps = { llm: LlmFn; /** Reports where the run is, so a page that was refreshed can show it (services/ai-tasks). */ onStage?: (stage: string, detail?: string) => Promise<void> | void };

export async function compileFromSops(ctx: PbCtx, deps: CompileDeps) {
    requireAdmin(ctx, "compile playbooks from the SOPs");
    const ws = ctx.workspaceId;
    const all = await loadSopDocs(ws, 12, COMPILE_JOBS);
    const docs = all.filter((d) => d.jobs.some((j) => (COMPILE_JOBS as readonly string[]).includes(j)) || d.role === "sop" || d.role === "playbook");
    if (docs.length === 0) throw new PlaybookError(422, "no_sops", "There is no SOP to read yet. In Docs, mark a document as an SOP or tag it for after meeting, follow ups or Pluto, then try again.");
    await deps.onStage?.("read", `${docs.length} document${docs.length === 1 ? "" : "s"}`);
    const existingRows = (await query(`SELECT r.trigger_event, r.actions_json, r.title FROM playbook_rules r WHERE r.workspace_id = ? AND r.review_state <> 'dismissed' LIMIT 300`, [ws])) as any[];
    const existing = new Set(existingRows.map((r) => ruleSignature(String(r.trigger_event), parseJson<RuleAction[]>(r.actions_json, []))));
    const brain = await getBrainSettings(ws);
    const meter = await createMeter(ws, brain.budget.fill_max_calls);
    const m = compileMessages(docs, existingRows.map((r) => String(r.title)));
    await deps.onStage?.("find_rules");
    let raw;
    let model = "";
    try {
        const out = await askJson(deps.llm, meter, { system: m.system, user: m.user, parse: parseCompileOutput, userId: ctx.userId, maxTokens: 4000 });
        raw = out.value;
        model = out.model;
    } catch (err) {
        if (err instanceof BudgetError) throw new PlaybookError(429, "budget_exhausted", "The daily model budget for the Brain is used up. It resets at midnight UTC, or an admin can raise it in the Brain check settings.");
        if (err instanceof ModelUnavailable || err instanceof BrainError) throw new PlaybookError(503, "model_unavailable", "The model could not be reached. Nothing was changed. Try again in a few minutes.");
        throw err;
    }
    await deps.onStage?.("verify_quotes");
    const built = buildCompiledRules(raw, docMap(docs), existing);
    const summary = { model, calls: meter.calls, tokens: meter.tokensIn + meter.tokensOut, omitted_passages: m.omitted, dropped: countDrops(built.dropped), budget: await budgetView(ws), docs: docs.map((d) => ({ doc_id: d.doc_id, title: d.title, version: d.version })) };
    if (built.rules.length === 0) return { playbook: null as null, created: 0, ...summary };
    await deps.onStage?.("save", `${built.rules.length} rule${built.rules.length === 1 ? "" : "s"}`);
    const first = built.rules[0]!.source;
    const playbook = await createPlaybookFromInput(
        ctx,
        { name: "Compiled from my SOPs", description: `Rules found in ${docs.slice(0, 3).map((d) => d.title).join(", ")}. Review each one before you switch it on.`.slice(0, 600), scope: { type: "workspace" }, rules: built.rules.map((r) => r.input) },
        { source: "sop", ai_created: true, review: true, source_doc_id: first.doc_id, source_doc_version: first.doc_version, sources: built.rules.map((r) => r.source as RuleSource) },
    );
    return { playbook, created: built.rules.length, ...summary };
}

const countDrops = (d: CompileDrop[]) => {
    const by = new Map<string, number>();
    for (const x of d) by.set(x.reason, (by.get(x.reason) ?? 0) + 1);
    return [...by].map(([reason, count]) => ({ reason, count }));
};
