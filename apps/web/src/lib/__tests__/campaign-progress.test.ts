import { describe, expect, it } from "vitest";
import { buildCampaignProgress, PROGRESS_STAGES } from "../campaign-progress";

describe("buildCampaignProgress", () => {
  it("puts every lead in exactly one stage so the counts add up to the total", () => {
    const byStatus = { pending: 4, initialized: 1, viewing_profile: 3, connection_sent: 20, accepted: 10, sending_message: 2, messaged: 5, replied: 6, completed: 7, declined: 2, failed: 1, mystery: 3 };
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const p = buildCampaignProgress(total, byStatus);
    expect(p.rows.reduce((s, r) => s + r.count, 0)).toBe(total);
    expect(p.rows.find((r) => r.key === "accepted")!.count).toBe(12); // accepted + sending_message
    expect(p.rows.find((r) => r.key === "stopped")!.count).toBe(3);
    expect(p.rows.find((r) => r.key === "other")!.count).toBe(3); // unknown statuses are not lost
  });

  it("started = everything except not-started; replied and completed have their own percentages", () => {
    const p = buildCampaignProgress(200, { pending: 20, initialized: 0, connection_sent: 100, replied: 40, completed: 40 });
    expect(p.started).toBe(180);
    expect(p.startedPercent).toBe(90);
    expect(p.replied).toBe(40);
    expect(p.repliedPercent).toBe(20);
    expect(p.completedPercent).toBe(20);
  });

  it("never exceeds 100% and does not divide by zero", () => {
    expect(buildCampaignProgress(0, {}).startedPercent).toBe(0);
    const p = buildCampaignProgress(5, { replied: 8 }); // counts disagree with the total
    expect(p.total).toBe(8);
    expect(p.rows.every((r) => r.percent <= 100)).toBe(true);
  });

  it("stage statuses do not overlap", () => {
    const all = PROGRESS_STAGES.flatMap((s) => s.statuses);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("goal / ended / in progress (the headline)", () => {
  it("does not call a campaign 98% done because profiles were viewed", () => {
    // the real shape of a busy campaign: almost everything touched, almost nothing concluded
    const p = buildCampaignProgress(217, { pending: 4, viewing_profile: 100, connection_sent: 85, accepted: 6, messaged: 6, replied: 1, completed: 1, declined: 5, failed: 4, withdrawn: 3, paused: 2 });
    expect(p.startedPercent).toBeGreaterThan(95); // "started" looks nearly done...
    expect(p.goal).toBe(2); // ...but only a reply and a completion reached the goal
    expect(p.goalPercent).toBe(0.9);
    expect(p.ended).toBe(12);
  });

  it("the three groups add up to the leads still in the campaign", () => {
    const p = buildCampaignProgress(100, { pending: 20, connection_sent: 30, accepted: 10, replied: 5, completed: 5, declined: 8, paused: 2, ignored: 20 });
    expect(p.active).toBe(80);
    expect(p.goal + p.ended + p.inProgress).toBe(80);
    expect(p.goal).toBe(10);
    expect(p.ended).toBe(8);
    expect(p.inProgress).toBe(62); // not started, invited, accepted, paused
    expect(p.goalPercent + p.endedPercent + p.inProgressPercent).toBeCloseTo(100, 0);
  });

  it("paused leads are still in progress, accepted leads are not yet the goal", () => {
    const p = buildCampaignProgress(10, { paused: 5, accepted: 5 });
    expect(p.goal).toBe(0);
    expect(p.inProgress).toBe(10);
  });

  it("an empty campaign is 0 and a fully successful one is 100", () => {
    expect(buildCampaignProgress(0, {}).goalPercent).toBe(0);
    expect(buildCampaignProgress(4, { replied: 2, completed: 2 }).goalPercent).toBe(100);
  });
});

describe("bar colours", () => {
  it("every stage has its own colour, so no two neighbouring parts of the bar look the same", () => {
    const tones = PROGRESS_STAGES.map((s) => s.tone);
    expect(new Set(tones).size).toBe(tones.length);
  });
});
