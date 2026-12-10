import { describe, expect, it } from "vitest";
import { deriveProblems, emailStatusInfo, formatRelative, linkedInStatusInfo, mapEmailAccount, mapLinkedInAccount, problemCount, startingWeeklyLimits, summaryLine } from "../accounts-model";
import { buildMeter, emailMeters, linkedInLimitFacts, seatState } from "../usage-model";
import { emailView, linkedInView } from "../account-view";
import { emailRow, linkedInRow } from "../__fixtures__/accounts";

const li = (o = {}) => mapLinkedInAccount(linkedInRow(o));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const em = (o: any = {}) => mapEmailAccount(emailRow(o) as any)!;

describe("mapping API rows", () => {
  it("reads the LinkedIn row, keeps the stored delays, and treats unknown status as inactive", () => {
    const a = li({ status: "disconnected" });
    expect(a.status).toBe("inactive");
    expect(a.account_id).toBe("unipile-li-1");
    expect(a.delays.connection_max_delay).toBe(200);
    expect(li({ connection_min_delay: undefined }).delays.connection_min_delay).toBeUndefined();
  });
  it("clamps stored weekly limits into the range when the modal starts", () => {
    expect(startingWeeklyLimits(li({ weekly_connection_limit: 5000, weekly_message_limit: 0, weekly_inmail_limit: null }))).toEqual({ connection: 200, message: 10, inmail: 100 });
  });
  it("names an email account from its name, then from address, then mailbox; never a placeholder", () => {
    expect(em({ name: null, from_email: "x@y.example" }).name).toBe("x@y.example");
    expect(em({ name: null, from_email: null }).name).toBe("priya@northwind.example");
    expect(em({ status: "paused" }).status).toBe("paused");
    expect(em({ status: "weird" }).status).toBe("inactive");
    expect(em({ imap_host: null }).imap_configured).toBe(false);
  });
});

describe("status words", () => {
  it("uses plain pills and a reason for each", () => {
    expect(linkedInStatusInfo("active")).toMatchObject({ label: "Connected", tone: "success" });
    expect(linkedInStatusInfo("reauth_required")).toMatchObject({ label: "Needs sign in", tone: "warning" });
    expect(emailStatusInfo("paused")).toMatchObject({ label: "Paused", tone: "neutral" });
    expect(emailStatusInfo("error")).toMatchObject({ label: "Error", tone: "danger" });
    for (const i of [linkedInStatusInfo("pending"), emailStatusInfo("active")]) expect(i.hint.length).toBeGreaterThan(10);
  });
});

describe("what needs a person", () => {
  it("derives problems only from statuses the API returned, one fix each", () => {
    const problems = deriveProblems(
      [li(), li({ id: "b", status: "reauth_required", account_name: "Amara" }), li({ id: "c", status: "disconnected", account_name: "Jonas" })],
      [em(), em({ id: "e2", status: "error", error_message: "bad password" }), em({ id: "e3", status: "paused" })],
    );
    expect(problems.map((p) => [p.provider, p.accountId, p.action])).toEqual([
      ["linkedin", "b", "reconnect"],
      ["linkedin", "c", "reconnect"],
      ["email", "e2", "check"],
    ]);
    expect(problems[0]!.title).toBe("LinkedIn asked you to sign in again");
    expect(problems[2]!.detail).toContain("bad password");
    expect(problemCount(problems, "linkedin")).toBe(2);
  });
  it("does not call a paused mailbox or a connecting account a problem", () => {
    expect(deriveProblems([li({ status: "pending" })], [em({ status: "paused" })])).toEqual([]);
  });
});

describe("the header sentence", () => {
  it("counts both kinds and says what needs the person", () => {
    expect(summaryLine([li(), li({ id: "2" })], [em()])).toBe("You have 2 LinkedIn accounts and 1 email account. Everything is working.");
    expect(summaryLine([li(), li({ id: "2", status: "reauth_required" })], [em()])).toBe("You have 2 LinkedIn accounts and 1 email account. 1 needs you.");
    expect(summaryLine([li({ status: "reauth_required" }), li({ id: "2", status: "disconnected" })], [])).toBe("You have 2 LinkedIn accounts. 2 need you.");
  });
  it("handles nothing connected, paused and connecting", () => {
    expect(summaryLine([], [])).toMatch(/^Nothing is connected yet/);
    expect(summaryLine([], [em({ status: "paused" })])).toBe("You have 1 email account. It is paused.");
    expect(summaryLine([li()], [em({ status: "paused" })])).toBe("You have 1 LinkedIn account and 1 email account. 1 is paused, the rest are working.");
    expect(summaryLine([li({ status: "pending" })], [])).toBe("You have 1 LinkedIn account. 1 is still connecting.");
  });
  it("has no em dash", () => {
    expect(summaryLine([], [])).not.toMatch(/—/);
  });
});

describe("meters: only from numbers the API returns", () => {
  it("draws no LinkedIn usage meters, because the list does not return usage", () => {
    expect(linkedInView(li()).meters).toEqual([]);
  });
  it("shows the weekly limits as plain numbers", () => {
    expect(linkedInLimitFacts(li({ weekly_message_limit: 150 })).map((f) => [f.label, f.value])).toEqual([["Connection requests", 100], ["Messages", 150], ["InMails", 100]]);
    expect(linkedInLimitFacts(li({ weekly_inmail_limit: undefined }))).toHaveLength(2);
  });
  it("draws the email bar from sent_today and daily_limit", () => {
    const [m] = emailMeters(em({ sent_today: 12, daily_limit: 50 }));
    expect(m).toMatchObject({ used: 12, limit: 50, percent: 24, text: "12 of 50", tone: "success" });
    expect(emailMeters(em({ sent_today: 45, daily_limit: 50 }))[0]!.tone).toBe("warning");
    expect(emailMeters(em({ sent_today: 50, daily_limit: 50 }))[0]!.percent).toBe(100);
    expect(emailMeters(em({ sent_today: 80, daily_limit: 50 }))[0]!.percent).toBe(100);
  });
  it("returns nothing when a number is missing or the limit is zero", () => {
    expect(buildMeter({ key: "k", label: "L", used: undefined, limit: 50 })).toBeNull();
    expect(buildMeter({ key: "k", label: "L", used: 3, limit: 0 })).toBeNull();
    expect(buildMeter({ key: "k", label: "L", used: -1, limit: 10 })).toBeNull();
  });
  it("marks a mailbox at its limit and one without reply tracking", () => {
    const v = emailView(em({ sent_today: 50, daily_limit: 50, imap_host: null }));
    expect(v.chips.map((c) => c.label)).toEqual(expect.arrayContaining(["Daily limit reached", "Replies not tracked"]));
  });
});

describe("seats", () => {
  it("shows unknown as unknown and never as 0", () => {
    expect(seatState({ profileKnown: false, activeSeats: 0, connected: 2 })).toEqual({ kind: "unknown" });
  });
  it("computes use and over use", () => {
    expect(seatState({ profileKnown: true, activeSeats: 3, connected: 2 })).toMatchObject({ kind: "ok", percent: 67, over: 0 });
    expect(seatState({ profileKnown: true, activeSeats: 1, connected: 3 })).toMatchObject({ percent: 100, over: 2 });
    expect(seatState({ profileKnown: true, activeSeats: 0, connected: 1 })).toEqual({ kind: "none" });
  });
});

describe("time words", () => {
  const now = new Date("2026-11-03T12:00:00Z");
  it("says it plainly", () => {
    expect(formatRelative("2026-11-03T11:59:40Z", now)).toBe("Just now");
    expect(formatRelative("2026-11-03T11:48:00Z", now)).toBe("12 minutes ago");
    expect(formatRelative("2026-11-03T11:00:00Z", now)).toBe("1 hour ago");
    expect(formatRelative("2026-11-01T12:00:00Z", now)).toBe("2 days ago");
    expect(formatRelative(null, now)).toBe("Never");
    expect(formatRelative("garbage", now)).toBe("Never");
  });
});
