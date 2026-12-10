/**
 * "Add to calendar" addresses for a confirmed booking. Google and Outlook get a pre-filled new-event page in UTC (so the time is
 * right in whatever zone the visitor's calendar is set to); Apple and everything else use the signed .ics download that the API
 * already offers. The manage link is never put into a calendar entry: it is the visitor's own key.
 * Tested in __tests__/booking-calendar-links.test.ts.
 */
import type { PublicBooking } from "@/lib/api/booking-public-api";

export interface CalendarEvent {
  title: string;
  startMs: number;
  endMs: number;
  details: string;
  location: string;
}

/** 2026-11-05T10:00:00Z written as 20261105T100000Z, the form Google expects. */
export function compactUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

const isoSeconds = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The calendar entry of a booking, from what the visitor already sees on the confirmed screen. */
export function eventOf(b: Pick<PublicBooking, "starts_at" | "ends_at" | "meeting_type" | "host" | "meet_url" | "location">): CalendarEvent {
  const host = b.host ?? "the host";
  const location = b.meet_url ?? (b.location.value && b.location.kind !== "meet" ? b.location.value : "");
  const lines = [b.meeting_type ? `${b.meeting_type} with ${host}` : `Meeting with ${host}`];
  if (b.meet_url) lines.push(`Join: ${b.meet_url}`);
  return {
    title: b.meeting_type ? `${b.meeting_type} with ${host}` : `Meeting with ${host}`,
    startMs: Date.parse(b.starts_at),
    endMs: Date.parse(b.ends_at),
    details: lines.join("\n"),
    location,
  };
}

/** key=value pairs with %20 for spaces (some calendars show a "+" literally). The slash of Google's dates and Outlook's path stay readable. */
function query(pairs: [string, string][]): string {
  return pairs.map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%2F/g, "/")}`).join("&");
}

export function googleCalendarUrl(e: CalendarEvent): string {
  const pairs: [string, string][] = [["action", "TEMPLATE"], ["text", e.title], ["dates", `${compactUtc(e.startMs)}/${compactUtc(e.endMs)}`], ["details", e.details]];
  if (e.location) pairs.push(["location", e.location]);
  return `https://calendar.google.com/calendar/render?${query(pairs)}`;
}

export function outlookCalendarUrl(e: CalendarEvent): string {
  const pairs: [string, string][] = [["path", "/calendar/action/compose"], ["rru", "addevent"], ["subject", e.title], ["startdt", isoSeconds(e.startMs)], ["enddt", isoSeconds(e.endMs)], ["body", e.details]];
  if (e.location) pairs.push(["location", e.location]);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${query(pairs)}`;
}
