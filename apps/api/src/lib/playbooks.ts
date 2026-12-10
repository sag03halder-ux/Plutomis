/**
 * Playbooks: the pure parts (migration 70). A playbook is a set of rules "when X happens, propose Y" that the user can see and edit. A rule PROPOSES:
 * tasks, drafts, CRM changes, a quote document, a next-meeting proposal, a document suggestion, a memory. It never sends a message or a connection
 * request, never books without a confirmed email and a human click, never starts or stops a campaign and never touches a limit.
 *
 *   triggers     a closed list of events the app already produces
 *   conditions   a small typed whitelist (strict zod, max sizes): ids are checked for shape here and for the workspace by the service; there is no raw SQL
 *   actions      seven kinds; text fields are templates whose {{variables}} come from a whitelist and are filled from records, never from message text
 *   autonomy     off | suggest (default) | act_with_undo, and act_with_undo only ever applies to internal kinds (a task, a CRM note, a CRM field)
 *   fingerprint  rule + entity + trigger instance: the same event delivered ten times gives one run
 *
 * No database and no network in this file.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

// ---------------------------------------------------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------------------------------------------------

export const TRIGGERS = [
    "lead_replied", "lead_interested", "meeting_booked", "meeting_reminder_due", "meeting_held_positive", "meeting_held_negative", "meeting_no_show",
    "quote_created", "deal_stage_changed", "deal_stalled", "deal_won", "deal_lost", "brain_check_high",
] as const;
export type Trigger = (typeof TRIGGERS)[number];
export type TriggerEntity = "lead" | "booking" | "deal" | "workspace";

export const TRIGGER_INFO: Record<Trigger, { label: string; when: string; entity: TriggerEntity; cooldown_hours: number; delay_label: string }> = {
    lead_replied: { label: "A lead replied", when: "Runs when someone you contacted answers on LinkedIn or by email.", entity: "lead", cooldown_hours: 24, delay_label: "after the reply" },
    lead_interested: { label: "A lead is interested", when: "Runs when a reply is marked qualified, by the reply bot or by a person.", entity: "lead", cooldown_hours: 72, delay_label: "after it is marked" },
    meeting_booked: { label: "A meeting is booked", when: "Runs when a meeting with a lead is confirmed in your calendar.", entity: "booking", cooldown_hours: 24, delay_label: "after it is booked" },
    meeting_reminder_due: { label: "A meeting is coming up", when: "Runs shortly before a confirmed meeting starts. The delay is how long BEFORE the start it runs.", entity: "booking", cooldown_hours: 24, delay_label: "before the start" },
    meeting_held_positive: { label: "A meeting went well", when: "Runs when a meeting was held and the call notes or you say it went well.", entity: "booking", cooldown_hours: 24, delay_label: "after it is held" },
    meeting_held_negative: { label: "A meeting went badly or not now", when: "Runs when a meeting was held and the call notes or you say it did not move forward.", entity: "booking", cooldown_hours: 24, delay_label: "after it is held" },
    meeting_no_show: { label: "Nobody showed up", when: "Runs when a meeting is marked as a no-show, or the call notes say nobody came.", entity: "booking", cooldown_hours: 24, delay_label: "after the no-show" },
    quote_created: { label: "A quote was created", when: "Runs when a quote document is made from a meeting or a playbook.", entity: "deal", cooldown_hours: 24, delay_label: "after it is made" },
    deal_stage_changed: { label: "A deal changed stage", when: "Runs when a deal moves to another stage.", entity: "deal", cooldown_hours: 1, delay_label: "after the move" },
    deal_stalled: { label: "A deal went quiet", when: "Runs once a day for open deals with no activity for the number of days you set.", entity: "deal", cooldown_hours: 24 * 14, delay_label: "after it is found" },
    deal_won: { label: "A deal was won", when: "Runs when a deal moves to a won stage.", entity: "deal", cooldown_hours: 24, delay_label: "after it is won" },
    deal_lost: { label: "A deal was lost", when: "Runs when a deal moves to a lost stage.", entity: "deal", cooldown_hours: 24, delay_label: "after it is lost" },
    brain_check_high: { label: "A high priority Brain check finding", when: "Runs when the Brain check opens a new high priority finding.", entity: "workspace", cooldown_hours: 24, delay_label: "after it is found" },
};
export const isTrigger = (v: unknown): v is Trigger => typeof v === "string" && (TRIGGERS as readonly string[]).includes(v);

// ---------------------------------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------------------------------

export const PLAYBOOK_LIMITS = {
    playbooks: 20, rules: 12, actions_per_rule: 6, name: 120, description: 600, title: 120, id_list: 10,
    cooldown_hours: { min: 0, max: 24 * 90 }, weekly_cap: { min: 1, max: 50 }, delay_minutes: { min: 0, max: 60 * 24 * 30 }, reminder_minutes: { min: 5, max: 60 * 48 },
    daily_cap: { min: 1, max: 500, default: 50 }, proposal_ttl_days: 14, hours_since_touch_max: 24 * 365,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Template variables: whitelist, filled from records only
// ---------------------------------------------------------------------------------------------------------------------

export const TEMPLATE_VARS = ["first_name", "full_name", "company", "deal_title", "meeting_type", "meeting_date", "meeting_time", "owner_first_name", "stage_name", "days_silent"] as const;
export type TemplateVar = (typeof TEMPLATE_VARS)[number];
export const VAR_LABELS: Record<TemplateVar, string> = {
    first_name: "First name", full_name: "Full name", company: "Company", deal_title: "Deal title", meeting_type: "Meeting type", meeting_date: "Meeting date", meeting_time: "Meeting time",
    owner_first_name: "Your first name", stage_name: "Deal stage", days_silent: "Days without activity",
};

const VAR_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Names written as {{name}} in a text, in order, with unknown ones included so a check can name them. */
export const varsIn = (text: string): string[] => [...String(text ?? "").matchAll(VAR_RE)].map((m) => m[1]!.toLowerCase());
export const unknownVars = (text: string): string[] => [...new Set(varsIn(text).filter((v) => !(TEMPLATE_VARS as readonly string[]).includes(v)))];
/** A stray brace pair left after variables are removed means a malformed placeholder. */
const malformed = (text: string) => /\{\{|\}\}/.test(String(text ?? "").replace(VAR_RE, ""));

/** A value from a record, made safe to sit inside a message: no control characters, no braces, no links or addresses, one line, short. */
export function cleanVar(v: unknown, max = 80): string {
    return String(v ?? "")
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
        .replace(/[{}<>]/g, "")
        .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
        .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}

/** One pass, no recursion: a value that itself looks like {{x}} is not expanded again (the braces are stripped above anyway). */
export function renderTemplate(text: string, vars: Partial<Record<TemplateVar, string>>): { text: string; missing: TemplateVar[] } {
    const missing = new Set<TemplateVar>();
    const out = String(text ?? "").replace(VAR_RE, (_m, name: string) => {
        const key = name.toLowerCase() as TemplateVar;
        if (!(TEMPLATE_VARS as readonly string[]).includes(key)) return "";
        const v = vars[key];
        if (v === undefined || v === null || String(v).trim() === "") {
            missing.add(key);
            return "";
        }
        return cleanVar(v);
    });
    return { text: out.replace(/[ \t]{2,}/g, " ").replace(/ +([,.!?;:])/g, "$1").replace(/\n{3,}/g, "\n\n").trim(), missing: [...missing] };
}

const tpl = (max: number) =>
    z
        .string()
        .trim()
        .min(1)
        .max(max)
        .superRefine((s, ctx) => {
            const bad = unknownVars(s);
            if (bad.length) ctx.addIssue({ code: "custom", message: `Unknown placeholder: ${bad.slice(0, 3).map((b) => `{{${b}}}`).join(", ")}. Allowed: ${TEMPLATE_VARS.map((v) => `{{${v}}}`).join(", ")}` });
            else if (malformed(s)) ctx.addIssue({ code: "custom", message: "A placeholder is not closed. Write it like {{first_name}}" });
        });

// ---------------------------------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------------------------------

export const ACTION_KINDS = ["create_task", "followup_message_draft", "crm_update", "next_meeting_proposal", "create_quote_doc", "sop_suggestion", "memory_proposal"] as const;
export type PlaybookActionKind = (typeof ACTION_KINDS)[number];
export const isActionKind = (v: unknown): v is PlaybookActionKind => typeof v === "string" && (ACTION_KINDS as readonly string[]).includes(v);

export const ACTION_LABELS: Record<PlaybookActionKind, string> = {
    create_task: "Create a task", followup_message_draft: "Draft a message", crm_update: "Update the CRM", next_meeting_proposal: "Propose the next meeting",
    create_quote_doc: "Draft a quote", sop_suggestion: "Suggest a change to an SOP", memory_proposal: "Propose a memory",
};

const id = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, "That does not look like an id");
const label = (max: number) => z.string().trim().min(1).max(max).refine((s) => !/[\u0000-\u001f<>{}]/.test(s), "No control characters, braces or angle brackets");

const createTask = z.object({
    kind: z.literal("create_task"), title: tpl(160), description: tpl(600).optional(), due_in_days: z.number().int().min(0).max(60).default(2), priority: z.enum(["none", "low", "medium", "high"]).optional(),
}).strict();
const followup = z.object({
    kind: z.literal("followup_message_draft"), subject: tpl(150).optional(), body: tpl(1500), style: z.enum(["template", "voice"]).default("voice"),
}).strict();
const crmNote = z.object({ kind: z.literal("crm_update"), op: z.literal("note"), note: tpl(600) }).strict();
const crmField = z.object({ kind: z.literal("crm_update"), op: z.literal("field"), field_label: label(80), value: tpl(200) }).strict();
const crmStage = z.object({ kind: z.literal("crm_update"), op: z.literal("stage"), stage_name: label(80) }).strict();
const crmNext = z.object({ kind: z.literal("crm_update"), op: z.literal("next_step_date"), in_days: z.number().int().min(1).max(365) }).strict();
const nextMeeting = z.object({ kind: z.literal("next_meeting_proposal"), purpose: tpl(200).optional(), when_text: label(100).optional() }).strict();
const quote = z.object({ kind: z.literal("create_quote_doc"), item_titles: z.array(label(120)).max(10).default([]), scope_note: tpl(600).optional() }).strict();
const sop = z.object({ kind: z.literal("sop_suggestion"), proposed_markdown: tpl(3000), rationale: tpl(300), doc_id: id.optional() }).strict();
const memory = z.object({ kind: z.literal("memory_proposal"), title: tpl(120), body: tpl(500) }).strict();

const actionUnion = z.union([createTask, followup, crmNote, crmField, crmStage, crmNext, nextMeeting, quote, sop, memory]);
export type RuleAction = z.infer<typeof actionUnion>;

const BY_KIND: Record<string, z.ZodTypeAny> = { create_task: createTask, followup_message_draft: followup, next_meeting_proposal: nextMeeting, create_quote_doc: quote, sop_suggestion: sop, memory_proposal: memory };
const BY_CRM_OP: Record<string, z.ZodTypeAny> = { note: crmNote, field: crmField, stage: crmStage, next_step_date: crmNext };
/** One action: picks the schema of its kind (and CRM op) so a mistake is reported on the right field instead of "Invalid input". */
export const actionSchema: z.ZodType<RuleAction, z.ZodTypeDef, unknown> = z.custom<unknown>((v) => v !== null && typeof v === "object" && !Array.isArray(v), "An action must be an object").transform((raw, ctx) => {
    const o = raw as Record<string, unknown>;
    const schema = o.kind === "crm_update" ? BY_CRM_OP[String(o.op)] : BY_KIND[String(o.kind)];
    if (!schema) {
        ctx.addIssue({ code: "custom", path: o.kind === "crm_update" ? ["op"] : ["kind"], message: o.kind === "crm_update" ? "A CRM update is a note, a field, a stage or a next step date" : `Unknown action. Choose one of: ${ACTION_KINDS.join(", ")}` });
        return z.NEVER;
    }
    const r = schema.safeParse(raw);
    if (!r.success) {
        for (const i of r.error.issues) ctx.addIssue({ ...i, code: "custom", message: i.message, path: i.path });
        return z.NEVER;
    }
    return r.data as RuleAction;
});

/** The executor kind of meeting notes (services/meeting-notes/actions/executors.ts) that carries each playbook action out. */
export const EXECUTOR_KIND = {
    create_task: "task", followup_message_draft: "followup_message", crm_update: "crm_update", next_meeting_proposal: "next_meeting", create_quote_doc: "quotation", sop_suggestion: "sop_update", memory_proposal: "memory",
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Autonomy: the one place that decides what may happen without a click
// ---------------------------------------------------------------------------------------------------------------------

export const AUTONOMY = ["off", "suggest", "act_with_undo"] as const;
export type Autonomy = (typeof AUTONOMY)[number];

/**
 * Only internal work may run by itself, and only with an undo: a task, a CRM note, a CRM field. A message, a quote, a booking, a stage move, a date, an
 * SOP change and a memory are ALWAYS proposals. (A test walks every action kind through this function.)
 */
export function canActAlone(kind: PlaybookActionKind, op?: string | null): boolean {
    return kind === "create_task" || (kind === "crm_update" && (op === "note" || op === "field"));
}
/** What a rule's autonomy means for one of its actions. */
export function effectiveAutonomy(requested: Autonomy, kind: PlaybookActionKind, op?: string | null): "suggest" | "act_with_undo" {
    return requested === "act_with_undo" && canActAlone(kind, op) ? "act_with_undo" : "suggest";
}
/** Actions that need a person at the end whatever the rule says. */
export const ALWAYS_APPROVED: readonly PlaybookActionKind[] = ["followup_message_draft", "next_meeting_proposal", "create_quote_doc", "sop_suggestion", "memory_proposal"];

// ---------------------------------------------------------------------------------------------------------------------
// Conditions: a typed whitelist, evaluated in code against facts read from records
// ---------------------------------------------------------------------------------------------------------------------

export const CONDITION_SOURCES = ["campaign", "lead_sheet", "manual", "booking_page", "bot", "link_only"] as const;
const idList = z.array(id).min(1).max(PLAYBOOK_LIMITS.id_list);
export const conditionsSchema = z
    .object({
        segment_ids: idList.optional(),
        campaign_ids: idList.optional(),
        deal_stage_ids: idList.optional(),
        value_min: z.number().min(0).max(1_000_000_000).optional(),
        value_max: z.number().min(0).max(1_000_000_000).optional(),
        sources: z.array(z.enum(CONDITION_SOURCES)).min(1).max(CONDITION_SOURCES.length).optional(),
        has_meeting_notes: z.boolean().optional(),
        hours_since_last_touch_min: z.number().int().min(0).max(PLAYBOOK_LIMITS.hours_since_touch_max).optional(),
        hours_since_last_touch_max: z.number().int().min(0).max(PLAYBOOK_LIMITS.hours_since_touch_max).optional(),
        owner_user_ids: idList.optional(),
    })
    .strict()
    .superRefine((c, ctx) => {
        if (c.value_min !== undefined && c.value_max !== undefined && c.value_min > c.value_max) ctx.addIssue({ code: "custom", path: ["value_max"], message: "The highest value must not be below the lowest" });
        if (c.hours_since_last_touch_min !== undefined && c.hours_since_last_touch_max !== undefined && c.hours_since_last_touch_min > c.hours_since_last_touch_max)
            ctx.addIssue({ code: "custom", path: ["hours_since_last_touch_max"], message: "The longest wait must not be below the shortest" });
    });
export type Conditions = z.infer<typeof conditionsSchema>;

export type PlaybookFacts = {
    segmentId: string | null; campaignId: string | null; dealStageId: string | null; dealValue: number | null; source: string | null;
    hasMeetingNotes: boolean; hoursSinceLastTouch: number | null; ownerUserId: string | null;
};
export const CONDITION_KEYS = Object.keys(conditionsSchema._def.schema.shape) as (keyof Conditions)[];
/** Which facts a conditions object needs, so the service reads only those. */
export function neededFacts(c: Conditions): (keyof PlaybookFacts)[] {
    const out = new Set<keyof PlaybookFacts>();
    if (c.segment_ids) out.add("segmentId");
    if (c.campaign_ids) out.add("campaignId");
    if (c.deal_stage_ids) out.add("dealStageId");
    if (c.value_min !== undefined || c.value_max !== undefined) out.add("dealValue");
    if (c.sources) out.add("source");
    if (c.has_meeting_notes !== undefined) out.add("hasMeetingNotes");
    if (c.hours_since_last_touch_min !== undefined || c.hours_since_last_touch_max !== undefined) out.add("hoursSinceLastTouch");
    if (c.owner_user_ids) out.add("ownerUserId");
    return [...out];
}

/** Every listed condition must hold; a fact that is unknown never satisfies one (fail closed). Returns the labels of those that did not. */
export function evaluateConditions(c: Conditions, f: PlaybookFacts): { ok: boolean; failed: string[] } {
    const failed: string[] = [];
    if (c.segment_ids && !(f.segmentId && c.segment_ids.includes(f.segmentId))) failed.push("segment");
    if (c.campaign_ids && !(f.campaignId && c.campaign_ids.includes(f.campaignId))) failed.push("campaign");
    if (c.deal_stage_ids && !(f.dealStageId && c.deal_stage_ids.includes(f.dealStageId))) failed.push("deal stage");
    if (c.value_min !== undefined && !(f.dealValue !== null && f.dealValue >= c.value_min)) failed.push("value");
    if (c.value_max !== undefined && !(f.dealValue !== null && f.dealValue <= c.value_max)) failed.push("value");
    if (c.sources && !(f.source && (c.sources as readonly string[]).includes(f.source))) failed.push("source");
    if (c.has_meeting_notes !== undefined && f.hasMeetingNotes !== c.has_meeting_notes) failed.push("meeting notes");
    if (c.hours_since_last_touch_min !== undefined && !(f.hoursSinceLastTouch !== null && f.hoursSinceLastTouch >= c.hours_since_last_touch_min)) failed.push("time since last touch");
    if (c.hours_since_last_touch_max !== undefined && !(f.hoursSinceLastTouch !== null && f.hoursSinceLastTouch <= c.hours_since_last_touch_max)) failed.push("time since last touch");
    if (c.owner_user_ids && !(f.ownerUserId && c.owner_user_ids.includes(f.ownerUserId))) failed.push("owner");
    return { ok: failed.length === 0, failed: [...new Set(failed)] };
}

/** Parses stored or posted conditions; anything that is not in the whitelist is an error, never ignored. */
export function compileConditions(raw: unknown): { ok: true; conditions: Conditions } | { ok: false; errors: { field: string; message: string }[] } {
    const r = conditionsSchema.safeParse(raw ?? {});
    if (r.success) return { ok: true, conditions: r.data };
    return { ok: false, errors: r.error.issues.slice(0, 5).map((i) => ({ field: ["conditions", ...i.path].join("."), message: i.message })) };
}

export type ConditionNames = { segments?: Record<string, string>; campaigns?: Record<string, string>; stages?: Record<string, string>; users?: Record<string, string> };
const list = (ids: string[], names?: Record<string, string>) => ids.map((i) => names?.[i] ?? "one you removed").join(", ");
/** The conditions in plain words, one phrase each. */
export function describeConditions(c: Conditions, n: ConditionNames = {}): string[] {
    const out: string[] = [];
    if (c.segment_ids) out.push(`the lead fits ${list(c.segment_ids, n.segments)}`);
    if (c.campaign_ids) out.push(`it is in the campaign ${list(c.campaign_ids, n.campaigns)}`);
    if (c.deal_stage_ids) out.push(`the deal is in ${list(c.deal_stage_ids, n.stages)}`);
    if (c.value_min !== undefined && c.value_max !== undefined) out.push(`the deal is worth ${c.value_min} to ${c.value_max}`);
    else if (c.value_min !== undefined) out.push(`the deal is worth at least ${c.value_min}`);
    else if (c.value_max !== undefined) out.push(`the deal is worth at most ${c.value_max}`);
    if (c.sources) out.push(`it came from ${c.sources.map((s) => s.replace(/_/g, " ")).join(" or ")}`);
    if (c.has_meeting_notes !== undefined) out.push(c.has_meeting_notes ? "there are call notes" : "there are no call notes");
    const days = (h: number) => (h % 24 === 0 && h >= 24 ? `${h / 24} day${h === 24 ? "" : "s"}` : `${h} hour${h === 1 ? "" : "s"}`);
    if (c.hours_since_last_touch_min !== undefined) out.push(`nobody touched it for ${days(c.hours_since_last_touch_min)} or more`);
    if (c.hours_since_last_touch_max !== undefined) out.push(`someone touched it in the last ${days(c.hours_since_last_touch_max)}`);
    if (c.owner_user_ids) out.push(`it belongs to ${list(c.owner_user_ids, n.users)}`);
    return out;
}

/** A text with its {{placeholders}} shown as [Label], for reading. */
const readable = (t: string) => String(t ?? "").replace(VAR_RE, (_m, n: string) => `[${VAR_LABELS[String(n).toLowerCase() as TemplateVar] ?? n}]`);

export function describeAction(a: RuleAction): string {
    switch (a.kind) {
        case "create_task": return `Create the task "${readable(a.title)}"${a.due_in_days ? `, due in ${a.due_in_days} day${a.due_in_days === 1 ? "" : "s"}` : ", due today"}`;
        case "followup_message_draft": return `Draft a message${a.subject ? ` "${readable(a.subject)}"` : ""} for you to review (never sent by itself)`;
        case "crm_update":
            if (a.op === "note") return "Add a note to the deal or person";
            if (a.op === "field") return `Set the field ${a.field_label}`;
            if (a.op === "stage") return `Move the deal to ${a.stage_name}`;
            return `Set the next step date ${a.in_days} day${a.in_days === 1 ? "" : "s"} ahead`;
        case "next_meeting_proposal": return "Offer times or a booking link for the next meeting";
        case "create_quote_doc": return "Draft a quote document from your quote template, with quotable prices only";
        case "sop_suggestion": return "Suggest an addition to an SOP, with a visible diff";
        case "memory_proposal": return `Propose remembering "${readable(a.title)}"`;
    }
}

export function describeAutonomy(a: Autonomy, actions: RuleAction[]): string {
    if (a === "off") return "Off: nothing is proposed.";
    if (a === "suggest") return "Suggest: each step waits in your inbox until you approve it.";
    const auto = actions.filter((x) => canActAlone(x.kind, (x as any).op));
    const rest = actions.length - auto.length;
    return `Act with undo: ${auto.length ? "tasks, CRM notes and fields are done by themselves and can be undone" : "nothing in this rule can run by itself"}${rest > 0 ? `; ${rest} other step${rest === 1 ? "" : "s"} still wait${rest === 1 ? "s" : ""} for you` : ""}.`;
}

export function describeDelay(trigger: Trigger, minutes: number): string {
    if (trigger === "meeting_reminder_due") return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"} before it starts` : `${minutes} minutes before it starts`;
    if (minutes === 0) return "right away";
    if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"} ${TRIGGER_INFO[trigger].delay_label}`;
    if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"} ${TRIGGER_INFO[trigger].delay_label}`;
    return `${minutes} minutes ${TRIGGER_INFO[trigger].delay_label}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------------------------------

export const ruleInputSchema = z
    .object({
        title: z.string().trim().min(1).max(PLAYBOOK_LIMITS.title),
        trigger: z.enum(TRIGGERS),
        conditions: conditionsSchema.default({}),
        actions: z.array(actionSchema).min(1).max(PLAYBOOK_LIMITS.actions_per_rule),
        autonomy: z.enum(AUTONOMY).default("suggest"),
        cooldown_hours: z.number().int().min(PLAYBOOK_LIMITS.cooldown_hours.min).max(PLAYBOOK_LIMITS.cooldown_hours.max).optional(),
        max_per_lead_per_week: z.number().int().min(PLAYBOOK_LIMITS.weekly_cap.min).max(PLAYBOOK_LIMITS.weekly_cap.max).default(3),
        delay_minutes: z.number().int().min(PLAYBOOK_LIMITS.delay_minutes.min).max(PLAYBOOK_LIMITS.delay_minutes.max).default(0),
        enabled: z.boolean().default(true),
    })
    .strict()
    .superRefine((r, ctx) => {
        if (r.trigger === "meeting_reminder_due" && (r.delay_minutes < PLAYBOOK_LIMITS.reminder_minutes.min || r.delay_minutes > PLAYBOOK_LIMITS.reminder_minutes.max))
            ctx.addIssue({ code: "custom", path: ["delay_minutes"], message: `For a meeting reminder, choose how long before the start it runs: ${PLAYBOOK_LIMITS.reminder_minutes.min} minutes to 48 hours` });
        if (r.trigger === "deal_stalled" && r.conditions.hours_since_last_touch_min === undefined) ctx.addIssue({ code: "custom", path: ["conditions", "hours_since_last_touch_min"], message: "Say after how long without activity a deal counts as stalled" });
        const needsDeal = r.actions.some((a) => a.kind === "crm_update" && (a.op === "stage" || a.op === "next_step_date"));
        if (needsDeal && !(TRIGGER_INFO[r.trigger].entity === "deal" || TRIGGER_INFO[r.trigger].entity === "booking")) ctx.addIssue({ code: "custom", path: ["actions"], message: "Moving a stage or setting a date needs a trigger that is about a deal or a meeting" });
    });
export type RuleInput = z.infer<typeof ruleInputSchema>;

export const playbookInputSchema = z
    .object({
        name: z.string().trim().min(1).max(PLAYBOOK_LIMITS.name),
        description: z.string().trim().max(PLAYBOOK_LIMITS.description).nullish(),
        scope: z.object({ type: z.enum(["workspace", "segment", "campaign"]), id: id.optional() }).strict().default({ type: "workspace" }),
        rules: z.array(ruleInputSchema).max(PLAYBOOK_LIMITS.rules).optional(),
    })
    .strict()
    .superRefine((p, ctx) => {
        if (p.scope.type !== "workspace" && !p.scope.id) ctx.addIssue({ code: "custom", path: ["scope", "id"], message: "Choose which segment or campaign this playbook is for" });
        if (p.scope.type === "workspace" && p.scope.id) ctx.addIssue({ code: "custom", path: ["scope", "id"], message: "A workspace playbook has no segment or campaign" });
    });
export type PlaybookInput = z.infer<typeof playbookInputSchema>;

export const defaultCooldown = (t: Trigger) => TRIGGER_INFO[t].cooldown_hours;

// ---------------------------------------------------------------------------------------------------------------------
// Fingerprints and time windows
// ---------------------------------------------------------------------------------------------------------------------

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
/** rule + entity + trigger instance. The same event delivered again (a retry, a rescan, ten parallel jobs) maps to the same value. */
export const runFingerprint = (ruleId: string, entityId: string, trigger: Trigger, ref: string) => sha1(`${ruleId}|${entityId}|${trigger}|${ref}`);
export const actionDedupe = (kind: PlaybookActionKind, ...parts: (string | number | null | undefined)[]) => sha1(`${kind}|${parts.map((p) => String(p ?? "").toLowerCase().replace(/\s+/g, " ").trim()).join("|")}`);

/** Hour of day (0 to 23) in an IANA zone; falls back to UTC for an unknown zone. */
export function hourIn(ms: number, tz: string): number {
    try {
        const h = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: tz }).format(new Date(ms));
        return Number(h) % 24;
    } catch {
        return new Date(ms).getUTCHours();
    }
}
/** The quiet window runs from `start` to `end` hours of the day and may wrap past midnight (22 to 7). Equal values mean no window. */
export function inQuietWindow(ms: number, w: { start: number | null; end: number | null; tz: string }): boolean {
    if (w.start === null || w.end === null || w.start === w.end) return false;
    const h = hourIn(ms, w.tz);
    return w.start < w.end ? h >= w.start && h < w.end : h >= w.start || h < w.end;
}
/** The first moment at or after `ms` that is outside the quiet window (stepping by 10 minutes, at most 24 hours). */
export function endOfQuietWindow(ms: number, w: { start: number | null; end: number | null; tz: string }): number {
    if (!inQuietWindow(ms, w)) return ms;
    let t = ms;
    for (let i = 0; i < 24 * 6 + 1; i++) {
        t += 10 * 60_000;
        if (!inQuietWindow(t, w)) return t;
    }
    return t;
}

/** How a held meeting went, judged from what the call notes say. Null when there is nothing to judge by (a person can then say how it went). */
export function judgeHeldMeeting(n: { hasNote: boolean; nextSteps: number; theirCommitments: number; ourCommitments: number; risks: number; objections: number; suggestedOutcome: string | null }): "positive" | "negative" | null {
    if (!n.hasNote) return null;
    const forward = n.nextSteps + n.theirCommitments;
    if (forward > 0 && n.risks + n.objections <= forward + 1) return "positive";
    if (forward === 0 && n.risks + n.objections >= 2) return "negative";
    return null;
}

/** A text that was written by a model for a template: links and addresses are removed, braces kept only as allowed placeholders. */
export function cleanCompiledText(s: string): string {
    return String(s ?? "")
        .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
        .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
}
