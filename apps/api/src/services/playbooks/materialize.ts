/**
 * From a matched rule to the proposals it makes. Nothing here writes: it only builds payloads, and the engine stores them.
 *
 *   - every id, recipient and date is read from records (the lead, the person, the booking, the deal, the pricing items) or computed ("N days from now"),
 *     never taken from text; template variables come from context.ts
 *   - a message is a DRAFT for the channel the person is reachable on: an inbox email draft when the booking holds a confirmed address (and the address is
 *     not on a do-not-contact list), else a Bot review queue draft when there is a LinkedIn chat, else text to copy. It is written from the rule's text
 *     and, when a voice and a model budget exist, rephrased in the owner's voice and checked (lib/playbook-voice.ts); it falls back to the template text
 *   - an amount in a message that no quotable pricing item backs gets a "check this" flag; a quote document carries only quotable prices
 *   - what may run by itself is decided in one place (lib/playbooks.ts effectiveAutonomy): messages, quotes, meetings and SOP changes never do
 */
import type { LlmFn } from "../bot/llm.js";
import { resolveDatePhrase, constraintToWindows } from "../../lib/bot-dates.js";
import { dueAtFromDays, forbiddenHit, futureDateFromDays, stripUrls } from "../../lib/meeting-note-actions.js";
import { buildVoiceMessages, checkVoiceDraft } from "../../lib/playbook-voice.js";
import { effectiveAutonomy, renderTemplate, type Autonomy, type PlaybookActionKind, type RuleAction } from "../../lib/playbooks.js";
import { loadMeetingType } from "../booking/meeting-types.service.js";
import { recipientGate } from "../inbox/email/send.service.js";
import { amountFlag, previewSlots } from "../meeting-notes/actions/materialize.js";
import { BudgetError, type Meter } from "../brain-check/settings.service.js";
import type { RuleSource } from "./store.service.js";
import type { EventContext } from "./context.js";
import { clip } from "./common.js";

export type PbFlag = { code: string; severity: "check" | "info"; message: string; items?: string[] };
export type Proposed = { position: number; kind: PlaybookActionKind; op: string | null; title: string; payload: Record<string, any>; flags: PbFlag[]; autonomy: "suggest" | "act_with_undo" };
export type Dropped = { kind: string; reason: string };
export type MaterializeResult = { actions: Proposed[]; dropped: Dropped[] };
export type RuleLike = { id: string; title: string; autonomy: Autonomy; actions: RuleAction[]; source: RuleSource | null };
export type VoiceDeps = { llm: LlmFn; meter: Meter; userId: string | null } | null;

const PRIORITY: Record<string, number> = { none: 0, high: 2, medium: 3, low: 4 };
const DAY = 86_400_000;

const missingFlag = (names: string[], severity: "check" | "info"): PbFlag => ({ code: "missing_detail", severity, message: `This text uses details that are not known for this record: ${names.map((n) => n.replace(/_/g, " ")).join(", ")}. Read it before you approve.`, items: names });

export async function materializeRule(rule: RuleLike, ec: EventContext, o: { now: number; voice?: VoiceDeps }): Promise<MaterializeResult> {
    const actions: Proposed[] = [];
    const dropped: Dropped[] = [];
    let pos = 0;
    for (const a of rule.actions) {
        let out: Omit<Proposed, "position" | "autonomy"> | { drop: string };
        try {
            out = await one(a, rule, ec, o);
        } catch {
            out = { drop: "error" };
        }
        if ("drop" in out) {
            dropped.push({ kind: a.kind, reason: out.drop });
            continue;
        }
        actions.push({ ...out, position: pos++, autonomy: effectiveAutonomy(rule.autonomy, out.kind, out.op) });
    }
    return { actions, dropped };
}

async function one(a: RuleAction, rule: RuleLike, ec: EventContext, o: { now: number; voice?: VoiceDeps }): Promise<Omit<Proposed, "position" | "autonomy"> | { drop: string }> {
    const { c, vars } = ec;
    const fill = (t: string) => renderTemplate(t, vars);
    const deal = c.deals[0] ?? null;
    const entityLabel = (): { type: string; id: string; label: string } | null => (deal ? { type: "deal", id: deal.id, label: deal.title } : c.person ? { type: "person", id: c.person.id, label: c.person.full_name } : null);

    switch (a.kind) {
        case "create_task": {
            const title = fill(a.title);
            if (!title.text) return { drop: "empty_title" };
            const desc = a.description ? fill(a.description) : null;
            const missing = [...new Set([...title.missing, ...(desc?.missing ?? [])])];
            const flags: PbFlag[] = missing.length ? [missingFlag(missing, "info")] : [];
            return {
                kind: "create_task", op: null, title: clip(title.text, 200), flags,
                payload: { title: clip(title.text, 200), description: desc?.text ? clip(desc.text, 600) : null, due_at: dueAtFromDays(o.now, a.due_in_days).toISOString(), priority: a.priority ? PRIORITY[a.priority] : null, assignee_user_id: ec.ownerUserId, lead_id: c.lead?.id ?? null },
            };
        }

        case "followup_message_draft": {
            if (!c.lead && !c.person && !c.booking) return { drop: "no_one_to_write_to" };
            const emailOk = !!c.booking?.email_confirmed && !!c.booking.attendee_email;
            const chat = !!c.lead?.chat_id && !!c.lead?.campaign_id;
            const channel: "email" | "linkedin" | "copy" = emailOk ? "email" : chat ? "linkedin" : "copy";
            const flags: PbFlag[] = [];
            if (channel === "email") {
                const gate = await recipientGate(c.workspaceId, [c.booking!.attendee_email!]).catch(() => ({ ok: true }) as any);
                if (!gate.ok) return { drop: "do_not_contact" };
            }
            if (channel === "copy") flags.push({ code: "no_channel", severity: "info", message: "There is no confirmed email and no LinkedIn chat for this person, so this stays text you can copy." });
            const body0 = fill(a.body);
            const subject0 = a.subject ? fill(a.subject).text : null;
            const missing = [...new Set([...body0.missing, ...(a.subject ? fill(a.subject).missing : [])])];
            if (missing.length) flags.push(missingFlag(missing, "check"));
            let body = stripUrls(body0.text).text;
            let subject = channel === "email" ? clip(stripUrls(subject0 ?? "").text || "Following up", 150) : null;
            if (body.length < 10) return { drop: "too_short" };
            const voice = c.voice && (c.voice.prompt || c.voice.tone || c.voice.audience) ? c.voice : null;
            let voiced = false;
            if (a.style === "voice" && voice && o.voice) {
                try {
                    await o.voice.meter.before();
                    const res = await o.voice.llm({ role: "writer", messages: buildVoiceMessages({ template: body, subject, voice, bannedTopics: c.bannedTopics, channel }), temperature: 0.4, maxTokens: 900, userId: o.voice.userId, sessionId: null, jsonMode: true });
                    await o.voice.meter.after(res.tokensIn, res.tokensOut);
                    const checked = checkVoiceDraft(res.text, { template: body, subject, forbiddenWords: voice.forbiddenWords, bannedTopics: c.bannedTopics, maxLen: channel === "linkedin" ? 1500 : 2500 });
                    if (checked) { body = checked.body; subject = channel === "email" ? checked.subject : null; voiced = true; }
                    else flags.push({ code: "voice_fallback", severity: "info", message: "The rephrased text did not pass the checks, so this is your template text." });
                } catch (err: any) {
                    if (!(err instanceof BudgetError)) flags.push({ code: "voice_fallback", severity: "info", message: "The model could not rephrase this, so it is your template text." });
                    else flags.push({ code: "voice_fallback", severity: "info", message: "The daily model budget is used up, so this is your template text." });
                }
            } else if (a.style === "voice" && !voice) {
                flags.push({ code: "no_voice", severity: "info", message: "There is no writing voice set up yet, so this is your template text. Add one in Business profile." });
            }
            const hit = forbiddenHit(`${body}\n${subject ?? ""}`, voice?.forbiddenWords ?? c.voice?.forbiddenWords ?? null) ?? c.bannedTopics.find((t) => t.length >= 3 && body.toLowerCase().includes(t.toLowerCase())) ?? null;
            if (hit) flags.push({ code: "forbidden_word", severity: "check", message: `This uses something your voice or bot rules forbid ("${clip(hit, 40)}"). Edit it before you approve.`, items: [hit] });
            const f = amountFlag(body, c, []);
            if (f) flags.push(f as PbFlag);
            if (voiced) flags.push({ code: "in_your_voice", severity: "info", message: "Rephrased in your voice from your template." });
            const who = c.booking?.attendee_name ?? c.lead?.name ?? c.person?.full_name ?? null;
            return {
                kind: "followup_message_draft", op: null, title: `${channel === "linkedin" ? "LinkedIn message" : channel === "email" ? "Email draft" : "Message"}${who ? ` for ${clip(who, 50)}` : ""}`, flags,
                payload: { channel, to: channel === "email" ? c.booking!.attendee_email : null, to_name: who, subject, body, lead_id: c.lead?.id ?? null },
            };
        }

        case "crm_update": {
            if (a.op === "note") {
                const t = entityLabel();
                if (!t) return { drop: "no_record" };
                const n = fill(a.note);
                if (!n.text) return { drop: "empty" };
                return { kind: "crm_update", op: "note", title: `Note on ${clip(t.label, 60)}`, flags: n.missing.length ? [missingFlag(n.missing, "info")] : [], payload: { op: "note", entity_type: t.type, entity_id: t.id, entity_label: t.label, note: clip(n.text, 1000) } };
            }
            if (a.op === "field") {
                if (!c.person) return { drop: "no_record" };
                const def = c.personProps.find((d) => d.label.toLowerCase() === a.field_label.trim().toLowerCase());
                const raw = fill(a.value).text;
                if (!def || !raw) return { drop: "field_unknown" };
                let value: string | number = raw;
                if (def.data_type === "number") {
                    const n = Number(raw.replace(/[, ]/g, ""));
                    if (!Number.isFinite(n)) return { drop: "field_value" };
                    value = n;
                }
                return { kind: "crm_update", op: "field", title: `${def.label}: ${clip(String(value), 40)}`, flags: [], payload: { op: "field", person_id: c.person.id, person_name: c.person.full_name, property_id: def.id, label: def.label, data_type: def.data_type, value } };
            }
            if (!deal) return { drop: "no_deal" };
            if (a.op === "stage") {
                const stage = c.openStages.find((s) => s.name.toLowerCase() === a.stage_name.trim().toLowerCase());
                if (!stage) return { drop: "stage_unknown" };
                if (stage.id === deal.stage_id) return { drop: "already_there" };
                return { kind: "crm_update", op: "stage", title: `Move ${clip(deal.title, 50)} to ${stage.name}`, flags: [], payload: { op: "stage", deal_id: deal.id, deal_title: deal.title, stage_id: stage.id, stage_name: stage.name, from_stage_id: deal.stage_id, from_stage_name: deal.stage_name } };
            }
            const date = futureDateFromDays(o.now, a.in_days);
            return { kind: "crm_update", op: "expected_close", title: `Next step date ${date}`, flags: [], payload: { op: "expected_close", deal_id: deal.id, deal_title: deal.title, expected_close: date, previous: deal.expected_close } };
        }

        case "next_meeting_proposal": {
            const b = c.booking;
            if (!b) return { drop: "no_booking" };
            let mt;
            try { mt = await loadMeetingType(c.workspaceId, b.meeting_type_id); } catch { return { drop: "no_meeting_type" }; }
            if (!Number(mt.is_active) || mt.link_only_url) return { drop: "meeting_type_unavailable" };
            const tz = b.timezone || "UTC";
            const flags: PbFlag[] = [];
            const resolved = a.when_text ? resolveDatePhrase(a.when_text, { now: o.now, tz }) : ({ status: "none" } as const);
            let windows: [number, number][] = [];
            let when: "ok" | "none" = "none";
            if (resolved.status === "ok") { windows = constraintToWindows(resolved.constraint, o.now, { fallbackDays: 14, maxDays: 45 }); when = windows.length ? "ok" : "none"; }
            if (windows.length === 0) windows = [[o.now, o.now + 14 * DAY]];
            const from = Math.min(...windows.map((w) => w[0]));
            const to = Math.min(Math.max(...windows.map((w) => w[1])), from + 45 * DAY);
            const slots = await previewSlots(c, mt as any, { from, to, now: o.now, constraint: resolved.status === "ok" ? resolved.constraint : null });
            if (!b.email_confirmed) flags.push({ code: "no_confirmed_email", severity: "info", message: "A meeting can only be booked once the attendee's email address is confirmed. You can create a booking link instead." });
            if (slots.length === 0) flags.push({ code: "no_slots", severity: "info", message: "No free times were found in that window. Create a booking link or pick another day." });
            const purpose = a.purpose ? fill(a.purpose).text || null : null;
            return {
                kind: "next_meeting_proposal", op: null, title: "Next meeting", flags,
                payload: { meeting_type_id: mt.id, meeting_type_name: mt.name, host_user_id: b.host_user_id, duration_min: Number(mt.duration_min), when_text: a.when_text ?? null, when, purpose, timezone: tz, slots, can_book: !!b.email_confirmed, can_link: !!c.lead, attendee_name: b.attendee_name },
            };
        }

        case "create_quote_doc": {
            if (!c.person && !deal) return { drop: "no_record" };
            const wanted = a.item_titles.map((t) => t.trim().toLowerCase());
            const items = c.quotable.filter((q) => wanted.includes(q.title.trim().toLowerCase())).map((q) => ({ id: q.id, name: q.title, amount_text: q.amount_text, quantity: 1 }));
            const flags: PbFlag[] = [];
            const scope = a.scope_note ? fill(a.scope_note) : null;
            const f = scope?.text ? amountFlag(scope.text, c, []) : null;
            if (f) flags.push(f as PbFlag);
            if (a.item_titles.length > items.length) flags.push({ code: "item_not_quotable", severity: "check", message: "Some price items of this rule are not quotable any more, so they were left out.", items: a.item_titles.filter((t) => !items.some((i) => i.name.toLowerCase() === t.trim().toLowerCase())).slice(0, 5) });
            if (items.length === 0) flags.push({ code: "no_priced_items", severity: "check", message: "No quotable pricing item is set for this quote, so it has no price lines. Fill the prices in yourself." });
            if (!c.quoteTemplate) flags.push({ code: "no_template", severity: "info", message: 'No document titled "Quote template" exists, so the built-in starter is used.' });
            const who = c.person?.full_name ?? c.lead?.name ?? c.booking?.attendee_name ?? "";
            return {
                kind: "create_quote_doc", op: null, title: `Quote${who ? ` for ${clip(who, 60)}` : ""}`, flags,
                payload: { items, scope_note: scope?.text ? clip(scope.text, 600) : null, template_doc_id: c.quoteTemplate?.id ?? null, template_title: c.quoteTemplate?.title ?? null, deal_id: deal?.id ?? null, deal_title: deal?.title ?? null, person_id: c.person?.id ?? null, client_name: who || null },
            };
        }

        case "sop_suggestion": {
            const text = fill(a.proposed_markdown).text;
            if (!text) return { drop: "empty" };
            const flags: PbFlag[] = [];
            const f = amountFlag(text, c, []);
            if (f) flags.push(f as PbFlag);
            const fixed = a.doc_id ? c.knowledgeDocs.find((d) => d.id === a.doc_id) ?? { id: a.doc_id, title: "the chosen document" } : null;
            const only = fixed ?? (c.knowledgeDocs.length === 1 ? c.knowledgeDocs[0]! : null);
            if (!only) flags.push({ code: "choose_doc", severity: "check", message: "Choose the document this should be added to." });
            return {
                kind: "sop_suggestion", op: null, title: only ? `Add to ${clip(only.title, 60)}` : "SOP suggestion", flags,
                payload: { doc_id: only?.id ?? null, doc_title: only?.title ?? null, candidates: c.knowledgeDocs, proposed_markdown: clip(text, 3000), rationale: `From the playbook rule "${clip(rule.title, 60)}": ${clip(fill(a.rationale).text, 200)}` },
            };
        }

        case "memory_proposal":
            return { kind: "memory_proposal", op: null, title: clip(fill(a.title).text, 120), flags: [], payload: { title: clip(fill(a.title).text, 120), body: clip(fill(a.body).text, 500), scope: "user", entity: c.person ? { type: "person", id: c.person.id } : null } };
    }
}
