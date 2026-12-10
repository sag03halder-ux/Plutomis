import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { describeError, formatBytes, formatElapsed, isMeetingTabUrl, meetingKey, platformLabel, recordability } from "../src/core/format.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/meeting-keys.json", import.meta.url), "utf8"));

describe("meeting identity (same fixtures as the server test)", () => {
  for (const f of fixtures) it(`${JSON.stringify(f.in)} -> ${f.key}`, () => assert.equal(meetingKey(f.in), f.key));
  it("never keeps a query string", () => assert.ok(!String(meetingKey("https://us02web.zoom.us/j/123456789?pwd=SECRET")).includes("SECRET")));
});

describe("which tabs can be recorded", () => {
  it("only Google Meet and Zoom calls", () => {
    assert.equal(isMeetingTabUrl("https://meet.google.com/abc-defg-hij"), true);
    assert.equal(isMeetingTabUrl("https://us02web.zoom.us/j/123456789"), true);
    assert.equal(isMeetingTabUrl("https://app.zoom.us/wc/123456789/join"), true);
    for (const u of ["https://www.youtube.com/watch?v=x", "https://meet.google.com/landing", "https://example.com/", "chrome://newtab", "", undefined]) assert.equal(isMeetingTabUrl(u), false, String(u));
    assert.equal(platformLabel("https://meet.google.com/abc-defg-hij"), "Meet");
    assert.equal(platformLabel("https://us02web.zoom.us/j/123456789"), "Zoom");
    assert.equal(platformLabel("https://example.com"), null);
  });
});

describe("Record button rules (the server decides again)", () => {
  const now = Date.parse("2026-11-01T10:00:00Z");
  const m = (over = {}) => ({ booking_id: "b", can_record_now: true, opens_at: "2026-11-01T09:45:00Z", closes_at: "2026-11-01T11:30:00Z", meeting_key: "meet:abc-defg-hij", ...over });
  const tab = "https://meet.google.com/abc-defg-hij?authuser=1";
  it("is enabled for the chosen booking on its own call tab inside the window", () => assert.equal(recordability(m(), tab, now).ok, true));
  it("a call that is not booked (allowed by the workspace) needs only a Meet or Zoom tab, no window", () => {
    assert.equal(recordability({ other: true }, tab, now).ok, true);
    assert.equal(recordability({ other: true }, "https://example.com/", now).code, "not_a_call_tab");
  });
  it("is disabled without a booking", () => assert.deepEqual([recordability(null, tab, now).ok, recordability(null, tab, now).code], [false, "no_booking"]));
  it("is disabled on a tab that is not a call", () => assert.equal(recordability(m(), "https://example.com", now).code, "not_a_call_tab"));
  it("is disabled before the window opens and after it closes", () => {
    assert.equal(recordability(m({ opens_at: "2026-11-01T10:30:00Z" }), tab, now).code, "too_early");
    assert.equal(recordability(m({ closes_at: "2026-11-01T09:00:00Z" }), tab, now).code, "too_late");
  });
  it("is disabled when the tab is another call than the booked one; fine when the booking has no known call", () => {
    assert.equal(recordability(m(), "https://meet.google.com/zzz-zzzz-zzz", now).code, "meeting_mismatch");
    assert.equal(recordability(m({ meeting_key: null }), "https://meet.google.com/zzz-zzzz-zzz", now).ok, true);
  });
});

describe("words", () => {
  it("formats time and size", () => {
    assert.equal(formatElapsed(65_000), "01:05");
    assert.equal(formatElapsed(3_725_000), "1:02:05");
    assert.equal(formatBytes(2048), "2 KB");
    assert.equal(formatBytes(5.5 * 1024 * 1024), "5.5 MB");
  });
  it("explains server codes in plain language", () => {
    assert.match(describeError({ code: "unauthorized" }), /Pair it again/);
    assert.match(describeError({ code: "consent_required" }), /accept the recording notice/);
    assert.match(describeError({ code: "network" }), /Cannot reach Plutomis/);
    assert.equal(describeError({ code: "minutes_cap_reached", message: "Your workspace has used its 600 meeting note minutes" }), "Your workspace has used its 600 meeting note minutes");
  });
});
