import { describe, expect, it } from "vitest";
import {
  conversationFromSearch, copilotPageUrl, dayBucket, filterConversations, focusActive, focusFromSearch, focusStorageKey, groupConversationsByDay, isCopilotPath,
  parseFocusFlag, readFocusPreference, withConversation, writeFocusPreference,
} from "../copilot-layout";
import { copilotAvatarSeed, COPILOT_GAZE } from "../copilot-avatar";

const NOW = new Date(2026, 10, 2, 15, 30); // 2 Nov 2026, local
const at = (daysAgo: number, hour = 9) => new Date(2026, 10, 2 - daysAgo, hour).toISOString();
const chat = (id: string, daysAgo: number, title = id, hour = 9) => ({ id, title, updated_at: at(daysAgo, hour) });

describe("conversation history grouping", () => {
  it("buckets by calendar day, not by hours ago", () => {
    expect(dayBucket(new Date(2026, 10, 2, 0, 5).toISOString(), NOW)).toBe("today");
    expect(dayBucket(new Date(2026, 10, 1, 23, 55).toISOString(), NOW)).toBe("yesterday"); // 15h earlier but another day
    expect(dayBucket(at(5), NOW)).toBe("week");
    expect(dayBucket(at(20), NOW)).toBe("month");
    expect(dayBucket(at(90), NOW)).toBe("older");
    expect(dayBucket("not a date", NOW)).toBe("older");
  });
  it("groups newest first, leaves empty groups out and keeps the group order", () => {
    const groups = groupConversationsByDay([chat("old", 90), chat("a", 0, "a", 8), chat("b", 0, "b", 14), chat("y", 1), chat("w", 4)], NOW);
    expect(groups.map((g) => g.key)).toEqual(["today", "yesterday", "week", "older"]);
    expect(groups[0]!.items.map((c) => c.id)).toEqual(["b", "a"]);
    expect(groups[0]!.label).toBe("Today");
    expect(groupConversationsByDay([], NOW)).toEqual([]);
  });
  it("searches titles without caring about case, and an empty query keeps all", () => {
    const list = [chat("1", 0, "Outreach for CFOs in Germany"), chat("2", 0, "Why are replies low?")];
    expect(filterConversations(list, "cfo").map((c) => c.id)).toEqual(["1"]);
    expect(filterConversations(list, "  ")).toHaveLength(2);
    expect(filterConversations(list, "zzz")).toEqual([]);
  });
});

describe("focus mode preference", () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m };
  };
  it("is remembered per person", () => {
    const store = memory();
    expect(readFocusPreference("u1", store)).toBe(false);
    writeFocusPreference("u1", true, store);
    expect(readFocusPreference("u1", store)).toBe(true);
    expect(readFocusPreference("u2", store)).toBe(false); // another person on the same browser
    writeFocusPreference("u1", false, store);
    expect(readFocusPreference("u1", store)).toBe(false);
    expect(store.raw.has(focusStorageKey("u1"))).toBe(true);
  });
  it("survives a blocked or missing storage", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readFocusPreference("u1", broken)).toBe(false);
    expect(() => writeFocusPreference("u1", true, broken)).not.toThrow();
    expect(readFocusPreference("u1", null)).toBe(false);
  });
  it("only parses the flags it wrote", () => {
    expect(parseFocusFlag("1")).toBe(true);
    expect(parseFocusFlag("0")).toBe(false);
    expect(parseFocusFlag(null)).toBe(false);
    expect(parseFocusFlag("yes please")).toBe(false);
  });
  it("hides the app chrome on Xupy page only", () => {
    expect(focusActive("/copilot", true)).toBe(true);
    expect(focusActive("/copilot", false)).toBe(false);
    expect(focusActive("/campaigns", true)).toBe(false);
    expect(focusActive("/copilotx", true)).toBe(false);
    expect(isCopilotPath("/copilot/")).toBe(true);
  });
  it("?focus=1 and ?focus=0 set it, anything else leaves the choice alone", () => {
    expect(focusFromSearch("?focus=1")).toBe(true);
    expect(focusFromSearch("?conversation=a&focus=0")).toBe(false);
    expect(focusFromSearch("?focus=maybe")).toBeNull();
    expect(focusFromSearch("")).toBeNull();
  });
});

describe("deep links", () => {
  it("reads and writes ?conversation without touching other params", () => {
    expect(conversationFromSearch("?conversation=abc-123_x")).toBe("abc-123_x");
    expect(conversationFromSearch("?conversation=../etc")).toBeNull();
    expect(conversationFromSearch("")).toBeNull();
    expect(withConversation("?plan=p1", "c9")).toBe("?plan=p1&conversation=c9");
    expect(withConversation("?conversation=c1&plan=p1", null)).toBe("?plan=p1");
    expect(withConversation("?conversation=c1", null)).toBe("");
  });
  it("the panel's expand button keeps the conversation", () => {
    expect(copilotPageUrl("c1")).toBe("/copilot?conversation=c1");
    expect(copilotPageUrl(null)).toBe("/copilot");
    expect(copilotPageUrl("bad id")).toBe("/copilot");
  });
});

describe("avatar settings", () => {
  it("seeds from the workspace and Xupy's name, the same every time", () => {
    expect(copilotAvatarSeed("ws1", "Xupy")).toBe(copilotAvatarSeed("ws1", " Xupy "));
    expect(copilotAvatarSeed("ws1", "Xupy")).not.toBe(copilotAvatarSeed("ws2", "Xupy"));
    expect(copilotAvatarSeed("ws1", "Xupy")).not.toBe(copilotAvatarSeed("ws1", "Sidekick"));
    expect(copilotAvatarSeed(null, "")).toBe("workspace:Xupy");
  });
  it("follows the pointer anywhere on the window", () => {
    expect(COPILOT_GAZE).toEqual({ travel: 7, lookAt: "pointer" });
  });
});
