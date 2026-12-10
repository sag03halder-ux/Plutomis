/**
 * Fix proposals (kind + payload) of the Brain Check findings and of the settings-sync suggestions. Nothing here runs by itself:
 *   previewFix  says exactly what would change (before and after), writes nothing
 *   applyFix    runs it through the SAME services the screens use, as the admin who pressed the button (their role and the services' own rules apply),
 *               writes one row in the agent action ledger (agent_actions) with an undo plan, and returns it
 * The payloads are built by the server from records and from verified SOP quotes: ids, prices and recipients never come from model text. A knowledge
 * item is always created switched off; a price may be quoted only when the SOP quote states it AND the person ticks the box.
 * Fixes never touch limits, caps, working hours, autonomy or anything of the limits registry. Undo handlers are registered in agent/suite/undo.ts.
 */
import { z } from "zod";
import { execute, queryOne } from "@plutomis/db";
import { FIX_KINDS, amountsStated, clip, fold, type FixKind, type FixSpec } from "../../lib/brain-check.js";
import { createItem, updateItem } from "../bot/knowledge.service.js";
import { getConfigRow, rowToSettings } from "../bot/config-store.js";
import { putWorkspaceConfig } from "../bot/config.service.js";
import { completeWorkspaceSettings } from "../../lib/bot-config.js";
import { loadMeetingType, updateMeetingType } from "../booking/meeting-types.service.js";
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { syncLegacyFromProfile } from "../business-profile/legacy-sync.js";
import { insertAction } from "../agent/suite/actions.service.js";
import { ToolRefused, type SuiteCtx } from "../agent/suite/kit.js";
import { BrainError, invalid, notFound, requireAdmin, type BrainCtx } from "./common.js";

const text = (max: number) => z.string().trim().min(1).max(max);
export const FIX_PAYLOADS = {
    knowledge_item_create: z.object({
        item_kind: z.enum(["faq", "objection", "pricing_item"]), title: text(500), body: z.string().trim().max(1500), amount_text: z.string().trim().max(120).nullish(),
        quote_allowed: z.boolean().optional(), quote_eligible: z.boolean().optional(), sop_quote: z.string().max(600).nullish(),
    }).strict(),
    pricing_item_update: z.object({ item_id: text(64), amount_text: text(120), sop_quote: text(600) }).strict(),
    pricing_stop_quoting: z.object({ item_id: text(64) }).strict(),
    bot_banned_topics_add: z.object({ topics: z.array(text(100)).min(1).max(10) }).strict(),
    bot_handoff_rule_add: z.object({ trigger: text(200) }).strict(),
    bot_disclosure_set: z.object({ mode: z.enum(["first_message", "off"]) }).strict(),
    meeting_type_assign_segment: z.object({ meeting_type_id: text(64), segment_id: text(64) }).strict(),
    content_sync: z.object({ parts: z.array(z.enum(["keywords", "icp", "voice"])).min(1).max(3) }).strict(),
} as const;

export const EDITS_SCHEMA = z.object({ title: text(500), body: text(1500), quote_allowed: z.boolean() }).partial().strict();
export type FixEdits = z.infer<typeof EDITS_SCHEMA>;

export type FixPreview = {
    kind: FixKind;
    title: string;
    details: { label: string; from: string | null; to: string }[];
    notes: string[];
    undoable: boolean;
    open_url: string;
    needs_text: boolean;
    can_quote: boolean;
};
export type FixResult = { summary: string; action_id: string; undoable: boolean; open_url: string; notes: string[] };

const botCtx = (c: BrainCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: c.role, log: c.log });
const sctx = (c: BrainCtx): SuiteCtx => ({ workspaceId: c.workspaceId, userId: c.userId, role: c.role, log: c.log });

export function parsePayload(spec: { kind: string; payload: unknown }): { kind: FixKind; payload: any } {
    if (!(FIX_KINDS as readonly string[]).includes(spec.kind)) throw invalid("kind", "That kind of fix is not supported");
    const p = (FIX_PAYLOADS as any)[spec.kind].safeParse(spec.payload);
    if (!p.success) throw invalid("payload", p.error.issues.slice(0, 2).map((i: any) => `${i.path.join(".") || "payload"}: ${i.message}`).join("; "));
    return { kind: spec.kind as FixKind, payload: p.data };
}

async function item(ws: string, id: string) {
    const r = (await queryOne(`SELECT id, kind, title, body, amount_text, quote_allowed FROM bot_knowledge_items WHERE id = ? AND workspace_id = ? AND scope = 'workspace' LIMIT 1`, [id, ws])) as any;
    if (!r) throw notFound("Knowledge item");
    return { id: String(r.id), kind: String(r.kind), title: String(r.title), body: String(r.body), amount_text: (r.amount_text as string | null) ?? null, quote_allowed: Number(r.quote_allowed) === 1 };
}

async function botSettings(ws: string) {
    const row = await getConfigRow(ws, { scope: "workspace", campaignId: null });
    return { row, settings: completeWorkspaceSettings(row ? rowToSettings(row) : null) };
}

const KIND_URL: Record<FixKind, string> = {
    knowledge_item_create: "/bot", pricing_item_update: "/bot", pricing_stop_quoting: "/bot", bot_banned_topics_add: "/bot", bot_handoff_rule_add: "/bot", bot_disclosure_set: "/bot",
    meeting_type_assign_segment: "/calendar?tab=settings", content_sync: "/content-automation/setup",
};
const BOT_DRAFT_NOTE = "This is saved to the bot's draft. Publish it from the Bot page when you are ready; until then the live bot is unchanged.";

export async function previewFix(ctx: BrainCtx, raw: FixSpec | { kind: string; payload: unknown }): Promise<FixPreview> {
    const { kind, payload: p } = parsePayload(raw);
    const base = { kind, notes: [] as string[], open_url: KIND_URL[kind], needs_text: false, can_quote: false };
    switch (kind) {
        case "knowledge_item_create": {
            const label = p.item_kind === "faq" ? "Question" : p.item_kind === "objection" ? "Objection" : "Price item";
            const details = [
                { label, from: null, to: p.title }, { label: p.item_kind === "faq" ? "Answer" : p.item_kind === "objection" ? "How to respond" : "What is included", from: null, to: p.body || "(you write it on the next step)" },
            ];
            if (p.amount_text) details.push({ label: "Price as the SOP writes it", from: null, to: p.amount_text });
            return { ...base, title: "Add to the bot's knowledge as a draft", details, notes: ["Created switched off: the bot does not use it until you turn it on in the Bot page.", ...(p.item_kind === "pricing_item" ? ["The bot may quote the price only if you allow it below, and only when the SOP states it."] : [])], undoable: true, needs_text: !p.body, can_quote: p.item_kind === "pricing_item" && !!p.amount_text && !!p.quote_eligible };
        }
        case "pricing_item_update": {
            const it = await item(ctx.workspaceId, p.item_id);
            return { ...base, title: `Update the price of ${clip(it.title, 60)}`, details: [{ label: "Amount", from: it.amount_text, to: p.amount_text }, { label: "SOP says", from: null, to: p.sop_quote }], undoable: true };
        }
        case "pricing_stop_quoting": {
            const it = await item(ctx.workspaceId, p.item_id);
            return { ...base, title: `Stop the bot quoting ${clip(it.title, 60)}`, details: [{ label: "Bot may quote the price", from: it.quote_allowed ? "yes" : "no", to: "no" }], undoable: true, notes: ["The bot will then hand price questions to a person until the amount is corrected."] };
        }
        case "bot_banned_topics_add": {
            const { settings } = await botSettings(ctx.workspaceId);
            return { ...base, title: "Add topics the bot must not discuss", details: [{ label: "Banned topics", from: (settings.banned_topics ?? []).join(", ") || "(none)", to: [...(settings.banned_topics ?? []), ...p.topics].join(", ") }], notes: [BOT_DRAFT_NOTE], undoable: true };
        }
        case "bot_handoff_rule_add": {
            const { settings } = await botSettings(ctx.workspaceId);
            return { ...base, title: "Add a handoff rule", details: [{ label: "Hand over to a person when", from: `${(settings.handoff_rules ?? []).length} custom rule(s)`, to: p.trigger }], notes: [BOT_DRAFT_NOTE], undoable: true };
        }
        case "bot_disclosure_set": {
            const { settings } = await botSettings(ctx.workspaceId);
            return { ...base, title: "Change whether replies say an AI helps", details: [{ label: "Disclosure", from: settings.disclosure_mode ?? "off", to: p.mode }], notes: [BOT_DRAFT_NOTE], undoable: true };
        }
        case "meeting_type_assign_segment": {
            const mt = await loadMeetingType(ctx.workspaceId, p.meeting_type_id);
            const prof = await loadProfile(realDb, ctx.workspaceId);
            const seg = prof.segments.find((s) => s.id === p.segment_id);
            if (!seg) throw notFound("Segment");
            return { ...base, title: `Use ${mt.name} for ${seg.name}`, details: [{ label: "Meeting type is for", from: "any lead", to: seg.name }], undoable: true };
        }
        case "content_sync":
            return { ...base, title: "Make the content setup follow the profile", details: p.parts.map((x: string) => ({ label: x === "icp" ? "Who you want to reach" : x === "voice" ? "Voice" : "Keywords", from: "the content setup's own copy", to: "what the Business profile says" })), notes: ["The profile stays as it is. This cannot be undone from here; save the content setup again to change it."], undoable: false };
    }
}

async function ledger(ctx: BrainCtx, kind: FixKind, a: { summary: string; openUrl: string; undo: Record<string, unknown> | null; details: { label: string; value: string }[]; source: Record<string, unknown> }) {
    return insertAction(sctx(ctx), { tool: `brain.${kind}`, kind: "write", status: "done", tier: "T1", summary: a.summary, entity: null, openUrl: a.openUrl, result: { details: a.details, source: a.source }, undo: a.undo });
}

/** Runs one fix as the admin who confirmed it. `source` is only recorded in the ledger. */
export async function applyFix(ctx: BrainCtx, raw: FixSpec | { kind: string; payload: unknown }, opts: { edits?: unknown; source?: Record<string, unknown> } = {}): Promise<FixResult> {
    requireAdmin(ctx, "apply a fix");
    const { kind, payload: p } = parsePayload(raw);
    let e: FixEdits = {};
    if (opts.edits !== undefined && opts.edits !== null) {
        const parsed = EDITS_SCHEMA.safeParse(opts.edits);
        if (!parsed.success) throw invalid("edits", parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "edits"}: ${i.message}`).join("; "));
        e = parsed.data;
    }
    const source = opts.source ?? {};
    const notes: string[] = [];
    const bc = botCtx(ctx);
    const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
        try { return await fn(); } catch (err: any) {
            if (err instanceof BrainError || err instanceof ToolRefused) throw err;
            const status = Number(err?.status);
            if (Number.isInteger(status) && status >= 400 && status < 500) {
                const v = err.violations ?? err.extra?.violations;
                throw new BrainError(status, String(err.code ?? "refused"), Array.isArray(v) && v.length ? v.slice(0, 2).map((x: any) => `${x.field}: ${x.message}`).join("; ") : String(err.message), { data: err.extra ?? err.data });
            }
            throw err;
        }
    };

    switch (kind) {
        case "knowledge_item_create": {
            const title = (e.title ?? p.title).trim();
            const body = (e.body ?? p.body ?? "").trim();
            if (!body) throw invalid("body", "Write the answer before adding it");
            const wantsQuote = e.quote_allowed === true;
            if (wantsQuote && !(p.item_kind === "pricing_item" && p.amount_text && p.quote_eligible && p.sop_quote && amountsStated(p.amount_text, p.sop_quote))) {
                throw invalid("quote_allowed", "The bot can only quote a price that the SOP clearly states");
            }
            const created: any = await wrap(() => createItem(bc, null, { kind: p.item_kind, title, body, amount_text: p.item_kind === "pricing_item" ? p.amount_text ?? null : null, quote_allowed: wantsQuote }));
            await execute(`UPDATE bot_knowledge_sources SET enabled = 0 WHERE workspace_id = ? AND source_id = ? AND source_type = ?`, [ctx.workspaceId, created.id, created.kind]);
            const summary = `Draft ${p.item_kind === "pricing_item" ? "price item" : p.item_kind} added to the bot's knowledge`;
            const action = await ledger(ctx, kind, { summary, openUrl: "/bot", undo: { type: "knowledge_item_delete", item_id: created.id, campaign_id: null }, details: [{ label: "Title", value: clip(title, 120) }], source });
            notes.push("It is switched off. Turn it on in the Bot page when you have read it.");
            return { summary, action_id: action, undoable: true, open_url: "/bot", notes };
        }
        case "pricing_item_update": {
            const before = await item(ctx.workspaceId, p.item_id);
            if (!amountsStated(p.amount_text, p.sop_quote)) throw invalid("amount_text", "The SOP quote does not state that amount");
            const after: any = await wrap(() => updateItem(bc, null, p.item_id, { amount_text: p.amount_text }));
            const summary = `Price of ${clip(before.title, 60)} updated`;
            const action = await ledger(ctx, kind, { summary, openUrl: "/bot", undo: { type: "brain_pricing_restore", item_id: p.item_id, before: { amount_text: before.amount_text, quote_allowed: before.quote_allowed }, expect: { amount_text: after.amount_text, quote_allowed: after.quote_allowed } }, details: [{ label: "Amount", value: `${before.amount_text ?? "(none)"} to ${p.amount_text}` }], source });
            return { summary, action_id: action, undoable: true, open_url: "/bot", notes };
        }
        case "pricing_stop_quoting": {
            const before = await item(ctx.workspaceId, p.item_id);
            const after: any = await wrap(() => updateItem(bc, null, p.item_id, { quote_allowed: false }));
            const summary = `The bot no longer quotes ${clip(before.title, 60)}`;
            const action = await ledger(ctx, kind, { summary, openUrl: "/bot", undo: { type: "brain_pricing_restore", item_id: p.item_id, before: { amount_text: before.amount_text, quote_allowed: before.quote_allowed }, expect: { amount_text: after.amount_text, quote_allowed: after.quote_allowed } }, details: [{ label: "Bot may quote", value: "no" }], source });
            return { summary, action_id: action, undoable: true, open_url: "/bot", notes };
        }
        case "bot_banned_topics_add":
        case "bot_handoff_rule_add":
        case "bot_disclosure_set": {
            const field = kind === "bot_banned_topics_add" ? "banned_topics" : kind === "bot_handoff_rule_add" ? "handoff_rules" : "disclosure_mode";
            const { row, settings } = await botSettings(ctx.workspaceId);
            const beforeVal = (settings as any)[field] ?? null;
            let nextVal: unknown;
            if (kind === "bot_banned_topics_add") {
                const have = new Set((beforeVal ?? []).map((t: string) => fold(t)));
                nextVal = [...(beforeVal ?? []), ...p.topics.filter((t: string) => !have.has(fold(t)))];
                if ((nextVal as string[]).length === (beforeVal ?? []).length) throw new BrainError(409, "no_change", "Those topics are already banned");
            } else if (kind === "bot_handoff_rule_add") {
                if ((beforeVal ?? []).some((r: any) => fold(r.trigger) === fold(p.trigger))) throw new BrainError(409, "no_change", "That handoff rule already exists");
                nextVal = [...(beforeVal ?? []), { trigger: p.trigger }];
            } else {
                if ((beforeVal ?? "off") === p.mode) throw new BrainError(409, "no_change", "The bot already uses that setting");
                nextVal = p.mode;
            }
            await wrap(() => putWorkspaceConfig(bc, { [field]: nextVal }, row ? Number(row.revision) : null));
            const summary = kind === "bot_banned_topics_add" ? `Banned topics added to the bot draft: ${p.topics.join(", ")}` : kind === "bot_handoff_rule_add" ? "Handoff rule added to the bot draft" : "Disclosure setting changed in the bot draft";
            const action = await ledger(ctx, kind, { summary, openUrl: "/bot", undo: { type: "brain_bot_setting_restore", field, before: beforeVal, expect: nextVal }, details: [{ label: field, value: clip(JSON.stringify(nextVal), 160) }], source });
            notes.push(BOT_DRAFT_NOTE);
            return { summary, action_id: action, undoable: true, open_url: "/bot", notes };
        }
        case "meeting_type_assign_segment": {
            const mt = await loadMeetingType(ctx.workspaceId, p.meeting_type_id);
            const prof = await loadProfile(realDb, ctx.workspaceId);
            const seg = prof.segments.find((s) => s.id === p.segment_id);
            if (!seg) throw notFound("Segment");
            const before = (Array.isArray((mt as any).segment_ids) ? (mt as any).segment_ids : JSON.parse(String((mt as any).segment_ids ?? "[]"))) as string[];
            if (before.includes(p.segment_id)) throw new BrainError(409, "no_change", "That meeting type is already for this segment");
            const next = [...before, p.segment_id];
            await wrap(() => updateMeetingType({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log }, p.meeting_type_id, { segment_ids: next, version: Number((mt as any).version) }));
            const summary = `${mt.name} is now offered to ${seg.name}`;
            const action = await ledger(ctx, kind, { summary, openUrl: "/calendar?tab=settings", undo: { type: "brain_meeting_type_segments_restore", meeting_type_id: p.meeting_type_id, before, expect: next }, details: [{ label: "Meeting type", value: mt.name }, { label: "Segment", value: seg.name }], source });
            return { summary, action_id: action, undoable: true, open_url: "/calendar?tab=settings", notes };
        }
        case "content_sync": {
            const which = { keywords: p.parts.includes("keywords"), icp: p.parts.includes("icp"), voice: p.parts.includes("voice") };
            await wrap(() => syncLegacyFromProfile(realDb, { workspaceId: ctx.workspaceId, userId: ctx.userId, log: ctx.log, queues: undefined }, which));
            const summary = "Content setup now follows the Business profile";
            const action = await ledger(ctx, kind, { summary, openUrl: "/content-automation/setup", undo: null, details: p.parts.map((x: string) => ({ label: "Synced", value: x })), source });
            return { summary, action_id: action, undoable: false, open_url: "/content-automation/setup", notes: ["This cannot be undone from here."] };
        }
    }
}

// ---------------------------------------------------------------------------
// Undo handlers (registered in agent/suite/undo.ts). Each checks the world first and refuses when it changed since.
// ---------------------------------------------------------------------------

const changedSince = () => new ToolRefused("That changed after the fix, so it was not undone. Change it by hand if you want it back.", "changed_since");
const brainCtx = (c: SuiteCtx): BrainCtx => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export const BRAIN_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Record<string, any>) => Promise<void>> = {
    async brain_pricing_restore(c, p) {
        const bc = brainCtx(c);
        const now = await item(c.workspaceId, p.item_id);
        if (now.amount_text !== (p.expect.amount_text ?? null) || now.quote_allowed !== Boolean(p.expect.quote_allowed)) throw changedSince();
        await updateItem(bc, null, p.item_id, { amount_text: p.before.amount_text, quote_allowed: Boolean(p.before.quote_allowed) });
    },
    async brain_bot_setting_restore(c, p) {
        const bc = brainCtx(c);
        const { row, settings } = await botSettings(c.workspaceId);
        if (!same((settings as any)[p.field] ?? null, p.expect)) throw changedSince();
        await putWorkspaceConfig(bc, { [p.field]: p.before }, row ? Number(row.revision) : null);
    },
    async brain_meeting_type_segments_restore(c, p) {
        const mt: any = await loadMeetingType(c.workspaceId, p.meeting_type_id);
        const now = Array.isArray(mt.segment_ids) ? mt.segment_ids : JSON.parse(String(mt.segment_ids ?? "[]"));
        if (!same(now, p.expect)) throw changedSince();
        await updateMeetingType({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log }, p.meeting_type_id, { segment_ids: p.before, version: Number(mt.version) });
    },
};
