import { describe, expect, it } from "vitest";
import {
  acceptedRate, bulkTargets, campaignSenderIds, countByStatus, filterCampaigns, isDirectional, ofPhrase, percent, relativeTime, sortCampaigns, sourceLabel,
  type ListCampaign,
} from "@/lib/campaign-list";
import type { CampaignOverviewRow } from "@/lib/api/campaign-overview-api";

const c = (id: string, over: Partial<ListCampaign> = {}): ListCampaign => ({ id, name: id, status: "draft", ...over });
const row = (id: string, last: string | null): CampaignOverviewRow => ({ id, lead_counts: { total: 0, by_status: {} }, sent_today: { invites: 0, messages: 0, inmails: 0 }, invite_capacity_today: null, last_send_at: last, reasons: [], senders: [] });

describe("status tabs", () => {
  it("counts every status once and ignores unknown ones in the tab counts", () => {
    const list = [c("a", { status: "active" }), c("b", { status: "Active" }), c("c", { status: "paused" }), c("d"), c("e", { status: null }), c("f", { status: "stopped" })];
    expect(countByStatus(list)).toEqual({ all: 6, active: 2, paused: 1, draft: 2, completed: 0 });
  });
  it("filters by status, name and sender", () => {
    const list = [c("Alpha", { status: "active", linkedin_account_ids: ["x"] }), c("Beta", { status: "active", linkedin_account_id: "y" }), c("Gamma", { status: "paused" })];
    expect(filterCampaigns(list, { status: "active", q: "", account: "" }).map((x) => x.id)).toEqual(["Alpha", "Beta"]);
    expect(filterCampaigns(list, { status: "all", q: " gam ", account: "" }).map((x) => x.id)).toEqual(["Gamma"]);
    expect(filterCampaigns(list, { status: "all", q: "", account: "y" }).map((x) => x.id)).toEqual(["Beta"]);
    expect(campaignSenderIds(c("z"))).toEqual([]);
    expect(campaignSenderIds(c("j", { linkedin_account_ids: '["p","q"]' }))).toEqual(["p", "q"]);
    expect(campaignSenderIds(c("bad", { linkedin_account_ids: "not json", linkedin_account_id: "w" }))).toEqual(["w"]);
  });
});

describe("sorting", () => {
  const list = [c("d1", { status: "draft", updated_at: "2026-10-01T00:00:00Z" }), c("p1", { status: "paused" }), c("a1", { status: "active", updated_at: "2026-10-01T00:00:00Z", sent_count: 10, accepted_count: 2 }), c("a2", { status: "active", updated_at: "2026-10-05T00:00:00Z", sent_count: 4, accepted_count: 3 }), c("done", { status: "completed" })];
  it("puts active first, newest first inside a status", () => {
    expect(sortCampaigns(list, "recent", new Map()).map((x) => x.id)).toEqual(["a2", "a1", "p1", "d1", "done"]);
  });
  it("sorts by accepted rate with campaigns that sent nothing last", () => {
    expect(sortCampaigns(list, "accepted_rate", new Map()).map((x) => x.id).slice(0, 2)).toEqual(["a2", "a1"]);
    expect(acceptedRate(c("n"))).toBeNull();
  });
  it("sorts by last send and by name", () => {
    const o = new Map([["a1", row("a1", "2026-11-01T00:00:00Z")], ["a2", row("a2", "2026-11-02T00:00:00Z")]]);
    expect(sortCampaigns(list, "last_send", o).slice(0, 2).map((x) => x.id)).toEqual(["a2", "a1"]);
    expect(sortCampaigns(list, "name", o).map((x) => x.id)).toEqual(["a1", "a2", "d1", "done", "p1"]);
  });
});

describe("number phrases", () => {
  it("shows the count first and no percentage from zero", () => {
    expect(ofPhrase(18, 24)).toBe("18 of 24");
    expect(ofPhrase(1200, 3000)).toBe("1,200 of 3,000");
    expect(percent(18, 24)).toBe("75%");
    expect(percent(0, 0)).toBeNull();
    expect(isDirectional(19)).toBe(true);
    expect(isDirectional(20)).toBe(false);
  });
  it("words times relative to now", () => {
    const now = new Date("2026-11-03T12:00:00Z");
    expect(relativeTime(null, now)).toBe("Never");
    expect(relativeTime("2026-11-03T11:59:40Z", now)).toBe("Just now");
    expect(relativeTime("2026-11-03T11:48:00Z", now)).toBe("12 min ago");
    expect(relativeTime("2026-11-03T07:00:00Z", now)).toBe("5 h ago");
    expect(relativeTime("2026-11-01T11:00:00Z", now)).toBe("2 days ago");
    expect(relativeTime("2026-11-02T11:00:00Z", now)).toBe("1 day ago");
  });
  it("names sources in plain words", () => {
    expect(sourceLabel("linkedin_search")).toBe("LinkedIn search");
    expect(sourceLabel(null)).toBe("No audience yet");
    expect(sourceLabel("some_new_kind")).toBe("Some new kind");
  });
});

describe("bulk actions", () => {
  it("pauses only active campaigns and resumes only paused ones, counting the rest as skipped", () => {
    const sel = [c("a", { status: "active" }), c("p", { status: "paused" }), c("d")];
    expect(bulkTargets(sel, "pause")).toMatchObject({ skipped: 2, apply: [{ id: "a" }] });
    expect(bulkTargets(sel, "resume")).toMatchObject({ skipped: 2, apply: [{ id: "p" }] });
  });
});
