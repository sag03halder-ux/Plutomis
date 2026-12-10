/**
 * The executors of proposed actions, shared by everything that proposes work for a person to approve (meeting notes next actions, playbooks).
 * One function per action kind. Each one does its work through the services the app already uses, as the person who approved (`ctx`), so their role
 * and the services' own rules apply, and writes one agent_actions ledger row with its undo plan. Nothing here sends a message, starts or stops a
 * campaign or touches a limit:
 *
 *   task              the tasks service (agent tool create_task)
 *   followup_message  a DRAFT: an inbox email draft (gate for do-not-contact checked, never queued) or a Bot review queue draft (kind followup)
 *   quotation         a Doc from the workspace "Quote template" (or the built-in starter), attached to the deal or person; prices only from quotable items
 *   next_meeting      the booking core (confirmed email required, slot must still be offered) or a one-use booking link
 *   crm_update        the CRM services (note, stage, field, deal)
 *   sop_update        a Docs suggestion: the document is not edited until someone accepts it
 *   knowledge_item    a bot knowledge item that is created switched off, for review
 *   memory            a team memory
 *
 * The caller says where the proposal came from with `origin` (the ledger tool prefix, the page the card opens, extra ids for the ledger result, the
 * prefix of idempotency keys and the source recorded on a booking), so the ledger rows of meeting notes stay exactly as they were.
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { recordActivity } from "../../activity.service.js";
import { linkEntities } from "../../entity-links.service.js";
import { createDoc, createSuggestion } from "../../docs.service.js";
import { topLevelBlocks } from "../../../lib/doc-markdown.js";
import type { ActionKind } from "../../../lib/meeting-note-actions.js";
import { createBooking } from "../../booking/bookings.service.js";
import { createBookingLink } from "../../booking/links.service.js";
import { loadMeetingType } from "../../booking/meeting-types.service.js";
import { computeSlots } from "../../booking/slots.service.js";
import { createItem } from "../../bot/knowledge.service.js";
import { saveDraft } from "../../inbox/email/threads.service.js";
import { recipientGate } from "../../inbox/email/send.service.js";
import { updateDeal } from "../../crm/deals.service.js";
import { insertAction } from "../../agent/suite/actions.service.js";
import { AGENT_NAME, ToolRefused, type EntityRef, type SuiteCtx } from "../../agent/suite/kit.js";
import { createMemory } from "../../agent/suite/memory.service.js";
import { memCtx } from "../../agent/suite/tools-memory.js";
import { crmCtx } from "../../agent/suite/tools-crm.js";
import { MeetingNotesError } from "../errors.js";
import type { Ctx } from "../devices.service.js";
import type { ActionContext } from "./context.js";
import { createLinkedinFollowupDraft } from "./linkedin-draft.js";

export { AGENT_NAME };
export const MEETING_NOTES_ORIGIN = (noteId: string): ExecOrigin => ({ tool: "meeting_notes", openUrl: `/meeting-notes/${noteId}`, ref: { note_id: noteId }, idem: "mna", bookingSource: "meeting_notes", activitySource: "meeting_note_action" });

export const refuse = (status: number, code: string, message: string) => new MeetingNotesError(status, code, message);
export const DAY = 86_400_000;

/** A service said no with a 4xx: that is a refusal the person can act on, not a crash. */
export function asRefusal(err: any): MeetingNotesError | null {
    if (err instanceof MeetingNotesError) return err.status >= 400 && err.status < 500 ? err : null;
    if (err instanceof ToolRefused) return refuse(422, err.code, err.message);
    const status = Number(err?.status);
    if (Number.isInteger(status) && status >= 400 && status < 500 && typeof err?.message === "string") {
        const v = err.violations ?? err.extra?.violations;
        const message = Array.isArray(v) && v.length ? v.slice(0, 2).map((x: any) => `${x.field}: ${x.message}`).join("; ") : err.message;
        return refuse(status, String(err.code ?? "refused"), message);
    }
    return null;
}

/** Where a proposal came from. Meeting notes: tool "meeting_notes", the note page, { note_id }, "mna", booking source "meeting_notes". */
export type ExecOrigin = { tool: string; openUrl: string | null; ref: Record<string, unknown>; idem: string; bookingSource: "meeting_notes" | "playbook"; activitySource: string; actor?: string };
export type ExecEnv = { ctx: Ctx; sctx: SuiteCtx; c: ActionContext; kind: ActionKind; origin: ExecOrigin; payload: Record<string, any>; actionId: string; now: number };
type X = ExecEnv;
export type Done = { summary: string; ref: { type: string; id: string } | null; ledgerId: string; result?: Record<string, any> };

export const primaryEntity = (c: ActionContext): EntityRef | null => (c.lead ? { type: "lead", id: c.lead.id } : c.person ? { type: "person", id: c.person.id } : null);

export async function suite(x: X, tool: string, args: Record<string, unknown>) {
    const { executeSuiteTool } = await import("../../agent/suite/pipeline.js");
    const out = await executeSuiteTool(tool, args, x.sctx);
    if (!out) throw refuse(500, "tool_missing", "That step is not available");
    const r = out.result;
    if (!r?.ok) throw refuse(422, r?.code ?? "refused", String(r?.error ?? "That could not be done"));
    if (r.status === "awaiting_user_confirmation") throw refuse(409, "needs_confirmation", "That step needs a confirmation of its own. Do it in the app.");
    return r as Record<string, any>;
}

export async function ledger(x: X, a: { summary: string; entity?: EntityRef | null; openUrl?: string | null; undo?: Record<string, unknown> | null; details?: { label: string; value: string }[] }) {
    return insertAction(x.sctx, {
        tool: `${x.origin.tool}.${x.kind}`.slice(0, 64), kind: "write", status: "done", tier: "T1", summary: a.summary, entity: a.entity ?? primaryEntity(x.c), openUrl: a.openUrl ?? x.origin.openUrl,
        result: { details: a.details ?? [], ...x.origin.ref, action_id: x.actionId }, undo: a.undo ?? null,
    });
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export const EXECUTORS: Record<ActionKind, (x: ExecEnv) => Promise<Done>> = {
    async task(x) {
        const p = x.payload;
        const args: Record<string, unknown> = { title: p.title, assignee: p.assignee_user_id ?? x.ctx.userId };
        if (p.description) args.description = p.description;
        if (typeof p.priority === "number") args.priority = p.priority;
        if (p.due_at) args.due_at = p.due_at;
        if (x.c.lead?.id) args.links = [{ type: "lead", id: x.c.lead.id }];
        const r = await suite(x, "create_task", args);
        return { summary: `${r.task.key}: ${clip(String(r.task.title), 100)}`, ref: { type: "task", id: r.task.id }, ledgerId: r.action_id, result: { href: `/tasks?task=${r.task.id}` } };
    },

    async followup_message(x) {
        const p = x.payload;
        if (p.channel === "copy") throw refuse(422, "no_channel", "There is no email or LinkedIn conversation to put this in. Copy the text instead.");
        if (p.channel === "linkedin") {
            if (!x.c.lead) throw refuse(422, "no_linkedin_chat", "There is no LinkedIn conversation with this lead.");
            const d = await createLinkedinFollowupDraft(x.ctx.workspaceId, { leadId: x.c.lead.id, text: String(p.body), bannedTopics: x.c.bannedTopics });
            const ledgerId = await ledger(x, { summary: `LinkedIn follow-up drafted for ${clip(x.c.lead.name ?? "the lead", 60)}`, undo: { type: "bot_draft_reject", draft_id: d.id }, openUrl: "/bot/review" });
            return { summary: "Waiting in the Bot review queue", ref: { type: "bot_draft", id: d.id }, ledgerId, result: { href: "/bot/review" } };
        }
        // email: a draft in the approver's own inbox. The recipient is the booking's confirmed address, read now, never anything from the call.
        const to = x.c.booking?.email_confirmed ? x.c.booking.attendee_email : null;
        const account = await queryOne<any>(
            `SELECT ea.id FROM email_accounts ea LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id
              WHERE ea.workspace_id = ? AND ea.user_id = ? AND COALESCE(ea.status, 'active') = 'active' AND COALESCE(eia.enabled, 1) = 1 ORDER BY ea.created_at LIMIT 1`,
            [x.ctx.workspaceId, x.ctx.userId],
        );
        if (!account) throw refuse(422, "no_email_account", "Connect an email account first (Settings, Email) to save this as a draft.");
        if (to) {
            const gate = await recipientGate(x.ctx.workspaceId, [to]);
            if (!gate.ok) throw refuse(422, "recipient_blocked", "This person is on a do-not-contact list, so no draft was made.");
        }
        const id = randomUUID();
        await saveDraft({ workspaceId: x.ctx.workspaceId, userId: x.ctx.userId, role: x.ctx.role, log: x.ctx.log }, id, { email_account_id: account.id, kind: "compose", to: to ? [to] : [], subject: String(p.subject ?? "Following up on our call"), body: String(p.body) });
        const ledgerId = await ledger(x, { summary: `Follow-up email drafted${to ? ` for ${to}` : " (no recipient yet)"}`, undo: { type: "email_draft_delete", draft_id: id }, openUrl: "/inbox" });
        return { summary: to ? "Saved as a draft in your inbox" : "Saved as a draft without a recipient", ref: { type: "email_draft", id }, ledgerId, result: { href: "/inbox" } };
    },

    async quotation(x) {
        const p = x.payload;
        const byId = new Map(x.c.quotable.map((q) => [q.id, q]));
        const lines = (p.items as any[]).map((i) => ({ q: byId.get(i.id), qty: Number(i.quantity) || 1 })).filter((l) => !!l.q) as { q: (typeof x.c.quotable)[number]; qty: number }[];
        if ((p.items as any[]).length > 0 && lines.length === 0) throw refuse(409, "pricing_changed", "The pricing items of this quote are no longer quotable. Generate the actions again.");
        const itemsMd = lines.length ? lines.map((l) => `- **${l.q.title}**: ${l.q.amount_text}${l.qty > 1 ? ` (quantity ${l.qty})` : ""}`).join("\n") : "_No price lines yet. Add them from your price list._";
        const date = new Date(x.now).toISOString().slice(0, 10);
        const valid = new Date(x.now + 30 * DAY).toISOString().slice(0, 10);
        const client = String(p.client_name ?? "").trim();
        const scope = String(p.scope_note ?? "").trim() || "To be completed: what is included.";
        const values: Record<string, string> = { client: client || "your client", date, valid_until: valid, scope, items: itemsMd, deal: String(p.deal_title ?? "") };
        let md: string | null = null;
        if (p.template_doc_id) {
            const t = await queryOne<any>(`SELECT content_md FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace'`, [p.template_doc_id, x.ctx.workspaceId]);
            if (t?.content_md) {
                const src = String(t.content_md).replace(/\\([_*{}])/g, "$1"); // the editor escapes underscores: {{valid\_until}}
                md = src.replace(/\{\{\s*(client|date|valid_until|scope|items|deal)\s*\}\}/gi, (_m, k: string) => values[k.toLowerCase()] ?? "");
                if (!/\{\{\s*items\s*\}\}/i.test(src)) md += `\n\n## Items\n\n${itemsMd}`;
            }
        }
        md ??= `# Quote for ${values.client}\n\nPrepared on ${date}. Valid until ${valid}.\n\n## Scope\n\n${scope}\n\n## Items\n\n${itemsMd}\n\n## Terms\n\nAmounts are as listed above and are not a total. Check them before you send this.`;
        const doc = await createDoc(x.ctx.workspaceId, { userId: x.ctx.userId, role: x.ctx.role }, { title: `Quote: ${values.client} ${date}`.slice(0, 255), markdown: md, visibility: "workspace" }, x.ctx.log);
        const attachTo: EntityRef | null = p.deal_id ? { type: "deal", id: p.deal_id } : p.person_id ? { type: "person", id: p.person_id } : null;
        if (attachTo) await linkEntities(null, { workspace_id: x.ctx.workspaceId, from: attachTo as any, to: { type: "doc", id: doc.id }, kind: "attachment", source_ref: `${x.origin.idem}:${x.actionId}`, actor: { type: "user", id: x.ctx.userId } }).catch((err) => x.ctx.log?.warn?.({ err: err?.message }, "[meeting-notes] could not attach the quote"));
        const ledgerId = await ledger(x, { summary: `Quote document created${p.deal_title ? ` for ${clip(String(p.deal_title), 60)}` : ""}`, entity: { type: "doc", id: doc.id }, undo: { type: "doc_delete", doc_id: doc.id }, openUrl: `/docs/${doc.id}` });
        return { summary: "Quote document created", ref: { type: "doc", id: doc.id }, ledgerId, result: { doc_id: doc.id, href: `/docs/${doc.id}` } };
    },

    async next_meeting(x) {
        const p = x.payload;
        const mode: "book" | "link" = p.chosen_mode === "book" ? "book" : "link";
        const b = x.c.booking;
        if (!b) throw refuse(409, "booking_missing", "The booking of this note is gone.");
        let mt;
        try {
            mt = await loadMeetingType(x.ctx.workspaceId, p.meeting_type_id);
        } catch {
            throw refuse(409, "meeting_type_gone", "That meeting type no longer exists.");
        }
        const actor = { type: "user" as const, id: x.ctx.userId };
        if (mode === "book") {
            if (!b.email_confirmed || !b.attendee_email) throw refuse(422, "email_not_confirmed", "The attendee's email address is not confirmed, so a meeting cannot be booked. Create a booking link instead.");
            const start = Date.parse(String(p.chosen_slot ?? ""));
            if (!Number.isFinite(start) || start <= x.now) throw refuse(422, "slot_required", "Pick one of the offered times first.");
            const res = await computeSlots({ workspaceId: x.ctx.workspaceId, host: p.host_user_id, meetingType: mt, from: start, to: start + (Number(mt.duration_min) + 60) * 60_000, attendeeTimezone: b.timezone || "UTC", now: x.now, limit: 20 });
            const slot = res.mode === "slots" ? res.slots.find((s) => Date.parse(s.starts_at) === start) : null;
            if (!slot) throw refuse(409, "slot_taken", "That time is not free any more. Find other times and pick again.");
            const out = await createBooking(x.ctx.workspaceId, {
                meetingTypeId: mt.id, hostUserId: p.host_user_id, startsAt: slot.starts_at, attendeeName: b.attendee_name, attendeeEmail: b.attendee_email, attendeeEmailConfirmed: true, attendeeTimezone: b.timezone || "UTC",
                leadId: x.c.lead?.id ?? null, personId: x.c.person?.id ?? null, source: x.origin.bookingSource, idempotencyKey: `${x.origin.idem}-${x.actionId}`, offeredSlotToken: slot.slot_token, actor,
            });
            const ledgerId = await ledger(x, { summary: `Meeting booked for ${slot.starts_at.slice(0, 16).replace("T", " ")} UTC`, undo: { type: "booking_cancel", booking_id: out.booking.id }, openUrl: "/calendar", details: [{ label: "With", value: b.attendee_name }] });
            return { summary: "Meeting booked", ref: { type: "booking", id: out.booking.id }, ledgerId, result: { booking_id: out.booking.id, starts_at: slot.starts_at, href: "/calendar" } };
        }
        if (!x.c.lead) throw refuse(422, "lead_required", "A booking link needs a lead. Link this note to a lead first.");
        const link = await createBookingLink(x.ctx.workspaceId, { meetingTypeId: mt.id, leadId: x.c.lead.id, attendeeEmail: b.email_confirmed ? b.attendee_email : null, expiresInHours: 7 * 24, maxUses: 1, actor });
        const ledgerId = await ledger(x, { summary: "Booking link created", undo: { type: "booking_link_revoke", link_id: link.id }, details: [{ label: "Expires", value: link.expires_at.slice(0, 10) }] });
        return { summary: "Booking link created", ref: { type: "booking_link", id: link.id }, ledgerId, result: { link_path: link.path, expires_at: link.expires_at } };
    },

    async crm_update(x) {
        const p = x.payload;
        if (p.op === "note") {
            const r = await suite(x, "add_crm_note", { entity_type: p.entity_type, entity_id: p.entity_id, note: p.note });
            return { summary: `Note added to ${clip(String(p.entity_label ?? "the record"), 60)}`, ref: { type: String(p.entity_type), id: String(p.entity_id) }, ledgerId: r.action_id, result: {} };
        }
        if (p.op === "stage") {
            if (!x.c.openStages.some((s) => s.id === p.stage_id)) throw refuse(409, "stage_gone", "That stage is not an open stage any more.");
            const r = await suite(x, "move_deal", { deal_id: p.deal_id, stage_id: p.stage_id });
            if (!r.action_id) throw refuse(409, "unchanged", "The deal is already in that stage.");
            return { summary: `${clip(String(p.deal_title), 60)} moved to ${p.stage_name}`, ref: { type: "deal", id: p.deal_id }, ledgerId: r.action_id, result: {} };
        }
        if (p.op === "field") {
            const r = await suite(x, "update_person", { person_id: p.person_id, properties: { [p.property_id]: p.value } });
            if (!r.action_id) throw refuse(409, "unchanged", "That field already has this value.");
            return { summary: `${p.label} set on ${clip(String(p.person_name), 60)}`, ref: { type: "person", id: p.person_id }, ledgerId: r.action_id, result: {} };
        }
        if (p.op === "create_deal") {
            const r = await suite(x, "create_deal", { title: p.title, person_id: p.person_id, owner_user_id: p.owner_user_id ?? x.ctx.userId });
            return { summary: `Deal created: ${clip(String(p.title), 80)}`, ref: { type: "deal", id: r.deal.id }, ledgerId: r.action_id, result: { href: "/crm/deals" } };
        }
        // expected_close
        const c = crmCtx(x.sctx);
        const before = await queryOne<any>(`SELECT expected_close FROM deals WHERE workspace_id = ? AND id = ?`, [x.ctx.workspaceId, p.deal_id]);
        if (!before) throw refuse(404, "not_found", "Deal not found");
        const was = before.expected_close ? new Date(before.expected_close).toISOString().slice(0, 10) : null;
        await updateDeal(c, p.deal_id, { expected_close: p.expected_close }, x.ctx.log);
        const ledgerId = await ledger(x, { summary: `Expected close of ${clip(String(p.deal_title), 60)} set to ${p.expected_close}`, entity: { type: "deal", id: p.deal_id }, undo: { type: "deal_expected_close_restore", deal_id: p.deal_id, previous: was, expect: p.expected_close }, openUrl: "/crm/deals" });
        return { summary: `Expected close set to ${p.expected_close}`, ref: { type: "deal", id: p.deal_id }, ledgerId, result: {} };
    },

    async sop_update(x) {
        const p = x.payload;
        if (!p.doc_id) throw refuse(422, "doc_required", "Choose the document this should be added to.");
        const doc = await queryOne<any>(`SELECT id, title, content_json, agent_visible FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, [p.doc_id, x.ctx.workspaceId]);
        if (!doc) throw refuse(404, "doc_not_found", "That document was not found.");
        let blocks = 0;
        try {
            blocks = topLevelBlocks(JSON.parse(doc.content_json)).length;
        } catch {
            blocks = 0;
        }
        const proposer = Number(doc.agent_visible) === 1 ? { type: "agent" as const, id: AGENT_NAME, on_behalf_of_user_id: x.ctx.userId } : { type: "user" as const, id: x.ctx.userId };
        const out = await createSuggestion(x.ctx.workspaceId, { userId: x.ctx.userId, role: x.ctx.role }, doc.id, { mode: "replace_blocks", from_block: blocks, to_block: blocks, markdown: String(p.proposed_markdown), summary: `From a sales call: ${String(p.rationale ?? "").trim()}`.slice(0, 500) }, proposer, x.ctx.log);
        const ledgerId = await ledger(x, { summary: `Suggestion added to ${clip(String(doc.title || "Untitled"), 60)}`, entity: { type: "doc", id: doc.id }, undo: { type: "doc_suggestion_reject", doc_id: doc.id, suggestion_id: out.id }, openUrl: `/docs/${doc.id}` });
        return { summary: "Suggestion added to the document", ref: { type: "doc_suggestion", id: out.id }, ledgerId, result: { doc_id: doc.id, href: `/docs/${doc.id}` } };
    },

    async knowledge_item(x) {
        const p = x.payload;
        const item = await createItem({ workspaceId: x.ctx.workspaceId, userId: x.ctx.userId, role: x.ctx.role, log: x.ctx.log }, p.campaign_id ?? null, { kind: p.item_kind, title: String(p.title), body: String(p.body) });
        // a draft: it exists for review but the bot does not read it until someone switches it on
        await execute(`UPDATE bot_knowledge_sources SET enabled = 0 WHERE workspace_id = ? AND source_id = ? AND source_type = ?`, [x.ctx.workspaceId, item.id, item.kind]);
        const ledgerId = await ledger(x, { summary: `Draft ${p.item_kind} added to the bot's knowledge`, entity: null, undo: { type: "knowledge_item_delete", item_id: item.id, campaign_id: p.campaign_id ?? null }, openUrl: "/bot" });
        return { summary: "Added to the bot's knowledge as a draft (switched off)", ref: { type: "knowledge_item", id: item.id }, ledgerId, result: { href: "/bot" } };
    },

    async memory(x) {
        const p = x.payload;
        const scope = p.scope === "workspace" ? "workspace" : "user";
        const mem = await createMemory(memCtx(x.sctx), { scope, kind: "fact", title: String(p.title), body: String(p.body), entity: p.entity ?? null, visibility: scope === "workspace" ? "team" : "private" }, { source: "agent", sourceRef: x.actionId });
        const ledgerId = await ledger(x, { summary: `Remembered: ${clip(String(mem.title), 80)}`, undo: { type: "memory_archive", memory_id: mem.id }, openUrl: `/memory?open=${mem.id}` });
        return { summary: "Saved as a memory", ref: { type: "memory", id: mem.id }, ledgerId, result: { href: `/memory?open=${mem.id}` } };
    },
};

/** The agent_applied event on the lead (or person) and the deal timelines. The service that did the work wrote its own event on the thing it changed. */
export async function timeline(x: ExecEnv, title: string, summary: string, ledgerId: string, rowId: string = x.actionId) {
    const entity = primaryEntity(x.c);
    if (!entity) return;
    const also: EntityRef[] = [];
    if (x.c.person && entity.type !== "person") also.push({ type: "person", id: x.c.person.id });
    if (x.c.deals[0]) also.push({ type: "deal", id: x.c.deals[0].id });
    await recordActivity(null, {
        workspace_id: x.ctx.workspaceId, actor_type: "agent", actor_id: x.origin.actor ?? AGENT_NAME, on_behalf_of_user_id: x.ctx.userId, entity: entity as any, also: also as any, action: "agent_applied",
        payload: { tool: `${x.origin.tool}.${x.kind}`, summary: clip(`${title}: ${summary}`, 280), action_id: ledgerId, ...x.origin.ref }, source: x.origin.activitySource, source_ref: rowId,
    }).catch((err) => x.ctx.log?.warn?.({ err: err?.message }, "[actions] could not record the timeline event"));
}
