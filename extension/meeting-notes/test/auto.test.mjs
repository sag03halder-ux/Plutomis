import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTO_AFTER_MS, AUTO_BEFORE_MS, LEAVE_GRACE_MS, MAX_AUTO_MS, autoWindow, decideAutoStart, decideAutoStop, describeCalendarStatus, meetKeyOfUrl, pickMeeting, pruneSkipped } from "../src/core/auto.js";
import { meetingKey } from "../src/core/format.js";

const NOW = Date.parse("2026-11-04T10:00:00Z");
const iso = (min) => new Date(NOW + min * 60_000).toISOString();
const cal = (over = {}) => ({ kind: "calendar", event_ref: "evt1", title: "Pricing call", starts_at: iso(-5), ends_at: iso(25), meeting_key: "meet:abc-defg-hij", can_record_now: true, opens_at: iso(-7), closes_at: iso(40), ...over });
const booking = (over = {}) => ({ kind: "booking", booking_id: "bk1", attendee_name: "Priya", starts_at: iso(-5), ends_at: iso(25), meeting_key: "meet:abc-defg-hij", can_record_now: true, opens_at: iso(-20), closes_at: iso(85), ...over });
const TAB = "https://meet.google.com/abc-defg-hij?authuser=0";
const base = (over = {}) => ({ autoEnabled: true, allowed: true, consentAccepted: true, paired: true, recordingActive: false, tabUrl: TAB, keyOf: meetingKey, meetings: [cal()], blocked: new Set(), page: { call_started: true, remote_live: 3 }, now: NOW, ...over });

describe("the recording window of a meeting", () => {
  it("is 2 minutes before the start to 15 minutes after the end, never wider than the server's", () => {
    const w = autoWindow(cal({ opens_at: iso(-100), closes_at: iso(500) }));
    assert.equal(w.opens, NOW - 5 * 60_000 - AUTO_BEFORE_MS);
    assert.equal(w.closes, NOW + 25 * 60_000 + AUTO_AFTER_MS);
    // a booking's server window is wider (15 before, 60 after): auto mode still uses the narrow one
    const b = autoWindow(booking());
    assert.equal(b.closes, NOW + 40 * 60_000);
    // and a narrower server window wins
    assert.equal(autoWindow(cal({ closes_at: iso(30) })).closes, NOW + 30 * 60_000);
  });
});

describe("auto-start decision table", () => {
  const cases = [
    ["everything holds: start with the calendar event", {}, "start"],
    ["auto mode is off in this browser", { autoEnabled: false }, "auto_off"],
    ["the workspace owner has not allowed it", { allowed: false }, "workspace_off"],
    ["the recording notice was not accepted", { consentAccepted: false }, "notice_not_accepted"],
    ["the browser is not paired", { paired: false }, "not_paired"],
    ["something is already recording", { recordingActive: true }, "already_recording"],
    ["the tab is not a call at all", { tabUrl: "https://example.com/abc-defg-hij" }, "not_a_meet_call"],
    ["the tab is the Meet landing page, not a call", { tabUrl: "https://meet.google.com/landing" }, "not_a_meet_call"],
    ["the tab is a Zoom call (auto mode is Meet only)", { tabUrl: "https://acme.zoom.us/j/123456789" }, "not_a_meet_call"],
    ["the person is still in the lobby (no remote audio yet)", { page: { call_started: false, remote_live: 0 } }, "call_not_started"],
    ["nothing is known about the page yet", { page: null }, "call_not_started"],
    ["the Meet code is not any listed meeting's", { tabUrl: "https://meet.google.com/zzz-zzzz-zzz" }, "no_matching_meeting"],
    ["no meetings were returned", { meetings: [] }, "no_matching_meeting"],
    ["the meeting has not opened yet (more than 2 minutes early)", { meetings: [cal({ starts_at: iso(10), ends_at: iso(40) })] }, "outside_window"],
    ["the meeting is over by more than 15 minutes", { meetings: [cal({ starts_at: iso(-60), ends_at: iso(-20) })] }, "outside_window"],
    ["the person skipped this meeting", { blocked: new Set(["evt1"]) }, "skipped"],
  ];
  for (const [name, over, expected] of cases) {
    it(name, () => {
      const d = decideAutoStart(base(over));
      if (expected === "start") {
        assert.equal(d.action, "start");
        assert.deepEqual(d.target, { calendarEventRef: "evt1" });
      } else assert.deepEqual([d.action, d.reason], ["wait", expected]);
    });
  }
  it("starts exactly at the edges of the window and not a second outside", () => {
    const m = cal({ starts_at: iso(2), ends_at: iso(32) });
    assert.equal(decideAutoStart(base({ meetings: [m] })).action, "start"); // 2 minutes before
    assert.equal(decideAutoStart(base({ meetings: [cal({ starts_at: iso(2) , ends_at: iso(32), opens_at: iso(-1) })], now: NOW - 1000 })).action, "wait");
    const ended = cal({ starts_at: iso(-45), ends_at: iso(-15), closes_at: iso(0) });
    assert.equal(decideAutoStart(base({ meetings: [ended] })).action, "start"); // exactly 15 minutes after the end
    assert.equal(decideAutoStart(base({ meetings: [ended], now: NOW + 1 })).action, "wait");
  });
  it("a booking with the same call wins over the calendar event, and records against the booking", () => {
    const d = decideAutoStart(base({ meetings: [cal(), booking()] }));
    assert.deepEqual(d.target, { bookingId: "bk1" });
  });
  it("skipping the booking does not skip the calendar event of the same call, and the other way round", () => {
    assert.deepEqual(decideAutoStart(base({ meetings: [cal(), booking()], blocked: new Set(["bk1"]) })).target, { calendarEventRef: "evt1" });
    assert.equal(decideAutoStart(base({ meetings: [cal(), booking()], blocked: new Set(["bk1", "evt1"]) })).reason, "skipped");
  });
  it("accepts the blocked list as an array", () => {
    assert.equal(pickMeeting([cal()], "meet:abc-defg-hij", NOW, ["evt1"]).reason, "skipped");
  });
  it("only the Meet code decides: another account (authuser) or a trailing slash is still the same call", () => {
    assert.equal(decideAutoStart(base({ tabUrl: "https://meet.google.com/abc-defg-hij/?authuser=2&pli=1" })).action, "start");
    assert.equal(meetKeyOfUrl("https://meet.google.com/abc-defg-hij", meetingKey), "meet:abc-defg-hij");
    assert.equal(meetKeyOfUrl("https://meet.google.com/lookup/abc", meetingKey), null);
  });
  it("decides the same way whether the call started with one remote track or three", () => {
    assert.equal(decideAutoStart(base({ page: { call_started: false, remote_live: 1 } })).action, "start");
  });
});

describe("auto-stop decision", () => {
  const run = (over = {}) => ({ now: NOW, startedAt: NOW - 10 * 60_000, closesAt: NOW + 20 * 60_000, meetingKey: "meet:abc-defg-hij", tabUrl: TAB, keyOf: meetingKey, page: { remote_live: 2, ended_since: null }, ...over });
  it("keeps going while the call, the tab and the window are all fine", () => assert.equal(decideAutoStop(run()), null));
  it("stops when the event window closes (15 minutes after the end)", () => {
    assert.equal(decideAutoStop(run({ now: NOW + 20 * 60_000 })), null);
    assert.equal(decideAutoStop(run({ now: NOW + 20 * 60_000 + 1 })), "event_window_closed");
  });
  it("stops after 4 hours", () => assert.equal(decideAutoStop(run({ startedAt: NOW - MAX_AUTO_MS, closesAt: NOW + 9e9 })), "max_length"));
  it("stops when the tab goes to another call or leaves the call page", () => {
    assert.equal(decideAutoStop(run({ tabUrl: "https://meet.google.com/zzz-zzzz-zzz" })), "left_call");
    assert.equal(decideAutoStop(run({ tabUrl: "https://meet.google.com/landing" })), "left_call");
    assert.equal(decideAutoStop(run({ tabUrl: "https://example.com/" })), "left_call");
  });
  it("stops when all remote audio has been gone for 60 seconds, not before", () => {
    assert.equal(decideAutoStop(run({ page: { remote_live: 0, ended_since: NOW - LEAVE_GRACE_MS + 1 } })), null);
    assert.equal(decideAutoStop(run({ page: { remote_live: 0, ended_since: NOW - LEAVE_GRACE_MS } })), "call_ended");
  });
  it("a remote track coming back inside the grace period keeps the recording", () => {
    assert.equal(decideAutoStop(run({ page: { remote_live: 1, ended_since: null } })), null);
  });
  it("a missing report from the page is not a reason to stop", () => assert.equal(decideAutoStop(run({ page: null })), null));
});

describe("skipped meetings and wording", () => {
  it("drops skip entries of meetings that are over", () => {
    assert.deepEqual(pruneSkipped({ a: NOW + 1, b: NOW - 1, c: NOW }, NOW), { a: NOW + 1 });
    assert.deepEqual(pruneSkipped(undefined, NOW), {});
  });
  it("says what to do for each calendar status, with no em dash", () => {
    for (const s of ["ok", "not_connected", "needs_reconnect", "no_event_access", "unavailable", "off"]) {
      const d = describeCalendarStatus(s);
      assert.ok(d.text.length > 5);
      assert.ok(!d.text.includes("—"), s);
    }
    assert.match(describeCalendarStatus("no_event_access").text, /^Reconnect Google Calendar to let Plutomis see your meetings/);
    assert.match(describeCalendarStatus("needs_reconnect").text, /^Reconnect Google Calendar to let Plutomis see your meetings/);
  });
});
