import { describe, expect, it } from "vitest";
import { STAGES } from "@/lib/api/career-api";
import { alertStatusText, degreeLabel, fromLocalInput, noDashes, relativeDay, salaryText, scoreTone, STAGE_LABEL, STAGE_TONE, toLocalInput } from "../career-format";
import { cleanFilters, extraFilterCount } from "../JobFilterBar";
import { diffPatch } from "../FactsPanel";
import { profileChanges } from "../ProfileForm";
import { eventText } from "../TimelinePanel";
import { suggestName } from "../SaveSearchDialog";

const now = new Date(2026, 10, 7, 12, 0, 0);

describe("career-format", () => {
  it("has a label and a tone for every stage, with no dashes", () => {
    for (const s of STAGES) {
      expect(STAGE_LABEL[s]).toBeTruthy();
      expect(STAGE_TONE[s]).toBeTruthy();
      expect(STAGE_LABEL[s]).not.toMatch(/[–—]/);
    }
  });
  it("says relative days in plain words, past and future", () => {
    expect(relativeDay(new Date(2026, 10, 7, 8).toISOString(), now)).toBe("today");
    expect(relativeDay(new Date(2026, 10, 6, 8).toISOString(), now)).toBe("yesterday");
    expect(relativeDay(new Date(2026, 10, 4).toISOString(), now)).toBe("3 days ago");
    expect(relativeDay(new Date(2026, 9, 24).toISOString(), now)).toBe("2 weeks ago");
    expect(relativeDay(new Date(2026, 6, 7).toISOString(), now)).toBe("4 months ago");
    expect(relativeDay(new Date(2026, 10, 8).toISOString(), now)).toBe("tomorrow");
    expect(relativeDay(new Date(2026, 10, 10).toISOString(), now)).toBe("in 3 days");
    expect(relativeDay("2026-11-05", now)).toBe("2 days ago");
    expect(relativeDay(null, now)).toBe("");
    expect(relativeDay("not a date", now)).toBe("");
  });
  it("degrees, salary, scores", () => {
    expect([1, 2, 3, null].map(degreeLabel)).toEqual(["1st", "2nd", "3rd", null]);
    expect(salaryText(90000, 120000, "USD")).toBe("USD 90,000 to 120,000");
    expect(salaryText(60000, null, "GBP")).toBe("From GBP 60,000");
    expect(salaryText(null, 80000, null)).toBe("Up to 80,000");
    expect(salaryText(null, null, "USD")).toBe("");
    expect([80, 50, 10].map(scoreTone)).toEqual(["success", "warning", "danger"]);
  });
  it("explains alert runs", () => {
    expect(alertStatusText(null, 0)).toBeNull();
    expect(alertStatusText("ok", 3)?.text).toBe("Last check: 3 new jobs");
    expect(alertStatusText("ok", 0)?.text).toBe("Last check: nothing new");
    expect(alertStatusText("no_account", 0)?.text).toMatch(/Connect your LinkedIn account/);
    expect(alertStatusText("account_budget", 0)?.text).toBe("Skipped: your daily LinkedIn budget was used");
    expect(alertStatusText("weird", 0)?.tone).toBe("danger");
  });
  it("removes em and en dashes", () => {
    expect(noDashes("Great role — apply now – today")).toBe("Great role, apply now, today");
  });
  it("round-trips datetime-local values", () => {
    const iso = new Date(2026, 10, 9, 9, 30).toISOString();
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
    expect(fromLocalInput("")).toBeNull();
  });
});

describe("filters", () => {
  it("sends only what was set", () => {
    expect(cleanFilters({ keywords: "  designer ", seniority: [], work_modes: ["remote"], easy_apply: false, locations: [] })).toEqual({ keywords: "designer", work_modes: ["remote"] });
    expect(extraFilterCount({ keywords: "x", work_modes: ["remote"], easy_apply: true, posted_within_days: 7 })).toBe(3);
    expect(suggestName({ keywords: "Designer", work_modes: ["remote"], locations: [{ id: "1", label: "Berlin" }] })).toBe("Designer, Remote, Berlin");
  });
});

describe("edits", () => {
  const app = { id: "a", job_id: "j", title: "T", company_name: "C", location: null, url: null } as any;
  const base = { title: "T", company_name: "C", location: "", url: "", description: "", applied_at: "", salary_min: "", salary_max: "", salary_currency: "", next_step: "", reminder_at: "", notes: "" };
  it("patches only changed fields and never the posting of a LinkedIn job", () => {
    expect(diffPatch(base, { ...base, title: "New", salary_min: "90,000", salary_currency: "usd", notes: " hi " }, false)).toEqual({ salary_min: 90000, salary_currency: "USD", notes: "hi" });
    expect(diffPatch(base, { ...base, title: "New", description: "pasted" }, true)).toEqual({ title: "New", description: "pasted" });
    expect(diffPatch(base, base, true)).toEqual({});
    void app;
  });
  it("profile changes", () => {
    const p = { target_titles: [], target_locations: [], seniority: [], work_modes: [], min_salary: "", salary_currency: "", resume_text: "", highlights: "" } as any;
    expect(profileChanges(p, { ...p, target_titles: ["Designer"], min_salary: "70000" })).toEqual({ target_titles: ["Designer"], min_salary: 70000 });
  });
  it("timeline words", () => {
    expect(eventText({ id: "1", kind: "stage", from_stage: "saved", to_stage: "applied", body: null, created_at: null })).toBe("Moved from Saved to Applied");
    expect(eventText({ id: "1", kind: "document", from_stage: null, to_stage: null, body: "cover_letter", created_at: null })).toBe("Cover letter written");
    expect(eventText({ id: "1", kind: "created", from_stage: null, to_stage: "saved", body: null, created_at: null })).toBe("Added to the tracker as Saved");
  });
});
