/**
 * Pure helpers for the Messages page and RecordComments: grouping, the @mention round trip between what a person
 * types (`@Name`) and what is stored (`[Name](gp:user/<id>)`), and splitting stored text into renderable parts.
 */

import { parseRefs, serializeRef } from "@plutomis/shared-constants";
import type { CommsMessage, Conversation } from "@/lib/api/comms-api";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";

export type PickedMentions = Map<string, string>; // display name -> user id

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Typed text + the people picked from the @ list -> stored markdown. Longest names first so "Ann Lee" beats "Ann". */
export function toStored(text: string, picked: PickedMentions): string {
  let out = text.trim();
  const names = [...picked.keys()].sort((a, b) => b.length - a.length);
  for (const name of names) {
    const ref = serializeRef({ type: "user", id: picked.get(name)!, label: name });
    out = out.replace(new RegExp(`@${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, "gu"), () => ref);
  }
  return out;
}

/** Stored markdown -> what the editor shows (`@Name`) and the picks to restore, for editing a message. */
export function toEditable(body: string): { text: string; picked: PickedMentions } {
  const picked: PickedMentions = new Map();
  let text = "";
  let cursor = 0;
  for (const ref of parseRefs(body)) {
    text += body.slice(cursor, ref.start);
    if (ref.type === "user") {
      picked.set(ref.label, ref.id);
      text += `@${ref.label}`;
    } else {
      text += ref.raw; // other references stay as they are
    }
    cursor = ref.end;
  }
  return { text: text + body.slice(cursor), picked };
}

export type BodyPart =
  | { kind: "text"; text: string }
  | { kind: "user"; id: string; label: string }
  | { kind: "record"; type: string; id: string; label: string }
  | { kind: "agent"; text: string };

const AGENT = /(^|[\s(])(@agent)\b/gi;

/** Splits stored text into plain runs, references and `@agent` markers. */
export function splitBody(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    let last = 0;
    for (const m of text.matchAll(AGENT)) {
      const start = (m.index ?? 0) + m[1]!.length;
      if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
      parts.push({ kind: "agent", text: m[2]! });
      last = start + m[2]!.length;
    }
    if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  };
  let cursor = 0;
  for (const ref of parseRefs(body)) {
    pushText(body.slice(cursor, ref.start));
    parts.push(ref.type === "user" ? { kind: "user", id: ref.id, label: ref.label } : { kind: "record", type: ref.type, id: ref.id, label: ref.label });
    cursor = ref.end;
  }
  pushText(body.slice(cursor));
  return parts;
}

/** In-app path for a mentioned record, or null when the type has no page. */
export function recordHref(type: string, id: string): string | null {
  const q = encodeURIComponent(id);
  if (type === "campaign") return `/campaigndetails?id=${q}`;
  if (type === "lead_sheet") return `/lead-sheets/${q}`;
  if (type === "lead") return `/leads?lead=${q}`;
  return null;
}

const GROUP_WINDOW_MS = 5 * 60_000;

export interface MessageRun {
  /** local calendar day, "YYYY-MM-DD" */
  day: string;
  items: { message: CommsMessage; showHeader: boolean }[];
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** created_at is UTC without a zone from the API; accept both shapes. */
export function parseTime(value: string | null): Date {
  if (!value) return new Date(0);
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : value.replace(" ", "T") + "Z");
}

/** Oldest-first messages grouped by day; a header is shown when the author or the day changes or after a 5 minute gap. */
export function groupMessages(messages: CommsMessage[]): MessageRun[] {
  const runs: MessageRun[] = [];
  let prev: CommsMessage | null = null;
  for (const message of messages) {
    const at = parseTime(message.created_at);
    const day = dayKey(at);
    let run = runs[runs.length - 1];
    if (!run || run.day !== day) {
      run = { day, items: [] };
      runs.push(run);
      prev = null;
    }
    const sameAuthor = prev && prev.author_user_id === message.author_user_id && prev.author_kind === message.author_kind && !prev.deleted;
    const close = prev ? at.getTime() - parseTime(prev.created_at).getTime() < GROUP_WINDOW_MS : false;
    run.items.push({ message, showHeader: !(sameAuthor && close) });
    prev = message;
  }
  return runs;
}

/** "Today", "Yesterday" or a date. */
export function dayLabel(day: string, now = new Date()): string {
  if (day === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day === dayKey(yesterday)) return "Yesterday";
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: y === now.getFullYear() ? undefined : "numeric" });
}

/** Title for a conversation: #channel, or the other people of a DM. */
export function conversationTitle(c: Pick<Conversation, "kind" | "name" | "member_ids">, members: WorkspaceMember[], me: string | null): string {
  if (c.kind === "channel") return c.name ?? "channel";
  const others = (c.member_ids ?? []).filter((id) => id !== me);
  if (others.length === 0) return "Just you";
  return others.map((id) => members.find((m) => m.user_id === id)?.name ?? "Member").join(", ");
}
