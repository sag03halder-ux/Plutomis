/**
 * Agent tools for playbooks (migration 70). Playbooks only PROPOSE: they never send, book, start or stop anything, so these tools cannot either.
 *   list_playbooks         T0 read: the playbooks with their status, rule count and how many suggestions wait.
 *   get_playbook           T0 read: one playbook with every rule explained in plain words.
 *   list_playbook_actions  T0 read: the suggested next steps that wait (or were decided), with the same hidden-person rules as the person in the chat.
 *   propose_playbook       creates a DRAFT playbook from a description (rules or a library template). It cannot switch it on, cannot set autonomy above "suggest",
 *                          cannot name ids, recipients or prices, and its rules wait for review: a person accepts, edits or dismisses each one on the Playbooks screen.
 * Rule texts and subjects can come from SOP documents and CRM records, so they come back inside an untrusted_data block.
 */
import { z } from "zod";
import { PLAYBOOK_TEMPLATES } from "../../../lib/playbook-templates.js";
import { PLAYBOOK_LIMITS, TRIGGERS, ruleInputSchema, type RuleInput } from "../../../lib/playbooks.js";
import { sanitizeAction } from "../../../lib/playbook-compile.js";
import { PlaybookError, type PbCtx } from "../../playbooks/common.js";
import { listActions } from "../../playbooks/actions.service.js";
import { createPlaybookFromInput, getPlaybook, listPlaybooks, loadPlaybookRow, deletePlaybook } from "../../playbooks/store.service.js";
import { enableTemplate } from "../../playbooks/templates.service.js";
import { ToolRefused, asNotFound, clip, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const pctx = (c: SuiteCtx): PbCtx => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });
const HREF = "/settings?tab=playbooks";
const id = z.string().min(1).max(64);

async function pb<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (err instanceof PlaybookError) {
            if (err.status === 404) throw asNotFound(err);
            throw new ToolRefused(err.violations?.length ? err.violations.slice(0, 2).map((v) => `${v.field}: ${v.message}`).join("; ") : err.message, err.code);
        }
        throw err;
    }
}

const LIST = z.object({ status: z.enum(["on", "off", "draft", "all"]).optional() }).strict();
export const listPlaybooksTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "list_playbooks", title: "Playbooks", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the workspace's playbooks (rules that propose next steps after events such as a booked meeting, a no-show or a stalled deal): status, number of rules, last time one ran and how many suggestions wait. Playbooks only propose; nothing is sent by them.",
    schema: LIST,
    async run(a, ctx) {
        const all = await pb(() => listPlaybooks(pctx(ctx)));
        const rows = all.filter((p) => !a.status || a.status === "all" || p.status === a.status);
        return { result: { ok: true, count: rows.length, href: HREF, ...untrusted({ playbooks: rows.slice(0, 30).map((p) => ({ id: p.id, name: clip(p.name, 100), status: p.status, source: p.source, rules: p.rule_count, needs_review: p.needs_review, sop_changed: p.sop_changed, waiting: p.waiting, last_triggered_at: p.last_triggered_at })) }) } };
    },
};

const GET = z.object({ playbook_id: id }).strict();
export const getPlaybookTool: SuiteTool<z.infer<typeof GET>> = {
    name: "get_playbook", title: "Playbook", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read one playbook with every rule in plain words: when it runs, the conditions, the steps it proposes, who approves, the cooldown and the delay. It cannot change the playbook.",
    schema: GET,
    async run(a, ctx) {
        const p = await pb(() => getPlaybook(pctx(ctx), a.playbook_id));
        return {
            result: {
                ok: true, id: p.id, name: clip(p.name, 100), status: p.status, source: p.source, scope: p.scope.type, href: `${HREF}&view=edit&id=${p.id}`,
                ...untrusted({ rules: (p.rules ?? []).map((r) => ({ id: r.id, title: clip(r.title, 100), when: r.trigger_label, timing: r.delay_text, conditions: r.conditions_text, steps: r.actions_text.map((t) => clip(t, 200)), approval: r.who_approves, autonomy: r.autonomy, cooldown_hours: r.cooldown_hours, review_state: r.review_state, from_sop: r.source ? { doc: clip(r.source.doc_title, 80), quote: clip(r.source.quote, 160), changed_since: r.sop_changed } : null })) }),
            },
        };
    },
};

const ACTIONS = z.object({ status: z.enum(["waiting", "done", "all"]).optional(), lead_id: id.optional(), deal_id: id.optional(), limit: z.number().int().min(1).max(30).optional() }).strict();
export const listPlaybookActionsTool: SuiteTool<z.infer<typeof ACTIONS>> = {
    name: "list_playbook_actions", title: "Suggested next steps", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the next steps playbooks suggested (tasks, message drafts, CRM changes, quotes, next meetings), by default the ones waiting for approval, newest first. You cannot approve, skip or run them: a person does that in the Playbooks inbox.",
    schema: ACTIONS,
    async run(a, ctx) {
        const out = await pb(() => listActions(pctx(ctx), { status: a.status ?? "waiting", lead_id: a.lead_id, deal_id: a.deal_id, limit: a.limit ?? 15 }));
        return {
            result: {
                ok: true, total: out.total, href: `${HREF}&view=inbox`,
                ...untrusted({ actions: out.actions.map((x) => ({ id: x.id, kind: x.label, title: clip(x.title, 140), status: x.status, playbook: clip(x.playbook_name, 80), rule: clip(x.rule_title ?? "", 80), about: clip(x.subject.lead_name ?? x.subject.person_name ?? x.subject.deal_title ?? "", 80), needs_check: x.flags.some((f) => f.severity === "check"), created_at: x.created_at })) }),
            },
        };
    },
};

const KINDS = ["create_task", "followup_message_draft", "crm_update", "next_meeting_proposal", "create_quote_doc"] as const;
const CONDITIONS = z.object({
    has_meeting_notes: z.boolean().optional(), value_min: z.number().min(0).max(1_000_000_000).optional(), value_max: z.number().min(0).max(1_000_000_000).optional(),
    hours_since_last_touch_min: z.number().int().min(0).max(PLAYBOOK_LIMITS.hours_since_touch_max).optional(), hours_since_last_touch_max: z.number().int().min(0).max(PLAYBOOK_LIMITS.hours_since_touch_max).optional(),
}).strict();
const STEP = z.object({
    kind: z.enum(KINDS), op: z.enum(["note", "stage", "next_step_date"]).optional().describe("For crm_update only"),
    title: z.string().max(160).optional().describe("create_task"), description: z.string().max(600).optional().describe("create_task"), due_in_days: z.number().int().min(0).max(60).optional().describe("create_task"),
    subject: z.string().max(150).optional().describe("followup_message_draft"), body: z.string().max(1500).optional().describe("followup_message_draft: the message text, as the salesperson"),
    note: z.string().max(600).optional().describe("crm_update note"), stage_name: z.string().max(80).optional().describe("crm_update stage: the name of an open stage"), in_days: z.number().int().min(1).max(365).optional().describe("crm_update next_step_date"),
    purpose: z.string().max(200).optional().describe("next_meeting_proposal"), scope_note: z.string().max(600).optional().describe("create_quote_doc"),
}).strict();
const RULE = z.object({
    title: z.string().min(1).max(PLAYBOOK_LIMITS.title), trigger: z.enum(TRIGGERS.filter((t) => t !== "brain_check_high") as [string, ...string[]]),
    delay_minutes: z.number().int().min(0).max(PLAYBOOK_LIMITS.delay_minutes.max).optional().describe("After the event (for meeting_reminder_due: before the start)"), conditions: CONDITIONS.optional(), actions: z.array(STEP).min(1).max(PLAYBOOK_LIMITS.actions_per_rule),
}).strict();
const PROPOSE = z.object({
    name: z.string().trim().min(1).max(PLAYBOOK_LIMITS.name), description: z.string().max(PLAYBOOK_LIMITS.description).optional(),
    from_template: z.enum(PLAYBOOK_TEMPLATES.map((t) => t.key) as [string, ...string[]]).optional().describe("Start from a library template instead of writing rules"),
    rules: z.array(RULE).max(8).optional(),
}).strict();

function toRule(r: z.infer<typeof RULE>): RuleInput | null {
    const actions = r.actions.map((s) => sanitizeAction(s)).filter((x): x is NonNullable<ReturnType<typeof sanitizeAction>> => x !== null);
    if (actions.length === 0) return null;
    const p = ruleInputSchema.safeParse({ title: r.title, trigger: r.trigger, conditions: r.conditions ?? {}, actions, autonomy: "suggest", delay_minutes: r.delay_minutes ?? (r.trigger === "meeting_reminder_due" ? 120 : 0), enabled: true });
    return p.success ? p.data : null;
}

export const proposePlaybookTool: SuiteTool<z.infer<typeof PROPOSE>> = {
    name: "propose_playbook", title: "Playbook drafted", tier: "T1", effect: "internal_write", minRole: "admin",
    description: "Create a DRAFT playbook: rules that propose next steps (a task, a message draft, a CRM note, a quote draft, a next meeting) after an event. Describe it with rules, or start from a library template. You cannot switch it on, cannot let it act by itself, and cannot name people, ids, addresses or prices: it only proposes, and a person reviews every rule and switches it on on the Playbooks screen. Tell them it is waiting for review.",
    schema: PROPOSE,
    async run(a, ctx) {
        const c = pctx(ctx);
        if (a.from_template && a.rules?.length) throw new ToolRefused("Use either a library template or your own rules, not both.", "invalid_request");
        let playbook;
        if (a.from_template) {
            playbook = await pb(() => enableTemplate(c, a.from_template!, a.name));
        } else {
            const rules = (a.rules ?? []).map(toRule).filter((r): r is RuleInput => r !== null);
            if (!rules.length) throw new ToolRefused("None of the rules could be made. Each needs a trigger and at least one step with its text.", "invalid_request");
            playbook = await pb(() => createPlaybookFromInput(c, { name: a.name, description: a.description ?? null, scope: { type: "workspace" }, rules }, { source: "manual", ai_created: true, review: true }));
        }
        return {
            result: { ok: true, status: "draft_waiting_for_review", playbook_id: playbook.id, rules: playbook.rule_count, href: `${HREF}&view=edit&id=${playbook.id}`, note: "It is a draft and it is off. A person reviews each rule and switches it on." },
            action: { summary: `Draft playbook "${clip(playbook.name, 80)}" (${playbook.rule_count} rule${playbook.rule_count === 1 ? "" : "s"}, off)`, entity: null, openUrl: `${HREF}&view=edit&id=${playbook.id}`, undo: { type: "playbook_delete", playbook_id: playbook.id, expect_revision: playbook.revision }, details: [{ label: "Status", value: "Draft, off" }] },
        };
    },
};

/** Undo of a drafted playbook: removed only while it is still an untouched draft. */
export async function undoPlaybookDelete(ctx: SuiteCtx, p: Record<string, any>) {
    const c = pctx(ctx);
    let row;
    try {
        row = await loadPlaybookRow(c.workspaceId, String(p.playbook_id));
    } catch {
        return;
    }
    if (row.status !== "draft" || Number(row.revision) !== Number(p.expect_revision)) throw new ToolRefused("That playbook was changed after the agent made it, so it was not removed. Delete it by hand if you want it gone.", "changed_since");
    await deletePlaybook(c, String(p.playbook_id));
}

export const PLAYBOOK_TOOLS: SuiteTool<any>[] = [listPlaybooksTool, getPlaybookTool, proposePlaybookTool, listPlaybookActionsTool];
export const PLAYBOOK_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Record<string, any>) => Promise<void>> = { playbook_delete: undoPlaybookDelete };
