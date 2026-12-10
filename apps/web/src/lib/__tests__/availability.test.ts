import { describe, expect, it } from "vitest";
import { defaultWeek, describeException, fromWeekModel, noticeLabel, overrideProblem, splitExceptions, summarizeWeek, toException, toWeekModel, weekErrors, weeklyMinutes } from "../availability";

describe("week model", () => {
  it("round trips windows and sorts them", () => {
    const m = toWeekModel([
      { weekday: 1, start_minute: 780, end_minute: 1020 },
      { weekday: 1, start_minute: 540, end_minute: 720 },
      { weekday: 3, start_minute: 600, end_minute: 660 },
    ]);
    expect(m[1]).toEqual([{ start: 540, end: 720 }, { start: 780, end: 1020 }]);
    expect(fromWeekModel(m)).toEqual([
      { weekday: 1, start_minute: 540, end_minute: 720 },
      { weekday: 1, start_minute: 780, end_minute: 1020 },
      { weekday: 3, start_minute: 600, end_minute: 660 },
    ]);
  });
  it("starts a new schedule at Monday to Friday 09:00 to 17:00", () => {
    expect(weeklyMinutes(defaultWeek())).toBe(5 * 8 * 60);
    expect(summarizeWeek(defaultWeek())).toBe("Mon to Fri 09:00 to 17:00");
    expect(summarizeWeek({ 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] })).toBe("No open hours");
  });
  it("summarises split days and different hours", () => {
    const m = toWeekModel([
      { weekday: 1, start_minute: 540, end_minute: 720 },
      { weekday: 1, start_minute: 780, end_minute: 1020 },
      { weekday: 2, start_minute: 540, end_minute: 720 },
      { weekday: 2, start_minute: 780, end_minute: 1020 },
      { weekday: 6, start_minute: 600, end_minute: 840 },
    ]);
    expect(summarizeWeek(m)).toBe("Mon to Tue 09:00 to 12:00, 13:00 to 17:00; Sat 10:00 to 14:00");
  });
  it("flags a window that ends before it starts and windows that overlap", () => {
    expect(weekErrors(toWeekModel([{ weekday: 2, start_minute: 600, end_minute: 600 }]))[2]).toMatch(/end must be after/);
    expect(weekErrors(toWeekModel([{ weekday: 4, start_minute: 540, end_minute: 700 }, { weekday: 4, start_minute: 660, end_minute: 900 }]))[4]).toMatch(/overlaps/);
    expect(weekErrors(toWeekModel([{ weekday: 4, start_minute: 540, end_minute: 700 }, { weekday: 4, start_minute: 700, end_minute: 900 }]))).toEqual({});
    expect(weekErrors(defaultWeek())).toEqual({});
  });
});

describe("date overrides", () => {
  const base = { kind: "block" as const, date: "2026-12-24", allDay: true, start: 540, end: 1020, label: "" };
  it("validates a new override", () => {
    expect(overrideProblem(base, "2026-11-05")).toBeNull();
    expect(overrideProblem({ ...base, date: "" }, "2026-11-05")).toMatch(/Pick a date/);
    expect(overrideProblem({ ...base, date: "2026-11-01" }, "2026-11-05")).toMatch(/today or a later/);
    expect(overrideProblem({ ...base, kind: "open" }, "2026-11-05")).toMatch(/start and an end/);
    expect(overrideProblem({ ...base, allDay: false, start: 600, end: 540 }, "2026-11-05")).toMatch(/end must be after/);
    expect(overrideProblem({ ...base, label: "x".repeat(121) }, "2026-11-05")).toMatch(/120/);
  });
  it("turns drafts into the API shape and describes them", () => {
    expect(toException(base)).toEqual({ kind: "block", date: "2026-12-24", start_minute: 0, end_minute: 1440, label: null, source: "user" });
    expect(toException({ ...base, kind: "open", allDay: false, start: 600, end: 720, label: " Saturday shift " })).toMatchObject({ kind: "open", start_minute: 600, end_minute: 720, label: "Saturday shift" });
    expect(describeException({ kind: "block", start_minute: 0, end_minute: 1440 })).toBe("Not available all day");
    expect(describeException({ kind: "block", start_minute: 780, end_minute: 900 })).toBe("Not available 13:00 to 15:00");
    expect(describeException({ kind: "open", start_minute: 600, end_minute: 720 })).toBe("Extra hours 10:00 to 12:00");
  });
  it("keeps past overrides out of sight but counted", () => {
    const r = splitExceptions([{ date: "2026-10-01" }, { date: "2026-12-24" }, { date: "2026-11-05" }], "2026-11-05");
    expect(r.upcoming.map((e) => e.date)).toEqual(["2026-11-05", "2026-12-24"]);
    expect(r.pastCount).toBe(1);
  });
  it("writes notice in words", () => {
    expect(noticeLabel(0)).toBe("No notice needed");
    expect(noticeLabel(240)).toBe("4 hours");
    expect(noticeLabel(60)).toBe("1 hour");
    expect(noticeLabel(1440)).toBe("1 day");
    expect(noticeLabel(2880)).toBe("2 days");
    expect(noticeLabel(90)).toBe("90 minutes");
  });
});
