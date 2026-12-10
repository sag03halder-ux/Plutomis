import { describe, expect, it } from "vitest";
import {
  DEFAULT_FILTERS, bucketByDate, filterBookings, filtersActive, firstWorkingMinute, gridScrollTarget, inviteState, layoutLanes, meetingLink, needsOutcome, nowPosition, pickViewSchedule, reasonText, segmentsForDate, shiftAnchor, statusMeta, viewWindow,
  type BookingLike,
} from "../calendar-view";

const b = (id: string, start: string, end: string, over: Partial<BookingLike> = {}): BookingLike => ({
  id, host_user_id: "u1", meeting_type_id: "mt1", lead_id: null, person_id: null, attendee: { name: "Ann Lee", email: "ann@example.com" }, starts_at: start, ends_at: end, status: "confirmed", outcome: { value: "none" }, ...over,
});

describe("viewWindow", () => {
  it("a Berlin day on the spring-forward date is 23 hours long, the fall-back day 25", () => {
    const spring = viewWindow("day", "2026-03-29", "Europe/Berlin");
    expect((Date.parse(spring.to) - Date.parse(spring.from)) / 3_600_000).toBe(23);
    const fall = viewWindow("day", "2026-10-25", "Europe/Berlin");
    expect((Date.parse(fall.to) - Date.parse(fall.from)) / 3_600_000).toBe(25);
  });

  it("a week window spans seven local days and a month window 42 (6 rows)", () => {
    const w = viewWindow("week", "2026-03-27", "Europe/Berlin"); // week of the clock change
    expect(w.dates).toHaveLength(7);
    expect(w.dates[0]).toBe("2026-03-23");
    expect((Date.parse(w.to) - Date.parse(w.from)) / 3_600_000).toBe(7 * 24 - 1);
    expect(viewWindow("month", "2026-11-15", "Asia/Kolkata").dates).toHaveLength(42);
  });

  it("the same date has different instants in different zones", () => {
    const a = viewWindow("day", "2026-11-05", "Asia/Kolkata");
    expect(a.from).toBe("2026-11-04T18:30:00.000Z");
    expect(a.to).toBe("2026-11-05T18:30:00.000Z");
  });
});

describe("shiftAnchor", () => {
  it("moves by a day, a week or a month and clamps the day number", () => {
    expect(shiftAnchor("day", "2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftAnchor("week", "2026-11-05", -1)).toBe("2026-10-29");
    expect(shiftAnchor("month", "2026-01-31", 1)).toBe("2026-02-28");
    expect(shiftAnchor("month", "2026-03-31", -1)).toBe("2026-02-28");
    expect(shiftAnchor("month", "2026-12-15", 1)).toBe("2027-01-15");
  });
});

describe("filterBookings", () => {
  const list = [
    b("a", "2026-11-05T09:00:00Z", "2026-11-05T09:30:00Z"),
    b("b", "2026-11-05T10:00:00Z", "2026-11-05T10:30:00Z", { status: "cancelled", host_user_id: "u2" }),
    b("c", "2026-11-05T11:00:00Z", "2026-11-05T11:30:00Z", { meeting_type_id: "mt2", lead_id: "l1", attendee: { name: "Bo Chen", email: null } }),
    b("d", "2026-11-05T12:00:00Z", "2026-11-05T12:30:00Z", { status: "needs_attention", person_id: "p1" }),
  ];
  it("hides cancelled meetings by default and shows them on request", () => {
    expect(filterBookings(list, DEFAULT_FILTERS).map((x) => x.id)).toEqual(["a", "c", "d"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, status: "all" })).toHaveLength(4);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, status: "cancelled" }).map((x) => x.id)).toEqual(["b"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, status: "needs_attention" }).map((x) => x.id)).toEqual(["d"]);
  });
  it("filters by host, meeting type, lead link and search text", () => {
    expect(filterBookings(list, { ...DEFAULT_FILTERS, status: "all", host: "u2" }).map((x) => x.id)).toEqual(["b"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, meetingType: "mt2" }).map((x) => x.id)).toEqual(["c"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, lead: "linked" }).map((x) => x.id)).toEqual(["c", "d"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, lead: "unlinked" }).map((x) => x.id)).toEqual(["a"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, search: " ANN@EX " }).map((x) => x.id)).toEqual(["a", "d"]);
    expect(filterBookings(list, { ...DEFAULT_FILTERS, search: "chen" }).map((x) => x.id)).toEqual(["c"]);
  });
  it("tells whether any filter is set", () => {
    expect(filtersActive(DEFAULT_FILTERS)).toBe(false);
    expect(filtersActive({ ...DEFAULT_FILTERS, search: "x" })).toBe(true);
    expect(filtersActive({ ...DEFAULT_FILTERS, status: "all" })).toBe(true);
  });
});

describe("segments and lanes", () => {
  it("places a meeting at its wall minutes in the viewing zone", () => {
    const seg = segmentsForDate([b("a", "2026-11-05T13:00:00Z", "2026-11-05T13:45:00Z")], "2026-11-05", "Europe/Berlin");
    expect(seg).toHaveLength(1);
    expect(seg[0]).toMatchObject({ startMin: 14 * 60, endMin: 14 * 60 + 45 });
    expect(segmentsForDate([b("a", "2026-11-05T13:00:00Z", "2026-11-05T13:45:00Z")], "2026-11-06", "Europe/Berlin")).toHaveLength(0);
  });

  it("a meeting past midnight is on both days, clipped; a late night Berlin meeting is on the right local day for New York too", () => {
    const m = b("a", "2026-11-05T22:30:00Z", "2026-11-05T23:30:00Z"); // 23:30 to 00:30 Berlin
    const day1 = segmentsForDate([m], "2026-11-05", "Europe/Berlin");
    const day2 = segmentsForDate([m], "2026-11-06", "Europe/Berlin");
    expect(day1[0]).toMatchObject({ startMin: 23 * 60 + 30, endMin: 1440 });
    expect(day2[0]).toMatchObject({ startMin: 0, endMin: 30 });
    expect(segmentsForDate([m], "2026-11-05", "America/New_York")[0]).toMatchObject({ startMin: 17 * 60 + 30 });
  });

  it("a meeting that ends exactly at local midnight stays on its own day", () => {
    const m = b("a", "2026-11-05T22:30:00Z", "2026-11-05T23:00:00Z"); // 23:30 to 00:00 Berlin
    expect(segmentsForDate([m], "2026-11-06", "Europe/Berlin")).toHaveLength(0);
    const buckets = bucketByDate([m], ["2026-11-05", "2026-11-06"], "Europe/Berlin");
    expect(buckets.get("2026-11-05")).toHaveLength(1);
    expect(buckets.get("2026-11-06")).toHaveLength(0);
  });

  it("the half-hour zone puts a 09:00 UTC meeting at 14:30", () => {
    const seg = segmentsForDate([b("a", "2026-11-05T09:00:00Z", "2026-11-05T09:30:00Z")], "2026-11-05", "Asia/Kolkata");
    expect(seg[0].startMin).toBe(14 * 60 + 30);
  });

  it("gives very short meetings a minimum height", () => {
    const seg = segmentsForDate([b("a", "2026-11-05T09:00:00Z", "2026-11-05T09:05:00Z")], "2026-11-05", "UTC");
    expect(seg[0].endMin - seg[0].startMin).toBe(20);
  });

  it("lays overlapping meetings side by side and lets later clusters use the full width", () => {
    const segs = segmentsForDate(
      [
        b("a", "2026-11-05T09:00:00Z", "2026-11-05T10:00:00Z"),
        b("b", "2026-11-05T09:30:00Z", "2026-11-05T10:30:00Z"),
        b("c", "2026-11-05T10:00:00Z", "2026-11-05T10:45:00Z"),
        b("d", "2026-11-05T13:00:00Z", "2026-11-05T14:00:00Z"),
      ],
      "2026-11-05",
      "UTC",
    );
    const laid = layoutLanes(segs);
    const by = Object.fromEntries(laid.map((l) => [l.item.id, l]));
    expect(by.a).toMatchObject({ lane: 0, lanes: 2 });
    expect(by.b).toMatchObject({ lane: 1, lanes: 2 });
    expect(by.c).toMatchObject({ lane: 0, lanes: 2 });
    expect(by.d).toMatchObject({ lane: 0, lanes: 1 });
  });

  it("nowPosition is null outside the day and a wall minute inside it", () => {
    const now = Date.parse("2026-11-05T13:20:00Z");
    expect(nowPosition(now, "2026-11-05", "Europe/Berlin")).toBe(14 * 60 + 20);
    expect(nowPosition(now, "2026-11-06", "Europe/Berlin")).toBeNull();
  });
});

describe("status", () => {
  it("every status has plain words, an unknown one still renders", () => {
    expect(statusMeta("confirmed")).toMatchObject({ label: "Confirmed", tone: "green" });
    expect(statusMeta("no_show").label).toBe("No show");
    expect(statusMeta("needs_attention").tone).toBe("amber");
    expect(statusMeta("weird").label).toBe("weird");
    expect(reasonText("calendar_reauth_required")).toMatch(/reconnected/);
    expect(reasonText("some_new_code")).toBe("some new code");
    expect(reasonText(null)).toBeNull();
  });
  it("a confirmed meeting that is over without an outcome needs one", () => {
    const now = Date.parse("2026-11-05T12:00:00Z");
    expect(needsOutcome(b("a", "2026-11-05T09:00:00Z", "2026-11-05T09:30:00Z"), now)).toBe(true);
    expect(needsOutcome(b("a", "2026-11-05T11:45:00Z", "2026-11-05T12:15:00Z"), now)).toBe(false);
    expect(needsOutcome(b("a", "2026-11-05T09:00:00Z", "2026-11-05T09:30:00Z", { outcome: { value: "held" } }), now)).toBe(false);
    expect(needsOutcome(b("a", "2026-11-05T09:00:00Z", "2026-11-05T09:30:00Z", { status: "cancelled" }), now)).toBe(false);
  });
});

describe("where the day and week views open", () => {
  const berlin = { timezone: "Europe/Berlin", weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1020 })) };
  it("is the first working hour in the shown zone, so an hour before it is the scroll target", () => {
    expect(firstWorkingMinute(berlin, "2026-11-10", "Europe/Berlin")).toBe(540);
    expect(gridScrollTarget(540)).toBe(480);
    // the same 09:00 in Berlin reads 03:00 for someone viewing in New York (UTC-5 vs UTC+1): the view opens at 02:00, not at a fixed 04:00
    expect(firstWorkingMinute(berlin, "2026-11-10", "America/New_York")).toBe(180);
    expect(gridScrollTarget(180)).toBe(120);
  });
  it("follows daylight saving on the days on screen", () => {
    // New York changes on 14 March 2027, Berlin on 28 March: in between the gap is five hours, not six
    expect(firstWorkingMinute(berlin, "2027-03-02", "America/New_York")).toBe(180); // Berlin UTC+1, New York UTC-5
    expect(firstWorkingMinute(berlin, "2027-03-20", "America/New_York")).toBe(240); // Berlin UTC+1, New York UTC-4
  });
  it("uses the earliest start of the week and ignores empty windows", () => {
    const mixed = { timezone: "UTC", weekly: [{ weekday: 1, start_minute: 600, end_minute: 900 }, { weekday: 2, start_minute: 480, end_minute: 480 }, { weekday: 3, start_minute: 420, end_minute: 700 }] };
    expect(firstWorkingMinute(mixed, "2026-11-10", "UTC")).toBe(420);
    expect(firstWorkingMinute({ timezone: "UTC", weekly: [] }, "2026-11-10", "UTC")).toBeNull();
    expect(firstWorkingMinute(null, "2026-11-10", "UTC")).toBeNull();
  });
  it("falls back to one hour before 09:00 and never goes below midnight", () => {
    expect(gridScrollTarget(null)).toBe(480);
    expect(gridScrollTarget(30)).toBe(0);
  });
  it("picks the filtered host's schedule, else the user's, else the earliest", () => {
    const a = { user_id: "a", is_default: true, timezone: "UTC", weekly: [{ start_minute: 600 }] };
    const b = { user_id: "b", is_default: true, timezone: "UTC", weekly: [{ start_minute: 420 }] };
    const b2 = { user_id: "b", is_default: false, timezone: "UTC", weekly: [{ start_minute: 300 }] };
    expect(pickViewSchedule([a, b, b2], "a", "b")).toBe(a);
    expect(pickViewSchedule([a, b, b2], "all", "b")).toBe(b);
    expect(pickViewSchedule([a, b, b2], "all", "zzz")).toBe(b2);
    expect(pickViewSchedule([a, b], "nobody", "a")).toBeNull();
    expect(pickViewSchedule([], "all", "a")).toBeNull();
  });
});

describe("meetingLink", () => {
  const m = (over: Record<string, unknown> = {}) => ({ status: "confirmed", location: { kind: "meet", value: null as string | null }, meet_url: null as string | null, external: { provider: "google_calendar" as string | null, sync_state: "synced" }, ...over });
  it("returns the Meet link when there is one", () => {
    expect(meetingLink(m({ meet_url: "https://meet.google.com/abc" }))).toEqual({ kind: "link", url: "https://meet.google.com/abc" });
  });
  it("uses a typed custom link", () => {
    expect(meetingLink(m({ location: { kind: "custom_link", value: "https://zoom.us/j/1" } }))).toEqual({ kind: "link", url: "https://zoom.us/j/1" });
  });
  it("says a booking saved without Google Calendar has no link and why", () => {
    const r = meetingLink(m({ external: { provider: null, sync_state: "none" } }));
    expect(r.kind).toBe("missing_no_calendar");
  });
  it("flags a synced event with no link", () => {
    expect(meetingLink(m()).kind).toBe("missing");
  });
  it("is still being created while pending", () => {
    expect(meetingLink(m({ status: "pending" })).kind).toBe("creating");
  });
  it("needs nothing for phone or in-person meetings or finished ones", () => {
    expect(meetingLink(m({ location: { kind: "phone", value: "+1" } })).kind).toBe("not_needed");
    expect(meetingLink(m({ status: "cancelled" })).kind).toBe("not_needed");
  });
});

describe("inviteState", () => {
  const m = (over: Record<string, unknown> = {}, att: Record<string, unknown> = {}) => ({
    status: "confirmed",
    attendee: { email: "ann@example.com", email_confirmed: true, response: null as string | null, ...att },
    external: { provider: "google_calendar" as string | null, sync_state: "synced" },
    ...over,
  });
  it("shows the four answers", () => {
    expect(inviteState(m({}, { response: "accepted" }))).toMatchObject({ kind: "accepted", label: "Accepted", tone: "green" });
    expect(inviteState(m({}, { response: "declined" }))).toMatchObject({ kind: "declined", label: "Declined", tone: "red" });
    expect(inviteState(m({}, { response: "tentative" }))).toMatchObject({ kind: "maybe", label: "Maybe" });
    expect(inviteState(m({}, { response: "needs_action" }))).toMatchObject({ kind: "waiting", label: "No reply yet" });
  });
  it("says no reply yet for a synced event whose answer is not stored", () => {
    expect(inviteState(m())).toMatchObject({ kind: "waiting" });
  });
  it("says no invite was sent without an email, an unconfirmed email or a Google Calendar event", () => {
    expect(inviteState(m({}, { email: null }))?.kind).toBe("no_invite");
    expect(inviteState(m({}, { email_confirmed: false }))?.kind).toBe("no_invite");
    expect(inviteState(m({ external: { provider: null, sync_state: "none" } }))?.kind).toBe("no_invite");
  });
  it("is silent while the event is still being created and for cancelled meetings", () => {
    expect(inviteState(m({ external: { provider: "google_calendar", sync_state: "pending_create" } }))).toBeNull();
    expect(inviteState(m({ status: "cancelled" }, { response: "accepted" }))).toBeNull();
  });
  it("a stored answer wins over the other rules", () => {
    expect(inviteState(m({ external: { provider: null, sync_state: "none" } }, { response: "accepted" }))?.kind).toBe("accepted");
  });
});

describe("reasonText", () => {
  it("has plain words for the codes the Google sync writes", () => {
    for (const code of ["external_attendee_declined", "external_moved_conflict", "external_moved_notify_attendee", "external_event_changed", "cancelled_in_google"]) {
      expect(reasonText(code)).toMatch(/\.$/);
      expect(reasonText(code)).not.toContain("_");
    }
  });
});
