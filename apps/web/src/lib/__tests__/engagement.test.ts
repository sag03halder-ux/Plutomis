import { describe, expect, it } from "vitest";
import { defaultWorkingHours } from "@/constants/commentStrategyPresets";
import {
  copyFields, dayHeading, defaultForm, defaultTimezone, describeStrip, formFromSettings, formToPayload, formsEqual, reasonWords, ruleSentence, summarizeHours, checkedAgo,
} from "@/lib/engagement";

const NOW = new Date("2026-11-03T12:00:00Z");

describe("settings form", () => {
  it("never leaves the time zone blank: detected zone if offered, else UTC", () => {
    expect(defaultTimezone("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(defaultTimezone("Antarctica/Troll")).toBe("UTC");
    expect(defaultForm("Europe/Berlin").schedule_timezone).toBe("Europe/Berlin");
  });
  it("an account with no settings row is all defaults and not active-looking", () => {
    const f = formFromSettings(null, "UTC");
    expect(f).toMatchObject({ min_likes: 1, daily_interaction_limit: 10, lead_sheet_id: "" });
    expect(f.working_hours.monday.active).toBe(true);
  });
  it("reads saved settings: JSON strings, clamps the limit, keeps legacy zones", () => {
    const f = formFromSettings({ id: "s", keywords: '["ai","hiring"]', working_hours: JSON.stringify({ monday: { active: false, from: "10:00", to: "12:00" } }), daily_interaction_limit: 99, schedule_timezone: "UTC+05:30", max_likes: null, lead_sheet_id: "sh" } as any);
    // keywords are one list for the whole workspace, never part of an account's form
    expect("keywords" in f).toBe(false);
    expect(f.working_hours.monday).toEqual({ active: false, from: "10:00", to: "12:00" });
    expect(f.working_hours.tuesday.active).toBe(true);
    expect(f.daily_interaction_limit).toBe(14);
    expect(f.schedule_timezone).toBe("UTC+05:30");
    expect(f.max_likes).toBeUndefined();
    expect(f.lead_sheet_id).toBe("sh");
  });
  it("sends an empty lead sheet and a missing maximum as omitted, and compares forms by value", () => {
    const f = defaultForm("UTC");
    expect(formToPayload(f).lead_sheet_id).toBeUndefined();
    expect(formToPayload({ ...f, lead_sheet_id: "x" }).lead_sheet_id).toBe("x");
    expect(formsEqual(f, defaultForm("UTC"))).toBe(true);
    expect(formsEqual(f, { ...f, min_likes: f.min_likes + 1 })).toBe(false);
    expect("keywords" in formToPayload(f)).toBe(false); // saving an account never writes keywords
  });
  it("clears a saved lead sheet only when the person chose none, and never sends a deleted sheet", () => {
    const f = defaultForm("UTC");
    // chose "Do not save authors" on an account that had a sheet: null clears it on the server
    expect(formToPayload(f, { savedSheetId: "old" }).lead_sheet_id).toBeNull();
    // the sheet was deleted and nothing was chosen yet: not sent, the stored value stays
    expect(formToPayload({ ...f, lead_sheet_id: "old" }, { savedSheetId: "old", sheetGone: true }).lead_sheet_id).toBeUndefined();
    // a live sheet is sent as before
    expect(formToPayload({ ...f, lead_sheet_id: "x" }, { savedSheetId: "old" }).lead_sheet_id).toBe("x");
  });
});

describe("copy settings", () => {
  it("copies only the chosen groups and never an activation flag", () => {
    const f = { ...defaultForm("UTC"), daily_interaction_limit: 5, ai_prompt: "voice", lead_sheet_id: "sheet" };
    expect(Object.keys(copyFields(f, ["targeting"])).sort()).toEqual(["max_comments", "max_likes", "min_comments", "min_likes"]);
    expect(Object.keys(copyFields(f, ["limit_hours"])).sort()).toEqual(["daily_interaction_limit", "schedule_timezone", "working_hours"]);
    expect(copyFields(f, ["voice"])).toEqual({ ai_prompt: "voice", tag_author: false });
    expect(copyFields(f, ["lead_sheet"])).toEqual({ lead_sheet_id: "sheet" });
    expect(copyFields(f, [])).toEqual({});
    expect(JSON.stringify(copyFields(f, ["targeting", "limit_hours", "voice", "lead_sheet"]))).not.toContain("is_active");
  });
});

describe("plain words", () => {
  it("summarizes hours", () => {
    expect(summarizeHours(defaultWorkingHours)).toBe("Mon to Fri, 09:00 to 17:00");
    expect(summarizeHours({ ...defaultWorkingHours, saturday: { active: true, from: "10:00", to: "12:00" } })).toBe("Mon to Fri, 09:00 to 17:00; Sat, 10:00 to 12:00");
    expect(summarizeHours({ ...defaultWorkingHours, monday: { active: false, from: "", to: "" }, tuesday: { active: false, from: "", to: "" }, wednesday: { active: false, from: "", to: "" }, thursday: { active: false, from: "", to: "" }, friday: { active: false, from: "", to: "" } })).toBe("No days switched on");
  });
  it("states the rule as one sentence that says comments post automatically and never mentions approval", () => {
    const s = ruleSentence({ ...defaultForm("Asia/Kolkata"), daily_interaction_limit: 10 }, ["hiring", "sales"]);
    expect(s).toContain('Up to 10 comments a day, Mon to Fri, 09:00 to 17:00');
    expect(s).toContain('"hiring" or "sales"');
    expect(s).toContain("post to LinkedIn automatically");
    expect(s.toLowerCase()).not.toMatch(/approv|review|queue/);
    expect(ruleSentence({ ...defaultForm("UTC"), daily_interaction_limit: 1 })).toContain("Up to 1 comment a day");
  });
  it("names skip and failure reasons in plain words", () => {
    expect(reasonWords("skipped", "outside_working_hours")).toBe("Outside your working hours");
    expect(reasonWords("failed", "comment_failed")).toBe("LinkedIn did not accept the comment");
    expect(reasonWords("skipped", "something_new")).toBe("Something new");
    expect(reasonWords("posted", null)).toBe("Posted");
  });
  it("labels days and times", () => {
    expect(dayHeading("2026-11-03T08:00:00Z", NOW)).toBe("Today");
    expect(dayHeading("2026-11-02T12:00:00Z", NOW)).toBe("Yesterday");
    expect(checkedAgo("2026-11-03T11:48:00Z", NOW)).toBe("12 min ago");
    expect(checkedAgo(null, NOW)).toBeNull();
  });
});

describe("status strip", () => {
  const base = { hoursText: "Mon to Fri, 09:00 to 17:00", timezone: "Asia/Kolkata", now: NOW };
  const st = (state: any, over: any = {}) => ({ state, comments_today: 3, daily_limit: 10, last_checked_at: "2026-11-03T11:48:00Z", ...over });
  it("says not set up when there is no row", () => {
    expect(describeStrip({ ...base, status: null })).toMatchObject({ tone: "neutral", label: "Not set up" });
  });
  it("gives every state a tone, a word and a sentence", () => {
    expect(describeStrip({ ...base, status: st("running") })).toMatchObject({ tone: "success", label: "Running", sentence: "Running. 3 of 10 comments today. Last checked 12 min ago." });
    expect(describeStrip({ ...base, status: st("paused") }).sentence).toBe("Paused. Nothing will post until you resume.");
    expect(describeStrip({ ...base, status: st("outside_hours") }).sentence).toContain("Mon to Fri, 09:00 to 17:00, Chennai");
    expect(describeStrip({ ...base, status: st("daily_limit", { comments_today: 10 }) }).sentence).toBe("Daily limit reached (10 of 10). Counts start again at 00:00 UTC.");
    expect(describeStrip({ ...base, status: st("account_limit") }).tone).toBe("info");
    expect(describeStrip({ ...base, status: st("nothing_to_engage") }).sentence).toContain("Checked 12 min ago");
    expect(describeStrip({ ...base, status: st("needs_attention") }).tone).toBe("danger");
  });
  it("never invents a check time", () => {
    expect(describeStrip({ ...base, status: st("running", { last_checked_at: null }) }).sentence).toContain("first check runs within 15 minutes");
  });
});

describe("Tag the post author", () => {
  it("is off by default, follows the saved setting, and is sent on save", () => {
    expect(defaultForm("UTC").tag_author).toBe(false);
    expect(formFromSettings({ tag_author: true } as any, "UTC").tag_author).toBe(true);
    expect(formFromSettings({} as any, "UTC").tag_author).toBe(false);
    expect(formToPayload({ ...defaultForm("UTC"), tag_author: true }).tag_author).toBe(true);
  });
});
