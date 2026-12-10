/**
 * Pure helpers of the unified inbox screen (no React, no network), so the rules that matter are unit tested:
 * the views and their keys, what a row says, how the keyboard maps to actions (and that no key ever sends), windowing for the long
 * list, grouping messages by day, snooze presets and the one time import of the old browser-only read marks.
 */

import type { InboxCounts, InboxItem, InboxView, IntentLabel } from "@/lib/api/inbox-api";

// ------------------------------------------------------------------------------------------------------------------ views

export interface ViewMeta {
  id: InboxView;
  label: string;
  /** the digit key that switches to it */
  key: string;
  empty: { title: string; body: string };
}

export const VIEWS: ViewMeta[] = [
  { id: "needs_reply", label: "Needs reply", key: "1", empty: { title: "No one is waiting for you", body: "New replies from LinkedIn and your mailboxes land here. Start a campaign or check Waiting on them to nudge someone." } },
  { id: "bot_drafts", label: "Bot drafts", key: "2", empty: { title: "No bot drafts to review", body: "When the bot writes a reply that needs your eyes, it waits here. You approve, edit or discard it." } },
  { id: "waiting", label: "Waiting on them", key: "3", empty: { title: "Nobody is keeping you waiting", body: "Conversations where you wrote last show up here, with how long ago." } },
  { id: "snoozed", label: "Snoozed", key: "4", empty: { title: "Nothing is snoozed", body: "Snooze a conversation and it returns to Needs reply at the time you choose." } },
  { id: "done", label: "Done", key: "5", empty: { title: "Nothing is done yet", body: "Archived conversations live here. Archiving never touches LinkedIn or your mailbox." } },
  { id: "all", label: "All", key: "6", empty: { title: "The inbox is empty", body: "Conversations appear once people reply to your campaigns or write to a connected mailbox." } },
];

export const viewByKey = (key: string): ViewMeta | undefined => VIEWS.find((v) => v.key === key);
export const countFor = (counts: InboxCounts | undefined, view: InboxView): number => counts?.[view] ?? 0;

// ------------------------------------------------------------------------------------------------------------------ intents

export const INTENT_META: Record<IntentLabel, { text: string; tone: "good" | "info" | "warn" | "muted" }> = {
  wants_meeting: { text: "Wants a meeting", tone: "good" },
  question: { text: "Question", tone: "info" },
  interested: { text: "Interested", tone: "good" },
  not_now: { text: "Not now", tone: "warn" },
  not_interested: { text: "Not interested", tone: "muted" },
  out_of_office: { text: "Out of office", tone: "muted" },
  referral: { text: "Referral", tone: "info" },
};

// ------------------------------------------------------------------------------------------------------------------ row text

/** "now", "5m", "3h", "2d", then a date. Short on purpose: it sits in the corner of a row. */
export function relativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  const date = new Date(t);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "2-digit" } : {}) });
}

/** How long we have been waiting, for the Waiting on them view: "3 days", "5 hours". */
export function waitingFor(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const h = Math.floor((now - t) / 3_600_000);
  if (h < 1) return "under an hour";
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.floor(h / 24);
  return `${d} days`;
}

/** The row preview: what they said, or "You: ..." / "Bot: ..." for ours. A reply whose text was not stored says so plainly. */
export function previewLine(item: Pick<InboxItem, "last_message" | "channel" | "subject">): string {
  const { text, from } = item.last_message;
  const body = (text || "").replace(/\s+/g, " ").trim();
  if (item.channel === "email" && item.subject && !body) return item.subject;
  const base = body || (from === "them" ? "Replied (open to read)" : "Message sent");
  if (from === "us") return `You: ${base}`;
  if (from === "bot") return `Bot: ${base}`;
  return base;
}

export const channelLabel = (c: InboxItem["channel"]) => (c === "email" ? "Email" : "LinkedIn");

/** The chips a row may show: only the ones that carry a decision (design doc section 4). */
export function rowChips(item: InboxItem): { id: string; text: string; tone: "primary" | "hot" | "good" | "info" | "warn" | "muted" }[] {
  const chips: { id: string; text: string; tone: "primary" | "hot" | "good" | "info" | "warn" | "muted" }[] = [];
  if (item.bot_draft_id) chips.push({ id: "draft", text: "Bot draft", tone: "primary" });
  if (item.intent) chips.push({ id: "intent", text: INTENT_META[item.intent.label].text, tone: INTENT_META[item.intent.label].tone });
  if (item.lead.hot) chips.push({ id: "hot", text: "Hot", tone: "hot" });
  if (item.meeting) chips.push({ id: "meeting", text: "Meeting booked", tone: "good" });
  return chips;
}

// ------------------------------------------------------------------------------------------------------------------ selection

export function stepSelection(ids: string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i === -1) return delta === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[Math.min(ids.length - 1, Math.max(0, i + delta))]!;
}

/** After removing `id` from view, the neighbour to open next: the one below, else the one above, else none. */
export function neighbourAfterRemoval(ids: string[], id: string): string | null {
  const i = ids.indexOf(id);
  if (i === -1) return null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

/** Shift click: every id between the anchor and the target, in list order, inclusive. */
export function rangeBetween(ids: string[], anchor: string | null, target: string): string[] {
  const a = anchor ? ids.indexOf(anchor) : -1;
  const b = ids.indexOf(target);
  if (b === -1) return [];
  if (a === -1) return [target];
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return ids.slice(lo, hi + 1);
}

// ------------------------------------------------------------------------------------------------------------------ keyboard

export type InboxAction =
  | { type: "next" } | { type: "prev" } | { type: "open" } | { type: "reply" } | { type: "archive" } | { type: "snooze" } | { type: "unread" }
  | { type: "assign" } | { type: "toggle-context" } | { type: "triage" } | { type: "view"; view: InboxView } | { type: "search" } | { type: "help" }
  | { type: "select" } | { type: "escape" };

export interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  repeat?: boolean;
}

export interface KeyContext {
  /** focus is in a text field, the composer or an editor */
  typing: boolean;
  /** a dialog, sheet or menu is open */
  modalOpen: boolean;
}

/**
 * What a key press does in the inbox list and thread. NOTHING here sends a message: the only way to send is the Send button or
 * Cmd/Ctrl+Enter inside the focused composer (handled by the composer itself, never by this layer), so no key maps to a send action.
 * Plain keys do nothing while typing or behind a dialog, and any chord with Cmd, Ctrl or Alt is left to the browser and the app.
 */
export function resolveShortcut(e: KeyLike, ctx: KeyContext): InboxAction | null {
  if (e.defaultPrevented || e.repeat) return null;
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  if (ctx.typing) return null;
  if (ctx.modalOpen) return null;
  const k = e.key;
  switch (k) {
    case "j": case "ArrowDown": return { type: "next" };
    case "k": case "ArrowUp": return { type: "prev" };
    case "Enter": return { type: "open" };
    case "r": return { type: "reply" };
    case "e": return { type: "archive" };
    case "s": return { type: "snooze" };
    case "u": return { type: "unread" };
    case "a": return { type: "assign" };
    case "i": return { type: "toggle-context" };
    case "t": return { type: "triage" };
    case "x": return { type: "select" };
    case "/": return { type: "search" };
    case "?": return { type: "help" };
    case "Escape": return { type: "escape" };
    default: {
      const v = viewByKey(k);
      return v ? { type: "view", view: v.id } : null;
    }
  }
}

/** The keyboard map shown by "?". `mod` renders as Cmd or Ctrl. */
export const KEY_MAP: { group: string; rows: { keys: string[]; label: string }[] }[] = [
  { group: "Move", rows: [{ keys: ["J"], label: "Next conversation" }, { keys: ["K"], label: "Previous conversation" }, { keys: ["Enter"], label: "Open the conversation" }, { keys: ["X"], label: "Select for a bulk action" }, { keys: ["/"], label: "Search" }] },
  { group: "Act", rows: [{ keys: ["R"], label: "Reply (focus the composer)" }, { keys: ["E"], label: "Archive" }, { keys: ["S"], label: "Snooze" }, { keys: ["U"], label: "Mark unread" }, { keys: ["A"], label: "Assign" }] },
  { group: "Views", rows: [{ keys: ["1", "6"], label: "Switch view: Needs reply, Bot drafts, Waiting, Snoozed, Done, All" }, { keys: ["I"], label: "Show or hide the context panel" }, { keys: ["T"], label: "Triage mode" }, { keys: ["?"], label: "This map" }] },
  { group: "Send", rows: [{ keys: ["mod", "Enter"], label: "Send, only while the cursor is in the message box" }] },
];

// ------------------------------------------------------------------------------------------------------------------ windowing

/** Which rows of a fixed height list to render for the scroll position (with some overscan above and below). */
export function windowRange(scrollTop: number, viewport: number, rowHeight: number, total: number, overscan = 6): { start: number; end: number } {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(viewport, rowHeight) / rowHeight);
  return { start: Math.max(0, first - overscan), end: Math.min(total, first + visible + overscan) };
}

// ------------------------------------------------------------------------------------------------------------------ thread

export function dayLabel(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: diff < 7 ? "long" : undefined, month: "short", day: "numeric", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

export interface ThreadMessage {
  id: string;
  text: string;
  at: string;
  mine: boolean;
  bot: boolean;
}

export function groupByDay(messages: ThreadMessage[], now: number = Date.now()): { label: string; messages: ThreadMessage[] }[] {
  const groups: { label: string; messages: ThreadMessage[] }[] = [];
  for (const m of messages) {
    const label = dayLabel(m.at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.messages.push(m);
    else groups.push({ label, messages: [m] });
  }
  return groups;
}

/** The AI summary strip is for threads longer than 6 messages (design doc section 6). */
export const SUMMARY_MIN_MESSAGES = 7;

// ------------------------------------------------------------------------------------------------------------------ snooze

export interface SnoozePreset {
  id: string;
  label: string;
  at: Date;
}

export function snoozePresets(now: Date = new Date()): SnoozePreset[] {
  const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x; };
  const out: SnoozePreset[] = [];
  const laterToday = at(now, 17);
  if (laterToday.getTime() - now.getTime() > 60 * 60_000) out.push({ id: "later", label: "Later today, 5 pm", at: laterToday });
  const tomorrow = at(new Date(now.getTime() + 86_400_000), 9);
  out.push({ id: "tomorrow", label: "Tomorrow, 9 am", at: tomorrow });
  const nextMon = new Date(now);
  nextMon.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7));
  out.push({ id: "monday", label: "Next Monday, 9 am", at: at(nextMon, 9) });
  const week = at(new Date(now.getTime() + 7 * 86_400_000), 9);
  out.push({ id: "week", label: "In a week", at: week });
  return out;
}

// ------------------------------------------------------------------------------------------------------------------ one time read import

/**
 * The old inbox kept "opened at" per lead in this browser (localStorage `gp_inbox_read:<workspace>`, key = lead id). The server now owns read
 * state. The first time the new inbox loads, the conversations the browser had already opened (and nothing newer arrived since) are marked
 * read on the server, so nobody sees a wall of unread dots. Returns the conversation ids to mark read.
 */
export function readMarksToImport(items: Pick<InboxItem, "id" | "unread" | "lead" | "last_message">[], localMap: Record<string, string>): string[] {
  const out: string[] = [];
  for (const it of items) {
    if (!it.unread || !it.lead.id) continue;
    const openedAt = localMap[it.lead.id];
    if (!openedAt) continue;
    if (new Date(openedAt).getTime() >= new Date(it.last_message.at).getTime()) out.push(it.id);
  }
  return out;
}

/** Counts shown on the rail: 99+ at most, nothing for zero. */
export const badgeText = (n: number): string => (n <= 0 ? "" : n > 99 ? "99+" : String(n));

// ------------------------------------------------------------------------------------------------------------------ AI reply drafts

/** What the composer says when "Suggest" fails: the server's own sentence when it sent one, a plain one otherwise. Never a bare status code. */
export function describeSuggestError(err: unknown): { message: string; needsAccount: boolean } {
  const e = err as { message?: unknown; status?: unknown; code?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : null;
  const status = typeof e?.status === "number" ? e.status : null;
  const needsAccount = code === "no_account" || code === "account_removed" || code === "account_needs_reconnect";
  const raw = typeof e?.message === "string" ? e.message.trim() : "";
  // apiJson's fallback sentence for a response with no message
  const generic = raw === "" || /^Request failed \(\d+\)$/.test(raw);
  if (!generic && status !== null) return { message: raw, needsAccount };
  if (status === null && raw !== "" && !/failed to fetch|networkerror|load failed/i.test(raw)) return { message: raw, needsAccount };
  if (status === null) return { message: "Could not reach Plutomis. Check your connection and try again.", needsAccount: false };
  if (status === 401 || status === 403) return { message: "You do not have permission to draft replies here.", needsAccount: false };
  if (status === 404) return { message: "This conversation could not be found. It may have been removed. Refresh the inbox.", needsAccount: false };
  if (status === 429) return { message: "Too many requests. Wait a minute and try again.", needsAccount: false };
  return { message: "Drafting replies failed on our side. Try again in a moment.", needsAccount: false };
}
