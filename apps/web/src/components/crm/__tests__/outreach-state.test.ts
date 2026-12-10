import { describe, expect, it } from "vitest";
import {
  DEFAULT_OUTREACH_SORT,
  hasScope,
  normalizeScope,
  paramsFromScope,
  toggleScope,
  scopeFromParams,
  withoutScope,
  OUTREACH_TILES,
  mapLegacyTrackerSearch,
  parseOutreachParams,
  parseFunnelParams,
  funnelChipLabel,
  funnelToFilter,
  sameStatuses,
  sumCounts,
  writeOutreachParams,
} from "../outreach-state";

const sp = (s: string) => new URLSearchParams(s);

describe("mapLegacyTrackerSearch: /lead-tracker to the Outreach view", () => {
  it("a bare /lead-tracker lands on the Outreach view", () => {
    expect(mapLegacyTrackerSearch("")).toBe("/crm/people?view=outreach");
  });
  it("carries campaign, status and q over", () => {
    const to = mapLegacyTrackerSearch("?campaign=c1&status=replied,messaged&q=jane%20doe");
    const p = new URL(to, "http://x").searchParams;
    expect(new URL(to, "http://x").pathname).toBe("/crm/people");
    expect(p.get("view")).toBe("outreach");
    expect(p.get("campaign")).toBe("c1");
    expect(p.get("status")).toBe("replied,messaged");
    expect(p.get("q")).toBe("jane doe");
  });
  it("accepts the older names (campaign_id, search) and drops unknown params and bad statuses", () => {
    const p = new URL(mapLegacyTrackerSearch("campaign_id=c9&search=acme&status=all,Replied,drop table;&utm=1"), "http://x").searchParams;
    expect(p.get("campaign")).toBe("c9");
    expect(p.get("q")).toBe("acme");
    expect(p.get("status")).toBe("replied");
    expect(p.has("utm")).toBe(false);
  });
});

describe("parse and write the view state", () => {
  it("defaults to All people and the recent sort", () => {
    expect(parseOutreachParams(sp(""))).toEqual({ view: "all", statuses: [], campaign: null, sheet: null, by: "sheets", q: "", sort: DEFAULT_OUTREACH_SORT });
  });
  it("reads a deep link", () => {
    expect(parseOutreachParams(sp("view=outreach&status=replied&campaign=c1&q=x&sort=progression"))).toEqual({
      view: "outreach", statuses: ["replied"], campaign: "c1", sheet: null, by: "campaigns", q: "x", sort: "progression",
    });
    expect(parseOutreachParams(sp("view=outreach&sort=bogus")).sort).toBe("recent");
  });
  it("switching to All people clears the outreach params, keeps the selection and unrelated ones", () => {
    const next = writeOutreachParams(sp("view=outreach&status=replied&campaign=c1&foo=bar"), { view: "all" });
    expect(next.toString()).toBe("campaign=c1&foo=bar");
  });
  it("setting a status or the default sort keeps the URL short", () => {
    expect(writeOutreachParams(sp("view=outreach"), { statuses: ["accepted", "messaged"] }).toString()).toBe("view=outreach&status=accepted%2Cmessaged");
    expect(writeOutreachParams(sp("view=outreach&sort=name"), { sort: "recent" }).toString()).toBe("view=outreach");
    expect(writeOutreachParams(sp("view=outreach&campaign=c1"), { campaign: null }).toString()).toBe("view=outreach");
  });
});

describe("counters", () => {
  const counts = { replied: 5, accepted: 3, messaged: 2, connection_sent: 7, pending: 4, initialized: 1, failed: 1, declined: 2 };
  it("sums the tracker's five groups", () => {
    const by = Object.fromEntries(OUTREACH_TILES.map((t) => [t.key, sumCounts(counts, t.statuses)]));
    expect(by).toEqual({ replied: 5, accepted: 5, waiting: 7, queued: 5, problem: 3 });
  });
  it("a tile is active when the selected statuses are exactly its statuses", () => {
    expect(sameStatuses(["messaged", "accepted"], ["accepted", "messaged"])).toBe(true);
    expect(sameStatuses(["accepted"], ["accepted", "messaged"])).toBe(false);
  });
});

describe("the lead sheet or campaign selection in the URL (Outreach view only)", () => {
  it("reads a deep link with a sheet: ?view=outreach&sheet=<id>", () => {
    expect(parseOutreachParams(sp("view=outreach&sheet=abc-1"))).toMatchObject({ sheet: "abc-1", campaign: null, by: "sheets" });
  });
  it("reads a deep link with a campaign: ?view=outreach&campaign=<id>, which means the Campaigns option", () => {
    expect(parseOutreachParams(sp("view=outreach&campaign=c-9"))).toMatchObject({ sheet: null, campaign: "c-9", by: "campaigns" });
  });
  it("with nothing selected, `by` chooses the option and defaults to Lead sheets", () => {
    expect(parseOutreachParams(sp("view=outreach")).by).toBe("sheets");
    expect(parseOutreachParams(sp("view=outreach&by=campaigns")).by).toBe("campaigns");
    expect(parseOutreachParams(sp("view=outreach&by=bogus")).by).toBe("sheets");
  });
  it("is a single selection: a link with both keeps the campaign", () => {
    expect(parseOutreachParams(sp("view=outreach&sheet=s1&campaign=c1"))).toMatchObject({ sheet: null, campaign: "c1" });
  });
  it("drops bad ids", () => {
    expect(parseOutreachParams(sp("view=outreach&sheet=x%27%3B--")).sheet).toBeNull();
    expect(parseOutreachParams(sp("view=outreach&sheet=bad id")).sheet).toBeNull();
  });
  it("reads the selection in All people too: ?sheet=<id> and ?campaign=<id> without a view", () => {
    expect(parseOutreachParams(sp("sheet=abc"))).toMatchObject({ view: "all", sheet: "abc", campaign: null, by: "sheets" });
    expect(parseOutreachParams(sp("campaign=c1&sheet=abc"))).toMatchObject({ view: "all", sheet: null, campaign: "c1", by: "campaigns" });
    expect(parseOutreachParams(sp("by=campaigns"))).toMatchObject({ view: "all", sheet: null, campaign: null, by: "campaigns" });
    expect(parseOutreachParams(sp("sheet=bad id")).sheet).toBeNull();
  });
  it("the Outreach-only params stay ignored in All people", () => {
    const p = parseOutreachParams(sp("sheet=abc&status=replied&notes=1&stage=replied"));
    expect(p.funnel).toBeUndefined();
    expect(p.notes).toBeUndefined();
  });

  describe("params of the earlier versions still load", () => {
    it("`list` keeps its first id as the sheet", () => {
      expect(parseOutreachParams(sp("view=outreach&list=a,b,c")).sheet).toBe("a");
      expect(parseOutreachParams(sp("view=outreach&list=bad id,b&list=c")).sheet).toBe("b");
    });
    it("`sheet` wins over `list`", () => {
      expect(parseOutreachParams(sp("view=outreach&sheet=s9&list=a")).sheet).toBe("s9");
    });
    it("`campaignState` is ignored, and so are unknown states", () => {
      const p = parseOutreachParams(sp("view=outreach&campaignState=active&sheet=s1"));
      expect(p).toMatchObject({ sheet: "s1", campaign: null });
      expect("campaignState" in p).toBe(false);
      expect(parseOutreachParams(sp("view=outreach&campaignState=paused")).sheet).toBeNull();
    });
    it("the next write drops both legacy params and keeps the rest", () => {
      const next = writeOutreachParams(sp("view=outreach&list=a,b&campaignState=active&foo=bar"), { statuses: ["replied"] });
      expect(next.has("list")).toBe(false);
      expect(next.has("campaignState")).toBe(false);
      expect(next.get("foo")).toBe("bar");
      expect(next.get("status")).toBe("replied");
    });
    it("the legacy /lead-tracker redirect maps lists to a sheet and drops the campaign status", () => {
      const p = new URL(mapLegacyTrackerSearch("?list=s1,s2&campaignState=active"), "http://x").searchParams;
      expect(p.get("view")).toBe("outreach");
      expect(p.get("sheet")).toBe("s1");
      expect(p.has("list")).toBe(false);
      expect(p.has("campaignState")).toBe(false);
      expect(new URL(mapLegacyTrackerSearch("lead_sheet_id=s9&campaign_state=no_campaign"), "http://x").searchParams.get("sheet")).toBe("s9");
      // a campaign wins when both are there
      expect(new URL(mapLegacyTrackerSearch("?campaign=c1&list=s1"), "http://x").searchParams.toString()).toBe("view=outreach&campaign=c1");
    });
  });

  it("writes a selection, keeps the URL short and clears it", () => {
    const a = writeOutreachParams(sp("view=outreach"), { sheet: "s1" });
    expect(a.toString()).toBe("view=outreach&sheet=s1");
    expect(writeOutreachParams(a, { sheet: null }).toString()).toBe("view=outreach");
  });
  it("choosing a campaign clears the sheet and the other way round (single selection)", () => {
    const a = writeOutreachParams(sp("view=outreach&sheet=s1"), { campaign: "c1" });
    expect(a.toString()).toBe("view=outreach&campaign=c1");
    expect(writeOutreachParams(a, { sheet: "s2" }).toString()).toBe("view=outreach&sheet=s2");
  });
  it("`by` is written only while nothing is selected", () => {
    expect(writeOutreachParams(sp("view=outreach"), { by: "campaigns" }).toString()).toBe("view=outreach&by=campaigns");
    expect(writeOutreachParams(sp("view=outreach&by=campaigns"), { by: "sheets" }).toString()).toBe("view=outreach");
    expect(writeOutreachParams(sp("view=outreach&by=campaigns"), { campaign: "c1" }).toString()).toBe("view=outreach&campaign=c1");
    // switching the option clears the selection: the rail passes both
    expect(writeOutreachParams(sp("view=outreach&sheet=s1"), { by: "campaigns", sheet: null, campaign: null }).toString()).toBe("view=outreach&by=campaigns");
  });
  it("switching views keeps the selection and the option (the same filter in both), and drops the other Outreach params", () => {
    const toAll = writeOutreachParams(sp("view=outreach&sheet=a&status=replied&sort=name&foo=bar"), { view: "all" });
    expect(toAll.toString()).toBe("sheet=a&foo=bar");
    expect(writeOutreachParams(toAll, { view: "outreach" }).toString()).toBe("sheet=a&foo=bar&view=outreach");
    expect(writeOutreachParams(sp("view=outreach&by=campaigns"), { view: "all" }).toString()).toBe("by=campaigns");
  });
  it("selection writes work in All people (no view param)", () => {
    expect(writeOutreachParams(sp(""), { sheet: "s1" }).toString()).toBe("sheet=s1");
    expect(writeOutreachParams(sp("sheet=s1"), { campaign: "c2" }).toString()).toBe("campaign=c2");
    expect(writeOutreachParams(sp("campaign=c2"), { campaign: null }).toString()).toBe("");
    expect(writeOutreachParams(sp(""), { by: "campaigns" }).toString()).toBe("by=campaigns");
  });
});

describe("rail behaviour: toggling a name", () => {
  const none = { campaign: null, sheet: null };
  it("selects a lead sheet, then clears it when clicked again", () => {
    const on = toggleScope(none, "sheets", "s1");
    expect(on).toEqual({ campaign: null, sheet: "s1", by: "sheets" });
    expect(toggleScope(on, "sheets", "s1")).toEqual({ campaign: null, sheet: null, by: "sheets" });
  });
  it("is a single selection: picking another name replaces it", () => {
    expect(toggleScope({ campaign: null, sheet: "s1" }, "sheets", "s2")).toEqual({ campaign: null, sheet: "s2", by: "sheets" });
    expect(toggleScope({ campaign: "c1", sheet: null }, "campaigns", "c2")).toEqual({ campaign: "c2", sheet: null, by: "campaigns" });
  });
  it("the two options do not share a selection", () => {
    expect(toggleScope({ campaign: null, sheet: "s1" }, "campaigns", "c1")).toEqual({ campaign: "c1", sheet: null, by: "campaigns" });
  });
  it("going through the URL: select, switch option (clears), select again, All people clears", () => {
    let url = sp("view=outreach");
    url = writeOutreachParams(url, toggleScope(parseOutreachParams(url), "sheets", "s1"));
    expect(parseOutreachParams(url)).toMatchObject({ sheet: "s1", by: "sheets" });
    url = writeOutreachParams(url, { by: "campaigns", sheet: null, campaign: null });
    expect(parseOutreachParams(url)).toMatchObject({ sheet: null, campaign: null, by: "campaigns" });
    url = writeOutreachParams(url, toggleScope(parseOutreachParams(url), "campaigns", "c7"));
    expect(url.toString()).toBe("view=outreach&campaign=c7");
    url = writeOutreachParams(url, { sheet: null, campaign: null });
    expect(url.toString()).toBe("view=outreach");
  });
});

describe("selection and saved views", () => {
  it("maps the URL state to the API filters: one sheet id or one campaign id, nothing else", () => {
    expect(scopeFromParams({ campaign: null, sheet: "s1" })).toEqual({ lead_sheet_ids: ["s1"] });
    expect(scopeFromParams({ campaign: "c1", sheet: null })).toEqual({ campaign_id: "c1" });
    expect(scopeFromParams({ campaign: null, sheet: null })).toEqual({});
  });
  it("a saved view round trip keeps the selection and the option", () => {
    for (const params of [{ campaign: null, sheet: "s1" }, { campaign: "c1", sheet: null }]) {
      const stored = JSON.parse(JSON.stringify({ tag_ids: ["t1"], ...scopeFromParams(params) })); // what the rail stores
      expect(paramsFromScope(stored)).toEqual({ ...params, by: params.campaign ? "campaigns" : "sheets" });
      expect(withoutScope(stored)).toEqual({ tag_ids: ["t1"] });
    }
  });
  it("restoring a view without a selection clears it", () => {
    expect(paramsFromScope({ tag_ids: ["t1"] })).toEqual({ campaign: null, sheet: null });
  });
  it("a view saved by an earlier version keeps its first list, drops the campaign status and compares equal after normalising", () => {
    const old = { tag_ids: ["t1"], lead_sheet_ids: ["ok", "other"], campaign_state: "active" as const };
    expect(paramsFromScope(old)).toEqual({ campaign: null, sheet: "ok", by: "sheets" });
    expect(normalizeScope(old)).toEqual({ tag_ids: ["t1"], lead_sheet_ids: ["ok"] });
    // not dirty just because the old view carried a campaign status
    expect(normalizeScope(old)).toEqual({ tag_ids: ["t1"], ...scopeFromParams(paramsFromScope(old)) });
  });
  it("restoring cleans what the server would reject", () => {
    expect(paramsFromScope({ lead_sheet_ids: ["bad id"], campaign_id: "x%27" })).toEqual({ campaign: null, sheet: null });
  });
  it("knows when a selection is set", () => {
    expect(hasScope({ campaign: "c1", sheet: null })).toBe(true);
    expect(hasScope({ campaign: null, sheet: "s1" })).toBe(true);
    expect(hasScope({ campaign: null, sheet: null })).toBe(false);
  });
});


describe("funnel drill-down params (additive)", () => {
  const URL_ = "view=outreach&campaign=c1&stage=replied&state=moved_on&from=2026-10-01&to=2026-10-31&anchor=added_in_period&tz=Europe/Berlin";
  it("an old link without them parses exactly as before (no funnel key)", () => {
    expect(parseOutreachParams(sp("view=outreach&campaign=c1"))).not.toHaveProperty("funnel");
  });
  it("reads stage, state and the cohort", () => {
    expect(parseOutreachParams(sp(URL_)).funnel).toEqual({ stage: "replied", state: "moved_on", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin" });
  });
  it("state defaults to reached and the anchor to contacted; a period needs both dates; junk is dropped", () => {
    expect(parseFunnelParams(sp("stage=accepted"))).toEqual({ stage: "accepted", state: "reached" });
    expect(parseFunnelParams(sp("from=2026-10-01&to=2026-10-31"))).toEqual({ from: "2026-10-01", to: "2026-10-31", anchor: "contacted_in_period" });
    expect(parseFunnelParams(sp("from=2026-10-01"))).toBeUndefined();
    expect(parseFunnelParams(sp("from=2026-10-31&to=2026-10-01"))).toBeUndefined();
    expect(parseFunnelParams(sp("stage=Replied;drop&state=everyone&tz=../x"))).toBeUndefined();
    expect(parseFunnelParams(sp("stage=replied&state=everyone"))).toEqual({ stage: "replied", state: "reached" });
  });
  it("is ignored outside the Outreach view", () => {
    expect(parseOutreachParams(sp("stage=replied"))).not.toHaveProperty("funnel");
  });
  it("writeOutreachParams sets, replaces and removes it, leaving other params alone", () => {
    const base = sp("view=outreach&campaign=c1&q=jane");
    const on = writeOutreachParams(base, { funnel: { stage: "accepted", state: "waiting" } });
    expect(on.get("stage")).toBe("accepted");
    expect(on.get("state")).toBe("waiting");
    expect(on.get("campaign")).toBe("c1");
    expect(on.get("q")).toBe("jane");
    const replaced = writeOutreachParams(on, { funnel: { from: "2026-10-01", to: "2026-10-02", anchor: "contacted_in_period" } });
    expect(replaced.has("stage")).toBe(false);
    expect(replaced.get("from")).toBe("2026-10-01");
    const off = writeOutreachParams(on, { funnel: undefined });
    for (const k of ["stage", "state", "from", "to", "anchor", "tz"]) expect(off.has(k)).toBe(false);
    expect(off.get("campaign")).toBe("c1");
    // leaving the Outreach view drops it too
    expect(writeOutreachParams(on, { view: "all" }).has("stage")).toBe(false);
  });
  it("the chip text and the API filter", () => {
    const f = parseFunnelParams(sp(URL_))!;
    expect(funnelChipLabel(f)).toMatch(/^Replied, moved on, .*Oct 1.* to .*Oct 31.*, added cohort$/);
    expect(funnelChipLabel({ stage: "accepted", state: "waiting" })).toBe("Accepted, still waiting");
    expect(funnelToFilter(f)).toEqual({ funnel: f });
    expect(funnelToFilter(undefined)).toEqual({});
  });
});

describe("saved funnel drill-down params (phase F4)", () => {
  const url = "view=outreach&campaign=c1&funnel_id=f-1&step=2&fv=3&state=waiting&fl=Mine%3A%20Replied&from=2026-10-01&to=2026-10-31&anchor=added_in_period&tz=Europe/Berlin";
  it("reads the funnel, the step, the version, the state and the period", () => {
    expect(parseOutreachParams(sp(url)).funnel).toEqual({
      funnel_id: "f-1", step: 2, version: 3, label: "Mine: Replied", state: "waiting", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin",
    });
  });
  it("sends the server only what it needs (never the chip label), and shows the label in the chip", () => {
    const f = parseOutreachParams(sp(url)).funnel!;
    expect(funnelToFilter(f)).toEqual({ funnel: { funnel_id: "f-1", step: 2, version: 3, state: "waiting", from: "2026-10-01", to: "2026-10-31", anchor: "added_in_period", tz: "Europe/Berlin" } });
    expect(funnelChipLabel(f)).toBe("Mine: Replied, still waiting, Oct 1 to Oct 31, added cohort");
  });
  it("drops malformed values and a saved funnel replaces a built-in stage", () => {
    expect(parseOutreachParams(sp("view=outreach&funnel_id=x'%20OR%201=1&step=1")).funnel).toBeUndefined();
    expect(parseOutreachParams(sp("view=outreach&funnel_id=f-1&step=99")).funnel).toBeUndefined();
    expect(parseOutreachParams(sp("view=outreach&funnel_id=f-1&step=-1")).funnel).toBeUndefined();
    expect(parseOutreachParams(sp("view=outreach&funnel_id=f-1&step=1&stage=replied")).funnel).toMatchObject({ funnel_id: "f-1", step: 1 });
    expect(parseOutreachParams(sp("view=outreach&funnel_id=f-1&step=1&stage=replied")).funnel?.stage).toBeUndefined();
  });
  it("round trips through the URL and is cleared with the chip", () => {
    const f = parseOutreachParams(sp(url)).funnel!;
    const written = writeOutreachParams(new URLSearchParams("view=outreach"), { funnel: f });
    expect(parseOutreachParams(written).funnel).toEqual(f);
    const cleared = writeOutreachParams(written, { funnel: undefined });
    for (const k of ["funnel_id", "step", "fv", "fl", "state", "from"]) expect(cleared.has(k)).toBe(false);
  });
});
