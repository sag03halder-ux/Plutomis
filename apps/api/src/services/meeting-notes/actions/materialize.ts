/**
 * From a validated model proposal to a stored action. This is where the safety rules live:
 *
 *   - nothing from the transcript is trusted as an id, a recipient, a date or a price: the recipient is the booking's confirmed attendee address, ids
 *     are records of this workspace the server loaded itself, dates are "days from now" or words resolved with lib/bot-dates, prices are the amounts
 *     of pricing items the workspace marked quotable (the model names the item by its number)
 *   - any amount in text that goes to a person or to the bot's knowledge that no quotable item backs gets a "check this" flag with the call timestamps
 *   - a proposal without evidence (a real moment of the call) is dropped
 */
import { constraintAllows, constraintToWindows, resolveDatePhrase } from "../../../lib/bot-dates.js";
import {
    amountsBacked, dedupeKey, numbersBacked, dueAtFromDays, evidenceOf, forbiddenHit, futureDateFromDays, mentionsAmount, stripUrls, type ActionKind, type Proposal,
} from "../../../lib/meeting-note-actions.js";
import { computeSlots } from "../../booking/slots.service.js";
import { loadMeetingType } from "../../booking/meeting-types.service.js";
import type { ActionContext } from "./context.js";

export type Flag = {
    code: "unverified_amounts" | "no_priced_items" | "no_confirmed_email" | "no_channel" | "choose_doc" | "date_unclear" | "no_slots" | "no_template";
    /** check: the person has to tick "I checked" before approving; info: only explains */
    severity: "check" | "info";
    message: string;
    items?: string[];
    at?: number[];
};

export type Stored = {
    kind: ActionKind;
    title: string;
    payload: Record<string, any>;
    evidence: number[];
    flags: Flag[];
    confidence: number | null;
    dedupe: string;
};
export type Dropped = { drop: string };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const PRIORITY: Record<string, number> = { none: 0, high: 2, medium: 3, low: 4 };
const ONE_DAY = 86_400_000;

type MaterialCtx = { now: number; durationMs: number };

/** Amounts written in `text` that no quotable item backs, as a flag (or none). */
export function amountFlag(text: string, c: ActionContext, evidence: number[], extra: { text: string; ms: number[] }[] = []): Flag | null {
    const allowed = c.quotable.map((q) => q.amount_text);
    const loose = extra.filter((e) => !numbersBacked(e.text, allowed));
    const textBad = mentionsAmount(text) && !amountsBacked(text, allowed);
    if (!textBad && loose.length === 0) return null;
    const items = [...(textBad ? (text.match(/(?:[$€£₹¥]\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:k|m)?\s?(?:usd|eur|gbp|inr|dollars?|euros?|pounds?|rupees?)\b|\b\d[\d.,]*\s?(?:per|\/)\s?(?:month|mo|year|yr|seat|user)\b)/gi) ?? []) : []), ...loose.map((l) => l.text)].map((s) => s.trim()).filter(Boolean);
    const at = [...new Set([...evidence, ...loose.flatMap((l) => l.ms)])].slice(0, 6);
    return { code: "unverified_amounts", severity: "check", message: "This mentions an amount that is not one of your quotable pricing items. Check it before you approve.", items: [...new Set(items)].slice(0, 6), at };
}

const confidenceOf = (p: Proposal) => (typeof p.confidence === "number" ? Math.round(p.confidence * 100) / 100 : null);

export async function materialize(p: Proposal, c: ActionContext, m: MaterialCtx): Promise<Stored | Dropped> {
    const evidence = evidenceOf(p, m.durationMs);
    if (evidence.length === 0) return { drop: "no_evidence" };
    const confidence = confidenceOf(p);
    if (confidence !== null && confidence < 0.25) return { drop: "low_confidence" };
    const base = { evidence, confidence };
    const flags: Flag[] = [];

    switch (p.kind) {
        case "task": {
            const dueAt = p.due_in_days !== undefined ? dueAtFromDays(m.now, p.due_in_days) : null;
            return {
                kind: "task", title: clip(p.title, 200), ...base, flags,
                payload: {
                    title: clip(p.title, 200), description: p.description ? clip(p.description, 600) : null, due_at: dueAt ? dueAt.toISOString() : null,
                    priority: p.priority ? PRIORITY[p.priority] : null, assignee_user_id: c.note.created_by, lead_id: c.lead?.id ?? null,
                },
                dedupe: dedupeKey("task", p.title),
            };
        }

        case "followup_message": {
            const body0 = stripUrls(p.body).text;
            if (body0.length < 20) return { drop: "too_short" };
            const hit = forbiddenHit(body0, c.voice?.forbiddenWords ?? null) ?? c.bannedTopics.find((t) => t.length >= 3 && body0.toLowerCase().includes(t.toLowerCase())) ?? null;
            if (hit) return { drop: "forbidden_word" };
            const emailOk = !!c.booking?.email_confirmed;
            const chat = !!c.lead?.chat_id && !!c.lead?.campaign_id;
            let channel: "email" | "linkedin" | "copy";
            if (p.channel === "email") channel = "email";
            else channel = chat ? "linkedin" : emailOk ? "email" : "copy";
            const body = clip(body0, channel === "linkedin" ? 1500 : 2500);
            const to = channel === "email" && emailOk ? c.booking!.attendee_email : null;
            if (channel === "email" && !emailOk) flags.push({ code: "no_confirmed_email", severity: "check", message: "There is no confirmed email address for this person, so the draft will have no recipient. Add the address yourself." });
            if (channel === "copy") flags.push({ code: "no_channel", severity: "info", message: "There is no confirmed email and no LinkedIn chat for this person. Copy the text and send it your own way." });
            const f = amountFlag(body, c, evidence);
            if (f) flags.push(f);
            const subject = channel === "email" ? clip(stripUrls(p.subject ?? "").text || "Following up on our call", 150) : null;
            return {
                kind: "followup_message", title: channel === "linkedin" ? "LinkedIn follow-up" : "Follow-up email", ...base, flags,
                payload: { channel, to, to_name: c.booking?.attendee_name ?? c.lead?.name ?? null, subject, body, lead_id: c.lead?.id ?? null },
                dedupe: dedupeKey("followup_message", channel, body.slice(0, 120)),
            };
        }

        case "quotation": {
            if (!c.person && c.deals.length === 0) return { drop: "no_record" };
            const items: { id: string; name: string; amount_text: string; quantity: number }[] = [];
            for (const it of p.items) {
                const q = c.quotable[it.price_ref - 1];
                if (q && !items.some((x) => x.id === q.id)) items.push({ id: q.id, name: q.title, amount_text: q.amount_text, quantity: it.quantity });
            }
            const loose = p.mentioned_amounts.map((a) => ({ text: a.text, ms: evidenceOf({ at: a.at }, m.durationMs) }));
            const f = amountFlag(p.scope_note ?? "", c, evidence, loose);
            if (f) flags.push(f);
            if (items.length === 0) flags.push({ code: "no_priced_items", severity: "check", message: "None of your quotable pricing items match this quote, so it has no price lines. Fill the prices in yourself.", at: evidence });
            if (!c.quoteTemplate) flags.push({ code: "no_template", severity: "info", message: 'No document titled "Quote template" exists, so the built-in starter is used.' });
            const deal = c.deals[0] ?? null;
            const who = c.person?.full_name ?? c.lead?.name ?? c.booking?.attendee_name ?? "";
            return {
                kind: "quotation", title: `Quote${who ? ` for ${clip(who, 60)}` : ""}`, ...base, flags,
                payload: {
                    items, scope_note: p.scope_note ? clip(p.scope_note, 600) : null, template_doc_id: c.quoteTemplate?.id ?? null, template_title: c.quoteTemplate?.title ?? null,
                    deal_id: deal?.id ?? null, deal_title: deal?.title ?? null, person_id: c.person?.id ?? null, client_name: who || null,
                },
                dedupe: dedupeKey("quotation", items.map((i) => i.id).sort().join(","), p.scope_note ?? ""),
            };
        }

        case "next_meeting": {
            const b = c.booking;
            if (!b) return { drop: "no_booking" };
            let mt;
            try {
                mt = await loadMeetingType(c.workspaceId, b.meeting_type_id);
            } catch {
                return { drop: "no_meeting_type" };
            }
            if (!Number(mt.is_active) || mt.link_only_url) return { drop: "meeting_type_unavailable" };
            const tz = b.timezone || "UTC";
            const resolved = p.when_text ? resolveDatePhrase(p.when_text, { now: m.now, tz }) : ({ status: "none" } as const);
            let windows: [number, number][] = [];
            let when: "ok" | "ambiguous" | "none" = resolved.status === "ok" ? "ok" : resolved.status === "ambiguous" ? "ambiguous" : "none";
            if (resolved.status === "ok") windows = constraintToWindows(resolved.constraint, m.now, { fallbackDays: 14, maxDays: 45 });
            if (windows.length === 0) {
                windows = [[m.now, m.now + 14 * ONE_DAY]];
                if (when === "ok") when = "none";
            }
            const from = Math.min(...windows.map((w) => w[0]));
            const to = Math.min(Math.max(...windows.map((w) => w[1])), from + 45 * ONE_DAY);
            const slots = await previewSlots(c, mt, { from, to, now: m.now, constraint: resolved.status === "ok" ? resolved.constraint : null });
            if (!c.booking?.email_confirmed) flags.push({ code: "no_confirmed_email", severity: "info", message: "A meeting can only be booked once the attendee's email address is confirmed. You can create a booking link instead." });
            if (p.when_text && when !== "ok") flags.push({ code: "date_unclear", severity: "info", message: `"${clip(p.when_text, 80)}" could not be turned into a date, so these are the next free times.` });
            if (slots.length === 0) flags.push({ code: "no_slots", severity: "info", message: "No free times were found in that window. Create a booking link or pick another day." });
            return {
                kind: "next_meeting", title: "Next meeting", ...base, flags,
                payload: {
                    meeting_type_id: mt.id, meeting_type_name: mt.name, host_user_id: b.host_user_id, duration_min: Number(mt.duration_min), when_text: p.when_text ?? null, when,
                    purpose: p.purpose ?? null, timezone: tz, slots, can_book: !!b.email_confirmed, can_link: !!c.lead, attendee_name: b.attendee_name,
                },
                dedupe: dedupeKey("next_meeting", p.when_text ?? "", p.purpose ?? ""),
            };
        }

        case "crm_update": {
            const deal = c.deals[0] ?? null;
            if (p.op === "note") {
                const note = (p.note ?? "").trim();
                if (!note) return { drop: "empty" };
                const target = deal ? { type: "deal", id: deal.id, label: deal.title } : c.person ? { type: "person", id: c.person.id, label: c.person.full_name } : null;
                if (!target) return { drop: "no_record" };
                return { kind: "crm_update", title: `Note on ${clip(target.label, 60)}`, ...base, flags, payload: { op: "note", entity_type: target.type, entity_id: target.id, entity_label: target.label, note: clip(note, 1000) }, dedupe: dedupeKey("crm_update", "note", note) };
            }
            if (p.op === "stage") {
                if (!deal) return { drop: "no_deal" };
                const stage = c.openStages.find((s) => s.name.toLowerCase() === (p.stage_name ?? "").trim().toLowerCase());
                if (!stage || stage.id === deal.stage_id) return { drop: "stage_unknown" };
                return { kind: "crm_update", title: `Move ${clip(deal.title, 50)} to ${stage.name}`, ...base, flags, payload: { op: "stage", deal_id: deal.id, deal_title: deal.title, stage_id: stage.id, stage_name: stage.name, from_stage_id: deal.stage_id, from_stage_name: deal.stage_name }, dedupe: dedupeKey("crm_update", "stage", deal.id, stage.id) };
            }
            if (p.op === "expected_close") {
                if (!deal || !p.in_days) return { drop: "no_deal" };
                const date = futureDateFromDays(m.now, p.in_days);
                return { kind: "crm_update", title: `Expected close ${date}`, ...base, flags, payload: { op: "expected_close", deal_id: deal.id, deal_title: deal.title, expected_close: date, previous: deal.expected_close }, dedupe: dedupeKey("crm_update", "expected_close", deal.id) };
            }
            if (p.op === "field") {
                if (!c.person) return { drop: "no_record" };
                const def = c.personProps.find((d) => d.label.toLowerCase() === (p.field_label ?? "").trim().toLowerCase());
                const raw = (p.field_value ?? "").trim();
                if (!def || !raw) return { drop: "field_unknown" };
                let value: string | number = raw;
                if (def.data_type === "number") {
                    const n = Number(raw.replace(/[, ]/g, ""));
                    if (!Number.isFinite(n)) return { drop: "field_value" };
                    value = n;
                }
                return { kind: "crm_update", title: `${def.label}: ${clip(String(value), 40)}`, ...base, flags, payload: { op: "field", person_id: c.person.id, person_name: c.person.full_name, property_id: def.id, label: def.label, data_type: def.data_type, value }, dedupe: dedupeKey("crm_update", "field", def.id) };
            }
            // create_deal
            if (!c.person || c.deals.length > 0) return { drop: "deal_exists" };
            const title = clip((p.deal_title ?? "").trim() || `${c.person.full_name}`, 120);
            return { kind: "crm_update", title: `Create deal ${clip(title, 60)}`, ...base, flags, payload: { op: "create_deal", person_id: c.person.id, person_name: c.person.full_name, title, owner_user_id: c.note.created_by }, dedupe: dedupeKey("crm_update", "create_deal", c.person.id) };
        }

        case "sop_update": {
            const text = p.proposed_markdown;
            const f = amountFlag(text, c, evidence);
            if (f) flags.push(f);
            const only = c.knowledgeDocs.length === 1 ? c.knowledgeDocs[0] : null;
            if (!only) flags.push({ code: "choose_doc", severity: "check", message: "Choose the document this should be added to." });
            return {
                kind: "sop_update", title: only ? `Add to ${clip(only.title, 60)}` : "Playbook update", ...base, flags,
                payload: { doc_id: only?.id ?? null, doc_title: only?.title ?? null, candidates: c.knowledgeDocs, proposed_markdown: text, rationale: p.rationale },
                dedupe: dedupeKey("sop_update", text.slice(0, 120)),
            };
        }

        case "knowledge_item": {
            const body = stripUrls(p.body).text;
            if (!body) return { drop: "empty" };
            const f = amountFlag(`${p.title}\n${body}`, c, evidence);
            if (f) flags.push(f);
            return {
                kind: "knowledge_item", title: clip(p.title, 120), ...base, flags,
                payload: { item_kind: p.item_kind, title: clip(p.title, 300), body, campaign_id: c.lead?.campaign_id ?? null },
                dedupe: dedupeKey("knowledge_item", p.item_kind, p.title),
            };
        }

        case "memory": {
            return {
                kind: "memory", title: clip(p.title, 120), ...base, flags,
                payload: { title: clip(p.title, 120), body: clip(p.body, 500), scope: "user", entity: c.person ? { type: "person", id: c.person.id } : null },
                dedupe: dedupeKey("memory", p.title),
            };
        }
    }
}

type MeetingType = Awaited<ReturnType<typeof loadMeetingType>>;

/** Up to three free times, on different days when there are several, inside the window the lead named. */
export async function previewSlots(c: ActionContext, mt: MeetingType, o: { from: number; to: number; now: number; constraint: any | null }): Promise<{ starts_at: string; ends_at: string }[]> {
    try {
        const res = await computeSlots({ workspaceId: c.workspaceId, host: c.booking!.host_user_id, meetingType: mt as any, from: o.from, to: o.to, attendeeTimezone: c.booking!.timezone || "UTC", now: o.now, limit: 60, sign: false });
        if (res.mode !== "slots") return [];
        const ok = res.slots.filter((s) => !o.constraint || constraintAllows(o.constraint, Date.parse(s.starts_at), o.now));
        const out: typeof ok = [];
        const days = new Set<string>();
        for (const s of ok) {
            const day = s.starts_at.slice(0, 10);
            if (!days.has(day)) {
                days.add(day);
                out.push(s);
            }
            if (out.length === 3) break;
        }
        for (const s of ok) {
            if (out.length === 3) break;
            if (!out.includes(s)) out.push(s);
        }
        return out.sort((a, b) => a.starts_at.localeCompare(b.starts_at)).map((s) => ({ starts_at: s.starts_at, ends_at: s.ends_at }));
    } catch {
        return [];
    }
}
