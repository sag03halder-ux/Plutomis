/**
 * View logic of the calendar page: which window a view shows, how bookings are filtered, placed on a day and laid out
 * side by side, and the plain-words meaning of every booking status. Pure functions (tested in __tests__/calendar-view.test.ts).
 */
import { safeExternalUrl } from "@/lib/safe-link";
import { addDays, addMonths, dayBounds, dateString, localDateOf, monthGrid, parseDate, partsInZone, wallMinuteOn, wallToUtc, weekDates } from "./calendar-time";

export type CalendarViewKind = "month" | "week" | "day";
export const VIEW_KINDS: CalendarViewKind[] = ["month", "week", "day"];

export const BOOKING_STATUSES = ["pending", "confirmed", "rescheduled", "cancelled", "completed", "no_show", "needs_attention"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** The fields of a booking this module reads (the API type has more). */
export interface BookingLike {
  id: string;
  host_user_id: string;
  meeting_type_id: string;
  lead_id: string | null;
  person_id: string | null;
  attendee: { name: string; email: string | null };
  starts_at: string;
  ends_at: string;
  status: string;
  outcome: { value: string };
}

export interface BusyBlock {
  id: string;
  starts_at: string;
  ends_at: string;
  title?: string | null;
}

export interface CalendarFilters {
  host: string; // user id or "all"
  meetingType: string; // meeting type id or "all"
  /** "active" hides cancelled meetings; "all" shows everything; otherwise one status */
  status: "active" | "all" | BookingStatus;
  /** "any", "linked" (has a lead or person), "unlinked" */
  lead: "any" | "linked" | "unlinked";
  /** matches the attendee name or email, case insensitive */
  search: string;
}

export const DEFAULT_FILTERS: CalendarFilters = { host: "all", meetingType: "all", status: "active", lead: "any", search: "" };

export function filtersActive(f: CalendarFilters): boolean {
  return f.host !== "all" || f.meetingType !== "all" || f.status !== "active" || f.lead !== "any" || f.search.trim() !== "";
}

export function filterBookings<T extends BookingLike>(list: T[], f: CalendarFilters): T[] {
  const q = f.search.trim().toLowerCase();
  return list.filter((b) => {
    if (f.host !== "all" && b.host_user_id !== f.host) return false;
    if (f.meetingType !== "all" && b.meeting_type_id !== f.meetingType) return false;
    if (f.status === "active" && b.status === "cancelled") return false;
    if (f.status !== "active" && f.status !== "all" && b.status !== f.status) return false;
    const linked = !!(b.lead_id || b.person_id);
    if (f.lead === "linked" && !linked) return false;
    if (f.lead === "unlinked" && linked) return false;
    if (q && !`${b.attendee.name} ${b.attendee.email ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

// -- windows -------------------------------------------------------------------------------------------------------------

export interface ViewWindow {
  /** the local dates the view shows, in order */
  dates: string[];
  /** the instants to ask the API for: from the first local midnight to the last local midnight */
  from: string;
  to: string;
}

export function viewWindow(view: CalendarViewKind, anchor: string, tz: string, weekStart: 1 | 7 = 1): ViewWindow {
  const dates = view === "day" ? [anchor] : view === "week" ? weekDates(anchor, weekStart) : monthGrid(anchor, weekStart);
  const from = dayBounds(dates[0], tz).start;
  const to = dayBounds(dates[dates.length - 1], tz).end;
  return { dates, from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

export function shiftAnchor(view: CalendarViewKind, anchor: string, dir: -1 | 1): string {
  if (view === "day") return addDays(anchor, dir);
  if (view === "week") return addDays(anchor, 7 * dir);
  // a month moves to the same day number when it exists there, else to its last day
  const { d } = parseDate(anchor);
  const first = addMonths(anchor, dir);
  const { y: ny, m: nm } = parseDate(first);
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return dateString(ny, nm, Math.min(d, last));
}

export function viewTitle(view: CalendarViewKind, anchor: string, weekStart: 1 | 7 = 1): { kind: CalendarViewKind; anchor: string; first: string; last: string } {
  if (view === "week") {
    const w = weekDates(anchor, weekStart);
    return { kind: view, anchor, first: w[0], last: w[6] };
  }
  return { kind: view, anchor, first: anchor, last: anchor };
}

// -- placing bookings on a day ---------------------------------------------------------------------------------------------

export interface Segment<T = BookingLike> {
  item: T;
  /** wall minutes within the date, 0..1440 */
  startMin: number;
  endMin: number;
}

export interface LaidOut<T = BookingLike> extends Segment<T> {
  lane: number;
  lanes: number;
}

const startMs = (b: { starts_at: string }) => Date.parse(b.starts_at);
const endMs = (b: { ends_at: string }) => Date.parse(b.ends_at);

/** Does the booking overlap this local day? */
export function overlapsDate(b: { starts_at: string; ends_at: string }, date: string, tz: string): boolean {
  const { start, end } = dayBounds(date, tz);
  return startMs(b) < end && endMs(b) > start;
}

/** The part of each booking that falls on a local date, in wall minutes. Very short meetings keep a minimum height of 20 minutes. */
export function segmentsForDate<T extends { starts_at: string; ends_at: string }>(list: T[], date: string, tz: string): Segment<T>[] {
  const out: Segment<T>[] = [];
  for (const item of list) {
    if (!overlapsDate(item, date, tz)) continue;
    const s = wallMinuteOn(startMs(item), date, tz);
    let e = wallMinuteOn(endMs(item), date, tz);
    if (e <= s) e = Math.min(s + 20, 1440);
    out.push({ item, startMin: s, endMin: Math.max(e, Math.min(s + 20, 1440)) });
  }
  return out.sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
}

/** Side by side lanes for overlapping segments: each cluster of overlapping meetings shares its own lane count. */
export function layoutLanes<T>(segments: Segment<T>[]): LaidOut<T>[] {
  const sorted = [...segments].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const out: LaidOut<T>[] = [];
  let cluster: LaidOut<T>[] = [];
  let clusterEnd = -1;
  let laneEnds: number[] = [];
  const flush = () => {
    for (const s of cluster) s.lanes = laneEnds.length;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
    clusterEnd = -1;
  };
  for (const seg of sorted) {
    if (cluster.length > 0 && seg.startMin >= clusterEnd) flush();
    let lane = laneEnds.findIndex((end) => end <= seg.startMin);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(seg.endMin);
    } else laneEnds[lane] = seg.endMin;
    cluster.push({ ...seg, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, seg.endMin);
  }
  flush();
  return out;
}

/** Bookings per local date for a list of dates (month cells, week columns). Each list is sorted by start. */
export function bucketByDate<T extends { starts_at: string; ends_at: string }>(list: T[], dates: string[], tz: string): Map<string, T[]> {
  const map = new Map<string, T[]>(dates.map((d) => [d, []]));
  for (const item of [...list].sort((a, b) => startMs(a) - startMs(b))) {
    const first = localDateOf(startMs(item), tz);
    // the last instant of a meeting that ends exactly at midnight belongs to the day before
    const last = localDateOf(Math.max(endMs(item) - 1, startMs(item)), tz);
    for (let d = first; d <= last; d = addDays(d, 1)) map.get(d)?.push(item);
  }
  return map;
}

/** Day columns and the position of "now" in them. */
export function nowPosition(nowMs: number, date: string, tz: string): number | null {
  const { start, end } = dayBounds(date, tz);
  if (nowMs < start || nowMs >= end) return null;
  return wallMinuteOn(nowMs, date, tz);
}

// -- status ----------------------------------------------------------------------------------------------------------------

export type StatusTone = "green" | "amber" | "red" | "blue" | "slate";

export interface StatusMeta {
  label: string;
  tone: StatusTone;
  /** one sentence in plain words */
  hint: string;
}

const STATUS: Record<BookingStatus, StatusMeta> = {
  pending: { label: "Confirming", tone: "blue", hint: "The time is held. The meeting is being added to Google Calendar and its link is being made." },
  confirmed: { label: "Confirmed", tone: "green", hint: "Booked. The time is held for the attendee and nobody else can take it." },
  rescheduled: { label: "Rescheduled", tone: "blue", hint: "The meeting was moved to a new time." },
  cancelled: { label: "Cancelled", tone: "slate", hint: "The meeting was cancelled." },
  completed: { label: "Held", tone: "green", hint: "The meeting took place." },
  no_show: { label: "No show", tone: "red", hint: "The attendee did not come." },
  needs_attention: { label: "Needs attention", tone: "amber", hint: "Something stopped the booking from finishing. Open it to see why." },
};

/** The fields `meetingLink` reads. */
export interface MeetingLinkFields {
  status: string;
  location: { kind: string; value: string | null };
  meet_url: string | null;
  external: { provider: string | null; sync_state: string };
}

export type MeetingLinkState =
  | { kind: "link"; url: string }
  | { kind: "not_needed" }
  /** the event is still being created in Google Calendar */
  | { kind: "creating" }
  /** a video meeting with no link, and no Google Calendar event that could have made one */
  | { kind: "missing_no_calendar"; text: string }
  /** a video meeting with no link although a Google Calendar event exists or was tried */
  | { kind: "missing"; text: string };

/** Does this meeting have a link people can join, and if not, why not (in words a person can act on). */
export function meetingLink(b: MeetingLinkFields): MeetingLinkState {
  // only http(s) links become a Join button: a stored javascript: value must never be an href
  const url = safeExternalUrl(b.meet_url) ?? safeExternalUrl(b.location.value);
  if (url) return { kind: "link", url };
  if (b.location.kind !== "meet") return { kind: "not_needed" };
  if (b.status === "cancelled" || b.status === "completed" || b.status === "no_show") return { kind: "not_needed" };
  if (b.status === "pending") return { kind: "creating" };
  if (!b.external.provider || b.external.sync_state === "none") {
    return { kind: "missing_no_calendar", text: "This booking was saved without a Google Calendar event, so no Google Meet link was made. The attendee was not sent one either." };
  }
  return { kind: "missing", text: "The Google Calendar event has no Meet link. Reconnect Google Calendar, then reschedule to the same time to get one." };
}

export type InviteKind = "accepted" | "declined" | "maybe" | "waiting" | "no_invite";
export interface InviteState {
  kind: InviteKind;
  label: string;
  tone: StatusTone;
  /** one sentence in plain words */
  hint: string;
}

export interface InviteFields {
  status: string;
  attendee: { email: string | null; email_confirmed: boolean; response?: string | null };
  external: { provider: string | null; sync_state: string };
}

/**
 * Did the attendee answer the Google Calendar invitation? Null when the question does not apply (a cancelled meeting, or the
 * invitation is still being sent).
 */
export function inviteState(b: InviteFields): InviteState | null {
  if (b.status === "cancelled") return null;
  switch (b.attendee.response) {
    case "accepted": return { kind: "accepted", label: "Accepted", tone: "green", hint: "The attendee accepted the invitation." };
    case "declined": return { kind: "declined", label: "Declined", tone: "red", hint: "The attendee declined the invitation." };
    case "tentative": return { kind: "maybe", label: "Maybe", tone: "amber", hint: "The attendee answered maybe." };
    case "needs_action": return { kind: "waiting", label: "No reply yet", tone: "slate", hint: "The invitation was sent. The attendee has not answered it." };
    default: break;
  }
  if (!b.attendee.email) return { kind: "no_invite", label: "No invite sent", tone: "slate", hint: "There is no email address, so no invitation was sent." };
  if (!b.attendee.email_confirmed) return { kind: "no_invite", label: "No invite sent", tone: "slate", hint: "The email address is not confirmed, so no invitation was sent." };
  if (!b.external.provider || b.external.sync_state === "none") return { kind: "no_invite", label: "No invite sent", tone: "slate", hint: "No Google Calendar event was created, so no invitation was sent." };
  if (b.external.sync_state === "synced") return { kind: "waiting", label: "No reply yet", tone: "slate", hint: "The invitation was sent. The attendee has not answered it." };
  return null;
}

export function statusMeta(status: string): StatusMeta {
  return STATUS[status as BookingStatus] ?? { label: status, tone: "slate", hint: "" };
}

/** Plain words for `status_reason` codes the booking core writes. */
const REASONS: Record<string, string> = {
  external_attendee_declined: "The attendee declined the invitation in Google Calendar.",
  external_moved_conflict: "The event was moved in Google Calendar onto another meeting.",
  external_moved_notify_attendee: "The event was moved in Google Calendar. Tell the attendee, because Google could not.",
  external_event_changed: "The event was changed in Google Calendar and no longer has a start and end time.",
  cancelled_in_google: "The event was cancelled in Google Calendar.",
  calendar_reauth_required: "The Google Calendar connection needs to be reconnected.",
  calendar_auth_revoked: "Google Calendar access was removed, so the event could not be written.",
  calendar_not_connected: "No calendar is connected for this host any more.",
  provider_not_available: "Google Calendar could not be reached.",
  provider_unverified: "We could not check Google Calendar for conflicts, so the meeting needs a look.",
  external_conflict: "The time is busy in Google Calendar.",
  external_deleted: "The event was deleted in Google Calendar.",
  external_changed: "The event was moved in Google Calendar.",
  declined: "The attendee declined the invite.",
};

export function reasonText(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return REASONS[reason] ?? reason.replace(/_/g, " ");
}

/** A confirmed meeting that is over and has no outcome yet. */
export function needsOutcome(b: { status: string; ends_at: string; outcome: { value: string } }, nowMs: number): boolean {
  return b.status === "confirmed" && b.outcome.value === "none" && endMs(b) <= nowMs;
}

export function isActive(status: string): boolean {
  return status === "pending" || status === "confirmed" || status === "needs_attention" || status === "rescheduled";
}

export const SOURCE_LABELS: Record<string, string> = {
  manual: "Added by a team member",
  booking_page: "Booked on a booking page",
  bot: "Booked by the bot",
  link_only: "Recorded from an external page",
  meeting_notes: "Booked from meeting notes",
};

export const LOCATION_LABELS: Record<string, string> = {
  meet: "Google Meet",
  custom_link: "Video link",
  external_link: "External link",
  phone: "Phone call",
  in_person: "In person",
};


// ---- where the week and day views open (B3 polish) ------------------------------------------------------------------------------

/**
 * The first working minute of a host's schedule, as a wall clock minute in the zone the calendar shows (the schedule has its own zone, so the
 * same working hour reads differently for someone viewing in another zone). `date` is any date of the view, so daylight saving is applied
 * for the days on screen. Null when the schedule has no weekly hours.
 */
export function firstWorkingMinute(schedule: { timezone: string; weekly: { weekday: number; start_minute: number; end_minute: number }[] } | null | undefined, date: string, viewerTz: string): number | null {
  if (!schedule || schedule.weekly.length === 0) return null;
  const start = Math.min(...schedule.weekly.filter((w) => w.end_minute > w.start_minute).map((w) => w.start_minute));
  if (!Number.isFinite(start)) return null;
  const at = wallToUtc(date, start, schedule.timezone);
  const p = partsInZone(at, viewerTz);
  return p.hour * 60 + p.minute;
}

/** The schedule whose hours the view follows: the filtered host's, else the signed in user's, else the earliest-starting one. */
export function pickViewSchedule<T extends { user_id: string; is_default: boolean; timezone: string; weekly: { start_minute: number }[] }>(schedules: T[], hostFilter: string, userId: string | null | undefined): T | null {
  if (schedules.length === 0) return null;
  const forHost = (id: string) => schedules.filter((s) => s.user_id === id).sort((a, b) => Number(b.is_default) - Number(a.is_default))[0] ?? null;
  if (hostFilter !== "all") return forHost(hostFilter);
  if (userId) {
    const own = forHost(userId);
    if (own) return own;
  }
  return [...schedules].sort((a, b) => Math.min(...a.weekly.map((w) => w.start_minute), 1440) - Math.min(...b.weekly.map((w) => w.start_minute), 1440))[0] ?? null;
}

/** Minutes after midnight the day and week views scroll to when they open: one hour before the first working hour (08:00 when no schedule is known). */
export function gridScrollTarget(workStartMin: number | null): number {
  const start = workStartMin ?? 9 * 60;
  return Math.max(0, start - 60);
}
