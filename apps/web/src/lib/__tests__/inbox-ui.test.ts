import { describe, expect, it } from "vitest";
import type { InboxItem } from "@/lib/api/inbox-api";
import { applyPatchToItem, stillInView } from "@/hooks/useInbox";
import { splitArrivals } from "@/components/inbox/hub/ConversationListPane";
import { layoutForRoom, layoutForWidth } from "@/hooks/useBreakpoint";
import {
  KEY_MAP, VIEWS, badgeText, dayLabel, describeSuggestError, groupByDay, neighbourAfterRemoval, previewLine, rangeBetween, readMarksToImport, relativeTime, resolveShortcut, rowChips, snoozePresets, stepSelection, viewByKey, waitingFor, windowRange,
} from "@/lib/inbox-ui";

const NOW = new Date("2026-11-02T12:00:00Z").getTime();
const item = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: "li:c1", channel: "linkedin",
  lead: { id: "lead-1", name: "Mia Meeting", headline: "CTO", company: "Acme", avatar_url: null, stage: "replied", hot: false, score: null },
  last_message: { text: "Can we talk Thursday?", at: "2026-11-02T11:00:00Z", from: "them" },
  unread: true, needs_reply: true, bot_draft_id: null, intent: null, snoozed_until: null, archived: false, pinned: false, assigned_to: null, campaign: null, account: null, meeting: null, also_on: null,
  subject: null, message_count: null, chat_id: "c1", thread_id: null, ...over,
});

describe("views", () => {
  it("has the six views of the design doc, switched by the keys 1 to 6", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(["needs_reply", "bot_drafts", "waiting", "snoozed", "done", "all"]);
    expect(VIEWS.map((v) => v.key)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(viewByKey("3")?.id).toBe("waiting");
    expect(viewByKey("7")).toBeUndefined();
    for (const v of VIEWS) expect(v.empty.title.length).toBeGreaterThan(5);
  });
  it("shows no em dash in any copy", () => {
    const text = JSON.stringify([VIEWS, KEY_MAP]);
    expect(text).not.toContain("—");
  });
  it("caps the badge at 99+ and hides zero", () => {
    expect(badgeText(0)).toBe("");
    expect(badgeText(7)).toBe("7");
    expect(badgeText(150)).toBe("99+");
  });
});

describe("row text", () => {
  it("formats relative time short", () => {
    expect(relativeTime("2026-11-02T11:59:50Z", NOW)).toBe("now");
    expect(relativeTime("2026-11-02T11:55:00Z", NOW)).toBe("5m");
    expect(relativeTime("2026-11-02T09:00:00Z", NOW)).toBe("3h");
    expect(relativeTime("2026-10-31T12:00:00Z", NOW)).toBe("2d");
    expect(relativeTime(null, NOW)).toBe("");
    expect(waitingFor("2026-10-30T12:00:00Z", NOW)).toBe("3 days");
    expect(waitingFor("2026-11-02T11:30:00Z", NOW)).toBe("under an hour");
  });
  it("prefixes our messages and says plainly when a reply has no stored text", () => {
    expect(previewLine(item())).toBe("Can we talk Thursday?");
    expect(previewLine(item({ last_message: { text: "Sent you the deck", at: "x", from: "us" } }))).toBe("You: Sent you the deck");
    expect(previewLine(item({ last_message: { text: "Thanks!", at: "x", from: "bot" } }))).toBe("Bot: Thanks!");
    expect(previewLine(item({ last_message: { text: "", at: "x", from: "them" } }))).toBe("Replied (open to read)");
    expect(previewLine(item({ channel: "email", subject: "Pricing", last_message: { text: "", at: "x", from: "them" } }))).toBe("Pricing");
  });
  it("shows chips only when they carry a decision", () => {
    expect(rowChips(item())).toEqual([]);
    const chips = rowChips(item({ bot_draft_id: "d1", lead: { ...item().lead, hot: true }, intent: { label: "wants_meeting", reason: "x" }, meeting: { id: "m", starts_at: "x" } }));
    expect(chips.map((c) => c.id)).toEqual(["draft", "intent", "hot", "meeting"]);
    expect(chips.find((c) => c.id === "intent")?.text).toBe("Wants a meeting");
  });
});

describe("keyboard", () => {
  const free = { typing: false, modalOpen: false };
  const key = (k: string, extra: Record<string, boolean> = {}) => ({ key: k, ...extra });
  it("maps the keys of the design doc", () => {
    expect(resolveShortcut(key("j"), free)).toEqual({ type: "next" });
    expect(resolveShortcut(key("k"), free)).toEqual({ type: "prev" });
    expect(resolveShortcut(key("Enter"), free)).toEqual({ type: "open" });
    expect(resolveShortcut(key("r"), free)).toEqual({ type: "reply" });
    expect(resolveShortcut(key("e"), free)).toEqual({ type: "archive" });
    expect(resolveShortcut(key("s"), free)).toEqual({ type: "snooze" });
    expect(resolveShortcut(key("u"), free)).toEqual({ type: "unread" });
    expect(resolveShortcut(key("a"), free)).toEqual({ type: "assign" });
    expect(resolveShortcut(key("i"), free)).toEqual({ type: "toggle-context" });
    expect(resolveShortcut(key("t"), free)).toEqual({ type: "triage" });
    expect(resolveShortcut(key("/"), free)).toEqual({ type: "search" });
    expect(resolveShortcut(key("?"), free)).toEqual({ type: "help" });
    expect(resolveShortcut(key("4"), free)).toEqual({ type: "view", view: "snoozed" });
  });
  it("does nothing while typing, behind a dialog, on repeat or with a modifier", () => {
    expect(resolveShortcut(key("e"), { typing: true, modalOpen: false })).toBeNull();
    expect(resolveShortcut(key("e"), { typing: false, modalOpen: true })).toBeNull();
    expect(resolveShortcut({ key: "e", repeat: true }, free)).toBeNull();
    expect(resolveShortcut(key("e", { metaKey: true }), free)).toBeNull();
    expect(resolveShortcut(key("e", { ctrlKey: true }), free)).toBeNull();
    expect(resolveShortcut({ key: "e", defaultPrevented: true }, free)).toBeNull();
  });
  it("never sends: no key, with or without a modifier, resolves to a send action", () => {
    const keys = ["Enter", "r", "s", "e", "u", "a", "i", "t", "j", "k", "x", "/", "?", "Escape", "1", "2", "3", "4", "5", "6", "ArrowRight", " "];
    for (const k of keys) for (const mods of [{}, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      for (const ctx of [free, { typing: true, modalOpen: false }, { typing: false, modalOpen: true }]) {
        const a = resolveShortcut({ key: k, ...mods }, ctx);
        expect(a === null || !/send/i.test(a.type)).toBe(true);
      }
    }
    // Cmd/Ctrl+Enter anywhere outside the message box is not an inbox action at all
    expect(resolveShortcut(key("Enter", { metaKey: true }), free)).toBeNull();
    expect(resolveShortcut(key("Enter", { ctrlKey: true }), free)).toBeNull();
  });
  it("lists Cmd/Ctrl+Enter in the map only as a send from the message box", () => {
    const send = KEY_MAP.flatMap((g) => g.rows).find((r) => r.keys.includes("Enter") && r.keys.includes("mod"));
    expect(send?.label).toContain("message box");
  });
});

describe("selection", () => {
  const ids = ["a", "b", "c", "d"];
  it("steps with the keyboard and stays at the ends", () => {
    expect(stepSelection(ids, null, 1)).toBe("a");
    expect(stepSelection(ids, null, -1)).toBe("d");
    expect(stepSelection(ids, "b", 1)).toBe("c");
    expect(stepSelection(ids, "d", 1)).toBe("d");
    expect(stepSelection(ids, "a", -1)).toBe("a");
    expect(stepSelection([], "a", 1)).toBeNull();
  });
  it("opens the neighbour after one leaves the view", () => {
    expect(neighbourAfterRemoval(ids, "b")).toBe("c");
    expect(neighbourAfterRemoval(ids, "d")).toBe("c");
    expect(neighbourAfterRemoval(["a"], "a")).toBeNull();
    expect(neighbourAfterRemoval(ids, "zzz")).toBeNull();
  });
  it("selects a shift click range in list order", () => {
    expect(rangeBetween(ids, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(ids, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(ids, null, "c")).toEqual(["c"]);
  });
});

describe("list windowing", () => {
  it("renders only the rows near the viewport", () => {
    const r = windowRange(7600, 600, 76, 5000);
    expect(r.start).toBeGreaterThan(80);
    expect(r.end - r.start).toBeLessThan(30);
    expect(windowRange(0, 600, 76, 5)).toEqual({ start: 0, end: 5 });
    expect(windowRange(0, 600, 76, 0)).toEqual({ start: 0, end: 0 });
  });
  it("holds new arrivals back while scrolled down and shows them at the top", () => {
    const items = [{ id: "new" }, { id: "a" }, { id: "b" }];
    const seen = new Set(["a", "b"]);
    expect(splitArrivals(items, seen, true)).toEqual({ shown: [{ id: "a" }, { id: "b" }], pending: 1 });
    expect(splitArrivals(items, seen, false)).toEqual({ shown: items, pending: 0 });
    expect(splitArrivals(items, new Set(), true).pending).toBe(0); // first load shows everything
  });
});

describe("layouts", () => {
  it("picks the shape by width as the design doc says", () => {
    expect(layoutForWidth(1920)).toBe("desktop");
    expect(layoutForWidth(1280)).toBe("desktop");
    expect(layoutForWidth(1279)).toBe("laptop");
    expect(layoutForWidth(1024)).toBe("laptop");
    expect(layoutForWidth(1023)).toBe("tablet");
    expect(layoutForWidth(768)).toBe("tablet");
    expect(layoutForWidth(767)).toBe("phone");
    expect(layoutForWidth(390)).toBe("phone");
  });
  it("measures the same four shapes on the room that is left beside the app sidebar", () => {
    expect(layoutForRoom(1624)).toBe("desktop");
    expect(layoutForRoom(1100)).toBe("desktop");
    expect(layoutForRoom(1099)).toBe("laptop");
    expect(layoutForRoom(860)).toBe("laptop");
    expect(layoutForRoom(859)).toBe("tablet");
    expect(layoutForRoom(660)).toBe("tablet");
    expect(layoutForRoom(659)).toBe("phone");
    expect(layoutForRoom(342)).toBe("phone");
  });
});

describe("thread", () => {
  it("groups messages by day with Today and Yesterday", () => {
    const m = (id: string, at: string) => ({ id, text: id, at, mine: false, bot: false });
    const groups = groupByDay([m("1", "2026-11-01T09:00:00Z"), m("2", "2026-11-01T10:00:00Z"), m("3", "2026-11-02T08:00:00Z")], NOW);
    expect(groups.map((g) => g.label)).toEqual(["Yesterday", "Today"]);
    expect(groups[0]!.messages).toHaveLength(2);
    expect(dayLabel("2026-11-02T08:00:00Z", NOW)).toBe("Today");
  });
  it("offers snooze presets in the future, tomorrow morning among them", () => {
    const presets = snoozePresets(new Date("2026-11-02T08:00:00"));
    expect(presets.map((p) => p.id)).toContain("tomorrow");
    for (const p of presets) expect(p.at.getTime()).toBeGreaterThan(new Date("2026-11-02T08:00:00").getTime());
    expect(snoozePresets(new Date("2026-11-02T18:30:00")).some((p) => p.id === "later")).toBe(false);
  });
});

describe("read state migration", () => {
  it("marks read what this browser had opened after the last message", () => {
    const a = item({ id: "li:a", lead: { ...item().lead, id: "lead-a" }, last_message: { text: "x", at: "2026-11-01T10:00:00Z", from: "them" } });
    const b = item({ id: "li:b", lead: { ...item().lead, id: "lead-b" }, last_message: { text: "x", at: "2026-11-02T10:00:00Z", from: "them" } });
    const c = item({ id: "li:c", unread: false, lead: { ...item().lead, id: "lead-c" } });
    const ids = readMarksToImport([a, b, c], { "lead-a": "2026-11-01T12:00:00Z", "lead-b": "2026-11-01T12:00:00Z", "lead-c": "2026-11-02T12:00:00Z" });
    expect(ids).toEqual(["li:a"]);
  });
});

describe("optimistic state", () => {
  it("applies a patch to a row the way the server will", () => {
    expect(applyPatchToItem(item(), { read: true }).unread).toBe(false);
    expect(applyPatchToItem(item(), { read: false, archived: false }).unread).toBe(true);
    const archived = applyPatchToItem(item(), { archived: true });
    expect(archived).toMatchObject({ archived: true, unread: false, needs_reply: false });
    const snoozed = applyPatchToItem(item(), { snoozed_until: "2026-11-03T09:00:00Z" });
    expect(snoozed).toMatchObject({ snoozed_until: "2026-11-03T09:00:00Z", needs_reply: false });
  });
  it("drops a row from the view it no longer belongs to", () => {
    expect(stillInView(item(), "needs_reply")).toBe(true);
    expect(stillInView(applyPatchToItem(item(), { archived: true }), "needs_reply")).toBe(false);
    expect(stillInView(applyPatchToItem(item(), { archived: true }), "done")).toBe(true);
    expect(stillInView(applyPatchToItem(item(), { archived: true }), "all")).toBe(true);
    expect(stillInView(applyPatchToItem(item(), { snoozed_until: "2026-11-03T09:00:00Z" }), "snoozed")).toBe(true);
    expect(stillInView(item({ last_message: { text: "", at: "x", from: "us" } }), "waiting")).toBe(true);
    expect(stillInView(item({ bot_draft_id: "d" }), "bot_drafts")).toBe(true);
  });
});

describe("describeSuggestError", () => {
  const apiErr = (message: string, status: number, code: string | null = null) => Object.assign(new Error(message), { status, code });
  it("keeps the server's own sentence and flags the account problems", () => {
    const r = describeSuggestError(apiErr("This conversation is not linked to a LinkedIn account yet. Connect the account it came from under Accounts, then try again.", 422, "no_account"));
    expect(r.message).toContain("under Accounts");
    expect(r.needsAccount).toBe(true);
    expect(describeSuggestError(apiErr("The LinkedIn account that owned this conversation was removed. Reconnect that account under Accounts so this chat is linked to it again, then try again.", 422, "account_removed")).needsAccount).toBe(true);
    expect(describeSuggestError(apiErr('The LinkedIn account "Sam" needs to be reconnected before replies can be drafted. Reconnect it under Accounts, then try again.', 422, "account_needs_reconnect")).needsAccount).toBe(true);
    expect(describeSuggestError(apiErr("The workspace's daily AI budget is used up. It resets at midnight UTC.", 429, "ai_budget_exhausted"))).toEqual({ message: "The workspace's daily AI budget is used up. It resets at midnight UTC.", needsAccount: false });
  });
  it("replaces a bare status with a plain sentence", () => {
    for (const status of [500, 503, 404, 429, 403]) {
      const m = describeSuggestError(apiErr(`Request failed (${status})`, status)).message;
      expect(m).not.toMatch(/\d{3}/);
      expect(m.length).toBeGreaterThan(20);
    }
    expect(describeSuggestError(new TypeError("Failed to fetch")).message).toContain("Could not reach Plutomis");
  });
});
