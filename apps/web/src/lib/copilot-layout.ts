/**
 * Pure helpers for Pluto full page: the conversation history rail (search, grouping by day), the focus mode preference,
 * the deep link params and the rail defaults. No React and no DOM, so they are unit tested on their own.
 */

export const COPILOT_COLUMN_MAX_PX = 880;

export interface ConversationLike {
  id: string;
  title: string;
  updated_at: string;
}

export interface ConversationGroup<T extends ConversationLike = ConversationLike> {
  key: "today" | "yesterday" | "week" | "month" | "older";
  label: string;
  items: T[];
}

const GROUP_LABEL: Record<ConversationGroup["key"], string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "Previous 7 days",
  month: "Previous 30 days",
  older: "Older",
};
const GROUP_ORDER: ConversationGroup["key"][] = ["today", "yesterday", "week", "month", "older"];
const DAY_MS = 86_400_000;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Which bucket a timestamp falls in, by local calendar day (not by hours ago). A bad timestamp counts as older. */
export function dayBucket(iso: string, now: Date = new Date()): ConversationGroup["key"] {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "older";
  const days = Math.round((startOfDay(now) - startOfDay(new Date(t))) / DAY_MS);
  if (days <= 0) return "today"; // a clock a little ahead of the server still reads as today
  if (days === 1) return "yesterday";
  if (days <= 7) return "week";
  if (days <= 30) return "month";
  return "older";
}

/** Newest first inside each group; empty groups are left out. */
export function groupConversationsByDay<T extends ConversationLike>(items: T[], now: Date = new Date()): ConversationGroup<T>[] {
  const buckets = new Map<ConversationGroup["key"], T[]>();
  for (const item of items) {
    const key = dayBucket(item.updated_at, now);
    const list = buckets.get(key);
    if (list) list.push(item);
    else buckets.set(key, [item]);
  }
  return GROUP_ORDER.filter((k) => buckets.has(k)).map((key) => ({
    key,
    label: GROUP_LABEL[key],
    items: [...buckets.get(key)!].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)),
  }));
}

/** Case insensitive title search; an empty query keeps everything. */
export function filterConversations<T extends ConversationLike>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((c) => c.title.toLowerCase().includes(q));
}

/* ----- focus mode ----- */

export const COPILOT_FOCUS_KEY = "gp_copilot_focus";
export const focusStorageKey = (userId: string | null | undefined) => `${COPILOT_FOCUS_KEY}:${userId ?? "anon"}`;

export const parseFocusFlag = (raw: unknown): boolean => raw === "1" || raw === "true" || raw === true;

type KV = Pick<Storage, "getItem" | "setItem">;
const defaultStorage = (): KV | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** The remembered choice for this person; a blocked or missing storage means "off". */
export function readFocusPreference(userId: string | null | undefined, storage: KV | null = defaultStorage()): boolean {
  try {
    return parseFocusFlag(storage?.getItem(focusStorageKey(userId)));
  } catch {
    return false;
  }
}

export function writeFocusPreference(userId: string | null | undefined, on: boolean, storage: KV | null = defaultStorage()): void {
  try {
    storage?.setItem(focusStorageKey(userId), on ? "1" : "0");
  } catch {
    /* the choice lasts until reload */
  }
}

/** ?focus=1 turns it on and ?focus=0 turns it off; anything else leaves the remembered choice alone. */
export function focusFromSearch(search: string): boolean | null {
  const v = new URLSearchParams(search).get("focus");
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return null;
}

export const isCopilotPath = (pathname: string) => pathname === "/copilot" || pathname.startsWith("/copilot/");

/** Focus mode only hides the app chrome on Pluto page itself; every other page keeps its sidebar and top bar. */
export function focusActive(pathname: string, preference: boolean): boolean {
  return preference && isCopilotPath(pathname);
}

/* ----- deep link ----- */

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const conversationFromSearch = (search: string): string | null => {
  const v = new URLSearchParams(search).get("conversation");
  return v && CONVERSATION_ID.test(v) ? v : null;
};

/** The search string with ?conversation set to the id (or removed for null), keeping every other param. */
export function withConversation(search: string, id: string | null): string {
  const params = new URLSearchParams(search);
  if (id) params.set("conversation", id);
  else params.delete("conversation");
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** The full page link for a conversation: the panel's expand button and "open in a new tab" use it. */
export const copilotPageUrl = (conversationId: string | null | undefined): string =>
  conversationId && CONVERSATION_ID.test(conversationId) ? `/copilot?conversation=${conversationId}` : "/copilot";

/* ----- the side rails ----- */

/** Wide screens start with the briefing and approvals rail open; a deep link to one of them always opens it. */
export function defaultRightRailOpen(viewportWidth: number, deepLinked: boolean): boolean {
  return deepLinked || viewportWidth >= 1536;
}
