/**
 * What accepting a proposal does. Every kind goes through the SAME service the screens use, as the admin who pressed Accept (their role and the service's own
 * rules apply), and gives back what to write in the agent action ledger, including how to undo it:
 *
 *   sop_edit               accepts the Docs suggestion that was created with the proposal (the doc is not edited until now); undo restores the snapshot taken before
 *   new_objection_answer   a bot knowledge item, created switched off; undo deletes it
 *   new_faq                same
 *   playbook_rule_tweak    updates the rule's timing or one drafted message through the playbook service (its own validation and ranges apply); undo puts the old value back
 *   template_edit          updates the template text, which appends a new template version; undo restores the previous version
 *   profile_red_line       adds the phrase to the profile's red lines through the profile service; undo restores the previous profile version
 * Nothing here sends, starts or changes a limit, an autonomy level or a schedule. Undo handlers (registered in agent/suite/undo.ts) check the world first and
 * refuse when the object changed since.
 */
import { execute, queryOne } from "@plutomis/db";
import { fold } from "../../lib/brain-check.js";
import { checkTemplate, templateErrors } from "../../lib/template-checks.js";
import type { ProposalKind } from "../../lib/learning.js";
import { createItem } from "../bot/knowledge.service.js";
import { acceptSuggestion, createSuggestion, rejectSuggestion } from "../docs.service.js";
import { applyProposedChanges, loadProfile, realDb } from "../business-profile/profile.service.js";
import { loadPlaybookRow, updateRule } from "../playbooks/store.service.js";
import { restoreVersion as restoreTemplateVersion, templateInWorkspace, updateMessageTemplate } from "../template-library.service.js";
import { ToolRefused, type SuiteCtx } from "../agent/suite/kit.js";
import { LearningError, conflict, invalid, notFound, parseJson, type LearningCtx } from "./common.js";

export type Applied = {
    summary: string;
    open_url: string;
    applied_ref: { type: string; id: string | null };
    undo: Record<string, unknown> | null;
    details: { label: string; value: string }[];
    notes: string[];
};

const botCtx = (c: LearningCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: c.role, log: c.log });
const docActor = (c: LearningCtx) => ({ userId: c.userId, role: c.role });
const clip = (s: unknown, n: number) => { const t = String(s ?? ""); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

/** Calls a service and turns its own refusals (a status 4xx) into a LearningError with the same status, so the screen shows the service's reason. */
async function wrap<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (err: any) {
        if (err instanceof LearningError || err instanceof ToolRefused) throw err;
        const status = Number(err?.status);
        if (Number.isInteger(status) && status >= 400 && status < 500) {
            const v = err.violations ?? err.extra?.violations;
            throw new LearningError(status, String(err.code ?? "refused"), Array.isArray(v) && v.length ? v.slice(0, 2).map((x: any) => `${x.field}: ${x.message}`).join("; ") : String(err.message), { data: err.extra ?? err.data });
        }
        throw err;
    }
}

/** Creates the Docs suggestion that goes with an SOP edit proposal. The doc is not edited. Returns the suggestion id. */
export async function createDocSuggestion(ctx: LearningCtx, diff: Record<string, any>, rationale: string): Promise<string> {
    const doc = (await queryOne(`SELECT content_json, agent_visible FROM docs WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`, [ctx.workspaceId, diff.doc_id])) as any;
    if (!doc) throw notFound("Document");
    let blocks = 0;
    try { blocks = (JSON.parse(doc.content_json)?.content ?? []).length; } catch { blocks = 0; }
    const out = await wrap(() =>
        createSuggestion(
            ctx.workspaceId, docActor(ctx), String(diff.doc_id),
            { mode: "replace_blocks", from_block: blocks, to_block: blocks, markdown: String(diff.add_markdown), summary: `Suggested from what the team keeps running into: ${clip(rationale, 380)}` },
            Number(doc.agent_visible) === 1 ? { type: "agent", id: "Learning loop", on_behalf_of_user_id: ctx.userId.startsWith("system") ? null : ctx.userId } : { type: "user", id: ctx.userId },
            ctx.log,
        ),
    );
    return out.id;
}

/** What the Docs suggestion of an SOP proposal says now, so the Learning tab and the Docs panel never disagree. */
export async function suggestionState(ws: string, docId: string, suggestionId: string): Promise<{ status: string; resolved_by: string | null } | null> {
    const s = (await queryOne(`SELECT status, resolved_by FROM doc_suggestions WHERE workspace_id = ? AND doc_id = ? AND id = ? LIMIT 1`, [ws, docId, suggestionId])) as any;
    return s ? { status: String(s.status), resolved_by: s.resolved_by ?? null } : null;
}

export async function applyProposal(ctx: LearningCtx, row: { kind: ProposalKind; rationale: string | null; applied_ref_id?: string | null }, diff: Record<string, any>, edits: { title?: string; body?: string } = {}): Promise<Applied> {
    switch (row.kind) {
        case "sop_edit": {
            const sid = String(diff.suggestion_id ?? "");
            if (!sid) throw conflict("no_suggestion", "This proposal has no document suggestion any more. Dismiss it and run a new scan.");
            const out: any = await wrap(() => acceptSuggestion(ctx.workspaceId, docActor(ctx), String(diff.doc_id), sid, ctx.log));
            const snap = (await queryOne(`SELECT id FROM doc_versions WHERE workspace_id = ? AND doc_id = ? AND kind = 'before_suggestion' ORDER BY created_at DESC LIMIT 1`, [ctx.workspaceId, diff.doc_id])) as any;
            return {
                summary: `SOP updated: ${clip(diff.doc_title, 60)}`, open_url: `/docs/${diff.doc_id}`, applied_ref: { type: "doc_suggestion", id: sid },
                undo: snap ? { type: "doc_restore", doc_id: diff.doc_id, version_id: String(snap.id), expect_version: Number(out.version) } : null,
                details: [{ label: "Document", value: clip(diff.doc_title, 80) }, { label: "Added", value: clip(diff.add_markdown, 160) }], notes: [],
            };
        }
        case "new_objection_answer":
        case "new_faq": {
            const title = (edits.title ?? diff.title).trim();
            const body = (edits.body ?? diff.body).trim();
            if (!title || !body) throw invalid("body", "Write the answer before adding it");
            const item: any = await wrap(() => createItem(botCtx(ctx), null, { kind: diff.item_kind, title, body }));
            await execute(`UPDATE bot_knowledge_sources SET enabled = 0 WHERE workspace_id = ? AND source_id = ? AND source_type = ?`, [ctx.workspaceId, item.id, item.kind]);
            return {
                summary: `Draft ${diff.item_kind === "faq" ? "FAQ" : "objection answer"} added to the bot's knowledge`, open_url: "/bot", applied_ref: { type: "bot_knowledge", id: item.id },
                undo: { type: "knowledge_item_delete", item_id: item.id, campaign_id: null }, details: [{ label: diff.item_kind === "faq" ? "Question" : "Objection", value: clip(title, 120) }],
                notes: ["It is switched off. Turn it on in the Bot page when you have read it."],
            };
        }
        case "playbook_rule_tweak": {
            const pb = await wrap(() => loadPlaybookRow(ctx.workspaceId, String(diff.playbook_id)));
            const r = (await queryOne(`SELECT * FROM playbook_rules WHERE workspace_id = ? AND playbook_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, diff.playbook_id, diff.rule_id])) as any;
            if (!pb || !r) throw notFound("Rule");
            const actions = parseJson<any[]>(r.actions_json, []);
            const input = {
                title: String(r.title), trigger: String(r.trigger_event), conditions: parseJson(r.conditions_json, {}), actions, autonomy: String(r.autonomy), cooldown_hours: Number(r.cooldown_hours),
                max_per_lead_per_week: Number(r.max_per_lead_per_week), delay_minutes: Number(r.delay_minutes), enabled: Number(r.enabled) === 1,
            } as any;
            const before: Record<string, unknown> = { delay_minutes: input.delay_minutes, cooldown_hours: input.cooldown_hours, actions_json: r.actions_json };
            if (diff.field === "action_text") {
                const a = actions[diff.action_index];
                if (!a || a.kind !== "followup_message_draft") throw conflict("stale", "That step of the rule changed. Dismiss this and run a new scan.");
                input.actions = actions.map((x, i) => (i === diff.action_index ? { ...x, body: String(diff.after) } : x));
            } else input[diff.field] = Number(diff.after);
            await wrap(() => updateRule(ctx, String(diff.playbook_id), String(diff.rule_id), input));
            const nowRow = (await queryOne(`SELECT delay_minutes, cooldown_hours, actions_json FROM playbook_rules WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, diff.rule_id])) as any;
            return {
                summary: `Playbook rule changed: ${clip(diff.rule_title, 60)}`, open_url: "/settings?tab=playbooks", applied_ref: { type: "playbook_rule", id: String(diff.rule_id) },
                undo: { type: "learning_rule_restore", playbook_id: diff.playbook_id, rule_id: diff.rule_id, before, expect: { delay_minutes: Number(nowRow.delay_minutes), cooldown_hours: Number(nowRow.cooldown_hours), actions_json: nowRow.actions_json } },
                details: [{ label: diff.field === "action_text" ? "Message" : diff.field === "delay_minutes" ? "Delay (minutes)" : "Cooldown (hours)", value: `${clip(diff.before, 80)} to ${clip(diff.after, 80)}` }], notes: ["The rule keeps its autonomy and every other setting."],
            };
        }
        case "template_edit": {
            const tpl = await templateInWorkspace(ctx.workspaceId, String(diff.template_id));
            if (!tpl) throw notFound("Template");
            const errors = templateErrors(checkTemplate({ message: String(diff.after), subject: tpl.subject ?? null, type: String(tpl.type) }));
            if (errors.length) throw invalid("message", errors[0]!.message);
            const prevVersion = Number(tpl.current_version ?? 1);
            const out: any = await updateMessageTemplate(ctx.workspaceId, ctx.userId, String(diff.template_id), { message: String(diff.after) }, ctx.log);
            if (!out) throw notFound("Template");
            const version = Number(out.after.current_version ?? prevVersion + 1);
            return {
                summary: `Template updated: ${clip(diff.template_name, 60)} (version ${version})`, open_url: "/templates", applied_ref: { type: "template", id: String(diff.template_id) },
                undo: version > prevVersion ? { type: "learning_template_restore", template_id: diff.template_id, to_version: prevVersion, expect_version: version } : null,
                details: [{ label: "Template", value: clip(diff.template_name, 80) }, { label: "New version", value: String(version) }], notes: ["Campaigns that already copied the old text keep it."],
            };
        }
        case "profile_red_line": {
            const pctx = { workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log };
            const prof = await loadProfile(realDb, ctx.workspaceId);
            const list: string[] = (prof.profile.red_lines as any)[diff.list] ?? [];
            if (list.some((x) => fold(x) === fold(diff.phrase))) throw conflict("no_change", "That red line already exists");
            const out: any = await wrap(() => applyProposedChanges(realDb, pctx as any, { red_lines: { [diff.list]: [...list, String(diff.phrase)] } as any, reason: "Learning loop proposal", base_revision: prof.exists ? prof.revision : undefined } as any, { note: "Learning loop: new red line" }));
            if (!out.changed) throw conflict("no_change", "Nothing changed: the profile already matched.");
            return {
                summary: `Red line added: ${clip(diff.phrase, 80)}`, open_url: "/settings?tab=business-profile", applied_ref: { type: "profile", id: null },
                undo: prof.exists && prof.revision > 0 ? { type: "profile_restore", version: prof.revision, expect_revision: out.revision } : null,
                details: [{ label: String(diff.list_label ?? diff.list), value: clip(diff.phrase, 120) }], notes: ["The reply bot and the content setup follow the profile's red lines."],
            };
        }
    }
}

/** Dismissing an SOP proposal also rejects its Docs suggestion, so the doc panel does not keep offering it. */
export async function releaseTarget(ctx: LearningCtx, kind: ProposalKind, diff: Record<string, any>): Promise<void> {
    if (kind !== "sop_edit" || !diff.suggestion_id) return;
    const s = await suggestionState(ctx.workspaceId, String(diff.doc_id), String(diff.suggestion_id));
    if (s && (s.status === "open" || s.status === "stale")) await rejectSuggestion(ctx.workspaceId, docActor(ctx), String(diff.doc_id), String(diff.suggestion_id)).catch(() => {});
}

// ---------------------------------------------------------------------------
// Undo handlers (registered in agent/suite/undo.ts)
// ---------------------------------------------------------------------------

const changedSince = () => new ToolRefused("That changed after the learning proposal was accepted, so it was not undone. Change it by hand if you want it back.", "changed_since");
const lctx = (c: SuiteCtx): LearningCtx => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });

export const LEARNING_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Record<string, any>) => Promise<void>> = {
    async learning_rule_restore(c, p) {
        const x = lctx(c);
        const r = (await queryOne(`SELECT * FROM playbook_rules WHERE workspace_id = ? AND playbook_id = ? AND id = ? LIMIT 1`, [c.workspaceId, p.playbook_id, p.rule_id])) as any;
        if (!r) throw changedSince();
        if (Number(r.delay_minutes) !== Number(p.expect.delay_minutes) || Number(r.cooldown_hours) !== Number(p.expect.cooldown_hours) || String(r.actions_json) !== String(p.expect.actions_json)) throw changedSince();
        const input = {
            title: String(r.title), trigger: String(r.trigger_event), conditions: parseJson(r.conditions_json, {}), actions: parseJson<any[]>(p.before.actions_json, []), autonomy: String(r.autonomy),
            cooldown_hours: Number(p.before.cooldown_hours), max_per_lead_per_week: Number(r.max_per_lead_per_week), delay_minutes: Number(p.before.delay_minutes), enabled: Number(r.enabled) === 1,
        } as any;
        await wrap(() => updateRule(x, String(p.playbook_id), String(p.rule_id), input));
    },
    async learning_template_restore(c, p) {
        const t = await templateInWorkspace(c.workspaceId, String(p.template_id));
        if (!t || Number(t.current_version) !== Number(p.expect_version)) throw changedSince();
        await restoreTemplateVersion(c.workspaceId, String(p.template_id), Number(p.to_version), c.userId);
    },
};

