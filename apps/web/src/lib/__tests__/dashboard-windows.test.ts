import { describe, expect, it } from "vitest";
import { campaignRows, RANGE_LABEL } from "../dashboard-model";
import { counterOrDerived, leadDerivedCounts } from "../campaign-progress";

describe("lead-derived campaign counts", () => {
  it("count a lead for every step it must have passed", () => {
    const d = leadDerivedCounts({ pending: 5, connection_sent: 4, accepted: 3, messaged: 2, replied: 1, declined: 7 });
    expect(d).toEqual({ invitesSent: 10, accepted: 6, messagesSent: 3, replies: 1 });
    expect(leadDerivedCounts(undefined)).toEqual({ invitesSent: 0, accepted: 0, messagesSent: 0, replies: 0 });
  });
  it("use the stored counter when it has a value and the derived one when it is missing", () => {
    expect(counterOrDerived(12, 40)).toBe(12);
    expect(counterOrDerived(0, 40)).toBe(40);
    expect(counterOrDerived(undefined, 40)).toBe(40);
    expect(counterOrDerived(null, 0)).toBe(0);
  });
});

describe("campaign rows on Today", () => {
  const leads = new Map([["c1", { total: 20, by_status: { pending: 5, connection_sent: 6, accepted: 5, messaged: 3, replied: 1 } }]]);
  it("show the lead-derived 'x of y' instead of a dash when the row counters were never kept", () => {
    const [seeded] = campaignRows([{ id: "c1", name: "Seeded", status: "active", sent_count: 0, accepted_count: 0, messages_sent_count: 0 }], 5, leads);
    expect(seeded.accepted).toEqual({ n: 9, of: 15 });
    expect(seeded.replied).toEqual({ n: 1, of: 4 });
    expect(seeded.leads).toBe(20);
    const [withoutData] = campaignRows([{ id: "c1", name: "Seeded", status: "active" }], 5);
    expect(withoutData.accepted).toBeNull();
  });
  it("keep a maintained counter as it is", () => {
    const [kept] = campaignRows([{ id: "c1", name: "Kept", status: "active", sent_count: 60, accepted_count: 18, messages_sent_count: 10, replies_received_count: 2, total_leads: 99 }], 5, leads);
    expect(kept.accepted).toEqual({ n: 18, of: 60 });
    expect(kept.replied).toEqual({ n: 2, of: 10 });
    expect(kept.leads).toBe(99);
  });
});

describe("range labels", () => {
  it("name the window of every range", () => {
    expect(RANGE_LABEL).toEqual({ "7d": "Last 7 days", "30d": "Last 30 days", all: "All time" });
  });
});
