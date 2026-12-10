/**
 * What an improvement proposal can be about, and what it looks like today. The model names a target by a short handle (D1 a document, R2 a playbook rule,
 * M3 a template); this file turns the handle back into a record the server loaded itself from the workspace, builds the visible diff, and computes the
 * `base_hash` that says what the target looked like when the proposal was made. An id never comes from the model.
 */
import { query, queryOne } from "@plutomis/db";
import { fold, sha } from "../../lib/brain-check.js";
import { checkTemplate, templateErrors } from "../../lib/template-checks.js";
import { normaliseVariables } from "../../lib/normalise-variables.js";
import type { ProposalChange, ProposalKind, RawProposal } from "../../lib/learning.js";
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { loadSopDocs, type SopDoc } from "../brain-check/sources.js";
import { parseJson } from "./common.js";

export type RuleTarget = { handle: string; playbook_id: string; playbook_name: string; rule_id: string; title: string; trigger: string; delay_minutes: number; cooldown_hours: number; actions: any[]; row: any };
export type TemplateTarget = { handle: string; id: string; name: string; type: string; message: string; subject: string | null; version: number };
export type Targets = { docs: SopDoc[]; rules: RuleTarget[]; templates: TemplateTarget[] };

export async function loadTargets(ws: string): Promise<Targets> {
    let docs: SopDoc[] = [];
    try { docs = await loadSopDocs(ws, 8, ["copilot", "outreach_replies", "booking", "follow_ups"]); } catch { docs = []; }
    const ruleRows = (await query(
        `SELECT r.*, p.name AS playbook_name FROM playbook_rules r JOIN playbooks p ON p.workspace_id = r.workspace_id AND p.id = r.playbook_id
          WHERE r.workspace_id = ? AND r.review_state = 'accepted' ORDER BY FIELD(p.status, 'on', 'draft', 'off'), r.updated_at DESC LIMIT 15`, [ws],
    ).catch(() => [])) as any[];
    const rules = ruleRows.map((r, i): RuleTarget => ({
        handle: `R${i + 1}`, playbook_id: String(r.playbook_id), playbook_name: String(r.playbook_name), rule_id: String(r.id), title: String(r.title), trigger: String(r.trigger_event),
        delay_minutes: Number(r.delay_minutes), cooldown_hours: Number(r.cooldown_hours), actions: parseJson<any[]>(r.actions_json, []), row: r,
    }));
    const tplRows = (await query(
        `SELECT id, name, type, message, subject, current_version FROM message_templates WHERE workspace_id = ? ORDER BY usage_count DESC, updated_at DESC LIMIT 12`, [ws],
    ).catch(() => [])) as any[];
    const templates = tplRows.map((t, i): TemplateTarget => ({ handle: `M${i + 1}`, id: String(t.id), name: String(t.name), type: String(t.type), message: String(t.message ?? ""), subject: t.subject ?? null, version: Number(t.current_version ?? 1) }));
    return { docs, rules, templates };
}

export const ruleHash = (r: { delay_minutes: unknown; cooldown_hours: unknown; actions_json: unknown }) => sha(`${r.delay_minutes}|${r.cooldown_hours}|${typeof r.actions_json === "string" ? r.actions_json : JSON.stringify(r.actions_json)}`).slice(0, 40);
export const templateHash = (t: { message: unknown; current_version: unknown }) => sha(`${t.message}|${t.current_version}`).slice(0, 40);

export class Drop extends Error {
    constructor(message: string) {
        super(message);
        this.name = "Drop";
    }
}

export type Built = { target_type: string; target_id: string | null; target_label: string | null; diff: Record<string, any>; base_hash: string | null; target_key: string };

const RED_LISTS = { forbidden_words: "Forbidden words", forbidden_claims: "Forbidden claims", forbidden_topics: "Forbidden topics" } as const;

/** Turns a validated model proposal into what will be stored: the target (looked up by handle), the diff and the base hash. Throws Drop with a reason. */
export async function buildProposal(ws: string, p: RawProposal, t: Targets): Promise<Built> {
    const c = p.change as ProposalChange<any>;
    switch (p.kind as ProposalKind) {
        case "sop_edit": {
            const d = t.docs.find((x) => x.label.toUpperCase() === p.target);
            if (!d) throw new Drop("That document is not one of the SOPs offered");
            const row = (await queryOne(`SELECT content_hash, version, title FROM docs WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`, [ws, d.doc_id])) as any;
            if (!row) throw new Drop("The document is gone");
            return { target_type: "doc", target_id: d.doc_id, target_label: String(row.title || d.title), base_hash: String(row.content_hash), target_key: `doc:${d.doc_id}`, diff: { doc_id: d.doc_id, doc_title: String(row.title || d.title), doc_version: Number(row.version), add_markdown: c.text, position: "end" } };
        }
        case "new_objection_answer":
        case "new_faq": {
            const kind = p.kind === "new_faq" ? "faq" : "objection";
            const title = String(kind === "faq" ? c.question : c.objection).trim();
            const existing = (await query(`SELECT title FROM bot_knowledge_items WHERE workspace_id = ? AND kind = ? AND scope = 'workspace'`, [ws, kind]).catch(() => [])) as any[];
            if (existing.some((e) => fold(String(e.title)) === fold(title))) throw new Drop("The bot already has this item");
            return { target_type: "bot_knowledge", target_id: null, target_label: title.slice(0, 160), base_hash: null, target_key: `knowledge:${kind}`, diff: { item_kind: kind, title, body: String(c.answer).trim(), created_switched_off: true } };
        }
        case "playbook_rule_tweak": {
            const r = t.rules.find((x) => x.handle === p.target);
            if (!r) throw new Drop("That rule is not one of the rules offered");
            const base = ruleHash(r.row);
            const label = `${r.playbook_name}: ${r.title}`.slice(0, 160);
            if (c.field === "action_text") {
                const idx = c.action_index ?? r.actions.findIndex((a) => a.kind === "followup_message_draft");
                const a = r.actions[idx];
                if (!a || a.kind !== "followup_message_draft") throw new Drop("That step of the rule is not a drafted message");
                if (fold(a.body) === fold(c.text)) throw new Drop("The wording is the same");
                return { target_type: "playbook_rule", target_id: r.rule_id, target_label: label, base_hash: base, target_key: `rule:${r.rule_id}:action:${idx}`, diff: { playbook_id: r.playbook_id, playbook_name: r.playbook_name, rule_id: r.rule_id, rule_title: r.title, field: "action_text", action_index: idx, before: String(a.body), after: String(c.text) } };
            }
            const before = c.field === "delay_minutes" ? r.delay_minutes : r.cooldown_hours;
            if (before === c.number) throw new Drop("The value is the same");
            return { target_type: "playbook_rule", target_id: r.rule_id, target_label: label, base_hash: base, target_key: `rule:${r.rule_id}:${c.field}`, diff: { playbook_id: r.playbook_id, playbook_name: r.playbook_name, rule_id: r.rule_id, rule_title: r.title, field: c.field, before, after: c.number, unit: c.field === "delay_minutes" ? "minutes" : "hours" } };
        }
        case "template_edit": {
            const m = t.templates.find((x) => x.handle === p.target);
            if (!m) throw new Drop("That template is not one of the templates offered");
            // the AI's text: every spelling of a variable becomes the one form the editor and the sender know, before it is compared, checked and stored
            const text = normaliseVariables(String(c.message));
            if (fold(m.message) === fold(text)) throw new Drop("The text is the same");
            const errors = templateErrors(checkTemplate({ message: text, subject: m.subject, type: m.type }));
            if (errors.length) throw new Drop(`The text would not pass the Message Library checks: ${errors[0]!.message}`);
            return { target_type: "template", target_id: m.id, target_label: m.name.slice(0, 160), base_hash: templateHash({ message: m.message, current_version: m.version }), target_key: `template:${m.id}`, diff: { template_id: m.id, template_name: m.name, template_type: m.type, version: m.version, before: m.message, after: text } };
        }
        case "profile_red_line": {
            const prof = await loadProfile(realDb, ws);
            const list: string[] = (prof.profile.red_lines as any)[c.list] ?? [];
            if (list.some((x) => fold(x) === fold(c.phrase))) throw new Drop("That red line already exists");
            return { target_type: "profile", target_id: null, target_label: RED_LISTS[c.list as keyof typeof RED_LISTS], base_hash: String(prof.revision), target_key: `profile:${c.list}`, diff: { list: c.list, list_label: RED_LISTS[c.list as keyof typeof RED_LISTS], phrase: String(c.phrase).trim(), before_count: list.length } };
        }
    }
    throw new Drop("Unknown kind");
}

/** What the target looks like now, as the same kind of hash `buildProposal` stored. Null when the target is gone. */
export async function currentBase(ws: string, kind: ProposalKind, targetId: string | null): Promise<string | null | "gone"> {
    switch (kind) {
        case "sop_edit": {
            const r = (await queryOne(`SELECT content_hash FROM docs WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`, [ws, targetId])) as any;
            return r ? String(r.content_hash) : "gone";
        }
        case "playbook_rule_tweak": {
            const r = (await queryOne(`SELECT delay_minutes, cooldown_hours, actions_json FROM playbook_rules WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, targetId])) as any;
            return r ? ruleHash(r) : "gone";
        }
        case "template_edit": {
            const r = (await queryOne(`SELECT message, current_version FROM message_templates WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, targetId])) as any;
            return r ? templateHash(r) : "gone";
        }
        case "profile_red_line": return String((await loadProfile(realDb, ws)).revision);
        default: return null;
    }
}
