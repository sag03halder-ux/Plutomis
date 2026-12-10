import { describe, expect, it } from "vitest";
import { isUnread, safeActionPath, timeAgo } from "./notifications";

const NOW = Date.parse("2026-11-03T10:00:00Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();

describe("isUnread", () => {
  it("reads the database's 0/1 and a real boolean", () => {
    expect(isUnread({ read: 0 })).toBe(true);
    expect(isUnread({ read: false })).toBe(true);
    expect(isUnread({ read: 1 })).toBe(false);
    expect(isUnread({ read: true })).toBe(false);
  });
});

describe("timeAgo", () => {
  it("steps from seconds to days and falls back to a date", () => {
    expect(timeAgo(ago(10), NOW)).toBe("just now");
    expect(timeAgo(ago(300), NOW)).toBe("5 min ago");
    expect(timeAgo(ago(3 * 3600), NOW)).toBe("3 h ago");
    expect(timeAgo(ago(2 * 86400), NOW)).toBe("2 d ago");
    expect(timeAgo(ago(60 * 86400), NOW)).toMatch(/2026/);
    expect(timeAgo("nonsense", NOW)).toBe("");
  });
});

describe("safeActionPath", () => {
  it("keeps paths inside the app and drops anything that leaves it", () => {
    expect(safeActionPath("/billing")).toBe("/billing");
    expect(safeActionPath("https://evil.example/x")).toBeNull();
    expect(safeActionPath("//evil.example/x")).toBeNull();
    expect(safeActionPath("javascript:alert(1)")).toBeNull();
    expect(safeActionPath(null)).toBeNull();
  });
});
