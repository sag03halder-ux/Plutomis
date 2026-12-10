import { describe, expect, it } from "vitest";
import { INTENT_LABEL, intentClass, latestBatch, technologyNames } from "./dailyLeads";

describe("latestBatch", () => {
  it("returns only the newest batch", () => {
    const leads = [{ id: "a", daily_batch_date: "2026-10-30" }, { id: "b", daily_batch_date: "2026-11-01T00:00:00.000Z" }, { id: "c", daily_batch_date: "2026-11-01" }, { id: "d", daily_batch_date: "2026-10-31" }];
    const r = latestBatch(leads);
    expect(r.date).toBe("2026-11-01");
    expect(r.leads.map((l) => l.id)).toEqual(["b", "c"]);
  });
  it("is empty when no lead belongs to a batch", () => {
    expect(latestBatch([])).toEqual({ date: null, leads: [] });
    expect(latestBatch([{ id: "a" }, { id: "b", daily_batch_date: null }])).toEqual({ date: null, leads: [] });
  });
  it("ignores leads without a date when there are batches", () => {
    expect(latestBatch([{ id: "a" }, { id: "b", daily_batch_date: "2026-11-01" }]).leads.map((l) => l.id)).toEqual(["b"]);
  });
});

describe("intent badge", () => {
  it("has a label and a distinct look for each level, and a quiet default", () => {
    expect(INTENT_LABEL).toEqual({ high: "High intent", medium: "Medium intent", low: "Low intent" });
    expect(new Set([intentClass("high"), intentClass("medium"), intentClass("low")]).size).toBe(3);
    expect(intentClass(null)).toBe(intentClass("low"));
    expect(intentClass("weird")).toBe(intentClass("low"));
  });
});

describe("technologyNames", () => {
  const list = [{ name: "HubSpot", category: "CRM", via: "job" }, { name: "Salesforce", category: "CRM" }, { name: "Webflow", category: "Website builder", via: "website" }];
  it("splits what the job post mentions from what the website loads, and treats a missing source as the job post", () => {
    expect(technologyNames(list, false)).toBe("HubSpot, Salesforce");
    expect(technologyNames(list, true)).toBe("Webflow");
  });
  it("is null when there is nothing to show", () => {
    expect(technologyNames(null, true)).toBeNull();
    expect(technologyNames([], false)).toBeNull();
    expect(technologyNames([{ name: "HubSpot", via: "job" }], true)).toBeNull();
  });
});
