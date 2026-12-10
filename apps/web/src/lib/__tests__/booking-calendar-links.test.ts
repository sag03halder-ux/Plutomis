import { describe, expect, it } from "vitest";
import { compactUtc, eventOf, googleCalendarUrl, outlookCalendarUrl } from "../booking-calendar-links";
import { publicUrl, type PublicBooking } from "../api/booking-public-api";

const booking = (over: Partial<PublicBooking> = {}): PublicBooking => ({
  status: "confirmed",
  starts_at: "2026-11-05T14:00:00.000Z",
  ends_at: "2026-11-05T14:30:00.000Z",
  meeting_type: "Intro call",
  host: "Ana Silva",
  location: { kind: "meet", value: null },
  meet_url: "https://meet.google.com/abc-defg-hij",
  attendee_timezone: "Asia/Kolkata",
  ics_path: "/api/v1/booking/public/ics/tok_123",
  manage_token: "SECRET-MANAGE-TOKEN",
  ...over,
});

describe("calendar links", () => {
  it("writes the instant in UTC so the time is right in any calendar zone", () => {
    expect(compactUtc(Date.parse("2026-11-05T14:00:00Z"))).toBe("20261105T140000Z");
    // 19:30 in Kolkata is 14:00 UTC; the link carries UTC, not the visitor's wall clock
    const url = new URL(googleCalendarUrl(eventOf(booking())));
    expect(url.searchParams.get("dates")).toBe("20261105T140000Z/20261105T143000Z");
  });

  it("builds a Google template link", () => {
    const url = new URL(googleCalendarUrl(eventOf(booking())));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.searchParams.get("text")).toBe("Intro call with Ana Silva");
    expect(url.searchParams.get("location")).toBe("https://meet.google.com/abc-defg-hij");
    expect(url.searchParams.get("details")).toContain("Join: https://meet.google.com/abc-defg-hij");
  });

  it("builds an Outlook web deep link with ISO UTC times", () => {
    const url = new URL(outlookCalendarUrl(eventOf(booking())));
    expect(url.origin + url.pathname).toBe("https://outlook.live.com/calendar/0/deeplink/compose");
    expect(url.searchParams.get("path")).toBe("/calendar/action/compose");
    expect(url.searchParams.get("rru")).toBe("addevent");
    expect(url.searchParams.get("subject")).toBe("Intro call with Ana Silva");
    expect(url.searchParams.get("startdt")).toBe("2026-11-05T14:00:00Z");
    expect(url.searchParams.get("enddt")).toBe("2026-11-05T14:30:00Z");
  });

  it("encodes spaces as %20 and keeps awkward characters inert", () => {
    const raw = googleCalendarUrl(eventOf(booking({ meeting_type: 'Q&A <b>"hi"</b> #1', host: "A&B" })));
    expect(raw).not.toContain("+");
    expect(raw).not.toContain("<");
    expect(new URL(raw).searchParams.get("text")).toBe('Q&A <b>"hi"</b> #1 with A&B');
  });

  it("uses the typed-in place for a phone or in-person meeting and leaves it out when there is none", () => {
    const phone = eventOf(booking({ meet_url: null, location: { kind: "phone", value: "+49 30 123456" } }));
    expect(phone.location).toBe("+49 30 123456");
    expect(new URL(googleCalendarUrl(phone)).searchParams.get("location")).toBe("+49 30 123456");
    const none = eventOf(booking({ meet_url: null, location: { kind: "meet", value: null } }));
    expect(new URL(googleCalendarUrl(none)).searchParams.has("location")).toBe(false);
  });

  it("never puts the visitor's manage token into a calendar entry", () => {
    const all = [googleCalendarUrl(eventOf(booking())), outlookCalendarUrl(eventOf(booking()))].join(" ");
    expect(all).not.toContain("SECRET-MANAGE-TOKEN");
    expect(all).not.toContain("/m/");
  });

  it("the Apple and other link is the existing signed ics path on the API", () => {
    expect(publicUrl(booking().ics_path)).toMatch(/\/api\/v1\/booking\/public\/ics\/tok_123$/);
  });
});
