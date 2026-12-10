import { describe, expect, it } from "vitest";
import { composeTimezoneDefault, isTimeZone, utcOffsetLabel, withZone } from "@/components/posts/workspace-timezone";
import { composeDefaultTimezone, draftedToast } from "@/components/posts/ComposeDialog";
import { defaultAccountId, defaultTimezone } from "@/components/posts/PostDialogs";

const WINTER = new Date("2026-11-20T12:00:00Z");
const SUMMER = new Date("2026-07-01T12:00:00Z");

describe("workspace time zone helpers", () => {
  it("know a real zone from a typo", () => {
    expect(isTimeZone("Europe/Berlin")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone(null)).toBe(false);
  });
  it("give a zone's offset on a date, daylight saving included", () => {
    expect(utcOffsetLabel("Europe/Berlin", WINTER)).toBe("UTC+01:00");
    expect(utcOffsetLabel("Europe/Berlin", SUMMER)).toBe("UTC+02:00");
    expect(utcOffsetLabel("Asia/Kolkata", WINTER)).toBe("UTC+05:30");
    expect(utcOffsetLabel("America/New_York", WINTER)).toBe("UTC-05:00");
    expect(utcOffsetLabel("UTC", WINTER)).toBe("UTC+00:00");
    expect(utcOffsetLabel("Nope/Nowhere", WINTER)).toBeNull();
  });
  it("Compose starts on the workspace zone when its list has that offset, else on its old default", () => {
    expect(composeDefaultTimezone("Europe/Berlin", WINTER)).toBe("UTC+01:00");
    expect(composeDefaultTimezone("Asia/Kolkata", WINTER)).toBe("UTC+05:30");
    // Berlin in summer is UTC+02:00, which Compose does not list
    expect(composeDefaultTimezone("Europe/Berlin", SUMMER)).toBe("UTC+00:00");
    expect(composeDefaultTimezone("America/Denver", WINTER)).toBe("UTC+00:00");
    expect(composeDefaultTimezone(null, WINTER)).toBe("UTC+00:00");
    expect(composeTimezoneDefault("Europe/Berlin", [{ value: "UTC+01:00" }], "X", WINTER)).toBe("UTC+01:00");
  });
  it("the approve dialog's list gains the workspace zone when it is missing", () => {
    const list = [{ value: "UTC", label: "UTC" }];
    expect(withZone(list, "Europe/Berlin")).toEqual([...list, { value: "Europe/Berlin", label: "Berlin (Europe/Berlin)" }]);
    expect(withZone(list, "UTC")).toBe(list);
    expect(withZone(list, "America/Los_Angeles")[1].label).toBe("Los Angeles (America/Los_Angeles)");
  });
});

describe("schedule dialog defaults", () => {
  const accounts = [
    { id: "a1", name: "Maya Chen", status: "active" },
    { id: "a2", name: "Jonas Keller", status: "active" },
    { id: "a3", name: "Old", status: "disconnected" },
  ] as any[];
  it("start on the draft's own account", () => {
    expect(defaultAccountId({ linkedinAccountId: "a2" }, accounts)).toBe("a2");
  });
  it("fall back to the only active account, or none, when the draft's account is unknown or inactive", () => {
    expect(defaultAccountId({ linkedinAccountId: "a3" }, accounts)).toBe("");
    expect(defaultAccountId({ linkedinAccountId: null }, accounts)).toBe("");
    expect(defaultAccountId({ linkedinAccountId: "a3" }, [accounts[0], accounts[2]])).toBe("a1");
  });
  it("start on the post's zone, then the workspace's, then UTC", () => {
    expect(defaultTimezone({ timezone: "Asia/Kolkata" }, "Europe/Berlin")).toBe("Asia/Kolkata");
    expect(defaultTimezone(null, "Europe/Berlin")).toBe("Europe/Berlin");
    expect(defaultTimezone({ timezone: null }, null)).toBe("UTC");
  });
});

describe("the post-generated toast", () => {
  it("names the formula in words, never by its F code", () => {
    const msg = draftedToast({ name: "Controlled A/B Anecdote" });
    expect(msg).toContain("Controlled A/B Anecdote");
    expect(msg).not.toMatch(/\bF\d+\b/);
    expect(draftedToast(null)).toBe("Draft generated. Keep editing or refine below.");
  });
});
