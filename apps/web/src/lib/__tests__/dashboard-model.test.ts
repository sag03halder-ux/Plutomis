import { describe, expect, it } from "vitest";
import { rateStat } from "../metrics";
import { acceptanceFromFunnel, buildKpis, campaignRows, campaignStatus, capacityOf, isQuiet, seriesPoints, shortDay, tickInterval, timeAgo, todayLine, visibleAttention } from "../dashboard-model";

describe("buildKpis", () => {
  const stats = { profileViews: 20, invitesSent: 120, accepted: 41, messagesSent: 38, inMails: 0, replies: 9 };
  it("keeps the count behind every rate", () => {
    const k = buildKpis(stats, [{ status: "active" }, { status: "draft" }, { status: "ACTIVE" }], rateStat(41, 120));
    expect(k.invites.value).toBe(120);
    expect(k.acceptance).toMatchObject({ percent: 34, detail: "41 of 120", directional: false });
    expect(k.reply).toMatchObject({ percent: 24, detail: "9 of 38" });
    expect(k.campaigns).toEqual({ sending: 2, total: 3 });
  });
  it("says there is no data instead of 0% when nothing was sent", () => {
    const k = buildKpis({ ...stats, invitesSent: 0, accepted: 0, messagesSent: 0, replies: 0 }, [], rateStat(0, 0));
    expect(k.acceptance?.empty).toBe(true);
    expect(k.reply.empty).toBe(true);
    expect(k.campaigns).toEqual({ sending: 0, total: 0 });
  });
  it("marks small samples directional", () => {
    expect(buildKpis({ ...stats, invitesSent: 12, accepted: 5 }, [], rateStat(5, 12)).acceptance?.directional).toBe(true);
  });
  it("never derives the acceptance rate from the daily counters (they can disagree with the funnel)", () => {
    expect(buildKpis({ ...stats, invitesSent: 10, accepted: 0 }, []).acceptance).toBeNull();
  });
});

describe("acceptance rate from the funnel", () => {
  const stages = [
    { key: "added", tracked: true, reached: 40 },
    { key: "request_sent", tracked: true, reached: 10 },
    { key: "accepted", tracked: true, reached: 4 },
  ];
  it("is accepted over request sent, the funnel's own counts", () => {
    expect(acceptanceFromFunnel(stages)).toMatchObject({ detail: "4 of 10", percent: 40, directional: true });
  });
  it("is not a number when the funnel does not track both stages or has not loaded", () => {
    expect(acceptanceFromFunnel(undefined)).toBeNull();
    expect(acceptanceFromFunnel(stages.filter((s) => s.key !== "accepted"))).toBeNull();
    expect(acceptanceFromFunnel([{ key: "request_sent", reached: 5 }, { key: "accepted", tracked: false }])).toBeNull();
  });
  it("is no data (not 0%) when nobody was contacted", () => {
    expect(acceptanceFromFunnel([{ key: "request_sent", tracked: true, reached: 0 }, { key: "accepted", tracked: true, reached: 0 }])?.empty).toBe(true);
  });
});

describe("chart series", () => {
  const data = { invitesSent: [{ name: "2026-10-31", value: 4 }, { name: "2026-10-30", value: -3 }, { name: "2026-10-29", value: Number.NaN }] };
  it("sorts oldest first and reads broken values as zero", () => {
    expect(seriesPoints(data, "invitesSent")).toEqual([{ date: "2026-10-29", value: 0 }, { date: "2026-10-30", value: 0 }, { date: "2026-10-31", value: 4 }]);
    expect(seriesPoints(undefined, "replies")).toEqual([]);
  });
  it("calls an empty or all zero series quiet", () => {
    expect(isQuiet([])).toBe(true);
    expect(isQuiet([{ date: "a", value: 0 }])).toBe(true);
    expect(isQuiet([{ date: "a", value: 1 }])).toBe(false);
  });
  it("labels every day up to 14 days, then weekly", () => {
    expect(tickInterval(7)).toBe(0);
    expect(tickInterval(14)).toBe(0);
    expect(tickInterval(30)).toBe(6);
  });
  it("labels about four days on a narrow screen", () => {
    expect(tickInterval(8, true)).toBe(1);
    expect(tickInterval(30, true)).toBe(7);
    expect(tickInterval(3, true)).toBe(0);
  });
  it("formats a UTC day the same everywhere", () => {
    expect(shortDay("2026-10-31")).toBe("31 Oct");
    expect(shortDay("2026-10-31T23:30:00Z")).toBe("31 Oct");
    expect(shortDay("junk")).toBe("junk");
  });
});

describe("campaignRows", () => {
  const mk = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, name: id, status, updated_at: "2026-10-30T00:00:00Z", ...over });
  it("puts active first, then paused, then the rest by recent change, and takes five", () => {
    const rows = campaignRows([
      mk("d1", "draft"), mk("a-old", "active", { updated_at: "2026-10-01T00:00:00Z" }), mk("p", "paused"), mk("a-new", "active"), mk("c", "completed"), mk("d2", "draft"), mk("d3", "draft"),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["a-new", "a-old", "p", "c", "d1"]);
  });
  it("uses sent and messaged as denominators and never lets the numerator exceed them", () => {
    const [r] = campaignRows([mk("x", "active", { sent_count: 60, accepted_count: 18, messages_sent_count: 10, replies_received_count: 12, total_leads: 60 })]);
    expect(r!.accepted).toEqual({ n: 18, of: 60 });
    expect(r!.replied).toEqual({ n: 10, of: 10 });
    expect(r!.leads).toBe(60);
  });
  it("shows nothing for a rate when nothing was sent", () => {
    const [r] = campaignRows([mk("x", "draft")]);
    expect(r!.accepted).toBeNull();
    expect(r!.replied).toBeNull();
  });
});

describe("campaignStatus", () => {
  it("maps known statuses and never shows an unknown one as active", () => {
    expect(campaignStatus("active")).toEqual({ tone: "success", label: "Active" });
    expect(campaignStatus("paused").tone).toBe("warning");
    expect(campaignStatus("weird_state")).toEqual({ tone: "neutral", label: "Weird state" });
  });
});

describe("capacityOf", () => {
  it("is a percent of the budget, capped, with an at limit flag", () => {
    expect(capacityOf(5, 20)).toEqual({ percent: 25, atLimit: false });
    expect(capacityOf(20, 20)).toEqual({ percent: 100, atLimit: true });
    expect(capacityOf(25, 20)).toEqual({ percent: 100, atLimit: true });
    expect(capacityOf(3, 0)).toEqual({ percent: 0, atLimit: false });
  });
});

describe("visibleAttention", () => {
  const items = [1, 2, 3, 4, 5, 6, 7];
  it("shows five and says how many are hidden, or everything once expanded", () => {
    expect(visibleAttention(items, false)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 2 });
    expect(visibleAttention(items, true)).toEqual({ shown: items, hidden: 0 });
    expect(visibleAttention([1, 2], false)).toEqual({ shown: [1, 2], hidden: 0 });
  });
});

describe("header and time", () => {
  it("names the day in the workspace zone", () => {
    expect(todayLine(new Date("2026-11-01T12:00:00Z"), "Europe/Amsterdam")).toBe("Sunday 1 November, Europe/Amsterdam");
    expect(todayLine(new Date("2026-11-01T23:30:00Z"), "Asia/Tokyo")).toBe("Monday 2 November, Asia/Tokyo");
    expect(todayLine(new Date("2026-11-01T12:00:00Z"), "Not/AZone")).toBe("Sunday 1 November");
  });
  it("says how long ago", () => {
    const now = Date.parse("2026-11-01T12:00:00Z");
    expect(timeAgo("2026-11-01T11:59:40Z", now)).toBe("Just now");
    expect(timeAgo("2026-11-01T11:15:00Z", now)).toBe("45m ago");
    expect(timeAgo("2026-11-01T06:00:00Z", now)).toBe("6h ago");
    expect(timeAgo("2026-10-29T12:00:00Z", now)).toBe("3d ago");
    expect(timeAgo(null, now)).toBe("-");
  });
});
