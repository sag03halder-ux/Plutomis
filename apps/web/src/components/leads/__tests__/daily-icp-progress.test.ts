import { describe, expect, it } from "vitest";
import { progressLines } from "../DailyIcpPanel";

describe("what the sheet says about the day's target", () => {
  it("says nothing for a sheet that never ran or whose last result was a skip", () => {
    expect(progressLines(null)).toEqual([]);
    expect(progressLines({ skipped: "backlog", day: "2026-11-05" })).toEqual([]);
    expect(progressLines({ added: 2, target: 14 })).toEqual([]);
  });
  it("says it keeps trying every 15 minutes, without repeating anyone, while it is short", () => {
    expect(progressLines({ day_added: 3, day_target: 14, stopped: "budget", next_relax_level: 0 }).join(" ")).toBe("Today: 3 of 14. It keeps trying every 15 minutes until it has 14 new people, without repeating anyone.");
  });
  it("says every hour after a slow-down", () => {
    expect(progressLines({ day_added: 0, day_target: 14, stopped: "rate_limited" }).join(" ")).toMatch(/every hour/);
  });
  it("says plainly that it loosened the industries, then the size", () => {
    expect(progressLines({ day_added: 0, day_target: 14, stopped: "budget", next_relax_level: 1 }).join(" ")).toMatch(/outside your industries\. Each such lead says so/);
    expect(progressLines({ day_added: 0, day_target: 14, stopped: "budget", next_relax_level: 2 }).join(" ")).toMatch(/wider company size/);
  });
  it("says when the day is done, and when it has tried everything or the account's calls are used up", () => {
    expect(progressLines({ day_added: 14, day_target: 14, stopped: "target" })).toEqual(["Today: 14 of 14."]);
    expect(progressLines({ day_added: 6, day_target: 14, exhausted: true, next_relax_level: 2 }).join(" ")).toMatch(/starts again tomorrow/);
    expect(progressLines({ day_added: 6, day_target: 14, stopped: "account_budget" }).join(" ")).toMatch(/used its calls for today/);
  });
});
