/**
 * Booking API client: /api/v1/booking/* (api-server routes/booking). Authenticated calls go through apiJson (cookies and the
 * x-workspace-id header). Responses are `{ success: true, ...fields }`; errors carry `error.code` (stale, slot_unavailable,
 * slot_not_offered, slot_held, day_full, invalid_state, too_early, link_only, ...) and validation errors add `violations[]`.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import { ApiError, apiJson } from "./http";
import { isCalendarConnectorKnownOff, rememberCalendarConnectorOff } from "./calendar-mode";
import { isCalendarUnavailable } from "./calendar-api";

const B = "/api/v1/booking";

export type LocationKind = "meet" | "custom_link" | "phone" | "in_person" | "external_link";

export interface BookingAttendee {
  name: string;
  email: string | null;
  email_confirmed: boolean;
  timezone: string;
  /** The answer to the Google Calendar invitation, as sync last saw it. Null when it is not known. */
  response?: "accepted" | "declined" | "tentative" | "needs_action" | null;
  response_at?: string | null;
}

export interface Booking {
  id: string;
  meeting_type_id: string;
  host_user_id: string;
  lead_id: string | null;
  person_id: string | null;
  attendee: BookingAttendee;
  starts_at: string;
  ends_at: string;
  status: string;
  status_reason: string | null;
  source: string;
  location: { kind: string; value: string | null };
  meet_url: string | null;
  external: { provider: string | null; calendar_id: string | null; event_id: string | null; sync_state: string };
  notes: string | null;
  answers: Record<string, string>;
  outcome: { value: string; notes: string | null; at: string | null };
  reschedule_count: number;
  cancelled_by: string | null;
  cancelled_at: string | null;
  confirmed_at: string | null;
  created_by: { type: string; id: string | null; on_behalf_of_user_id: string | null };
  version: number;
  created_at: string;
  updated_at: string;
}

export interface BookingEvent {
  id: string;
  type: string;
  actor_type: string;
  actor_id: string | null;
  payload: Record<string, unknown> | null;
  at: string | null;
}

export interface BookingDetail {
  booking: Booking;
  meeting_type: { id: string; name: string; slug: string; duration_min: number } | null;
  events: BookingEvent[];
  activity: unknown[];
}

export interface Question {
  id: string;
  label: string;
  type: "text" | "textarea" | "select";
  required: boolean;
  options?: string[];
}

export interface MeetingType {
  id: string;
  host_user_id: string | null;
  team_id: string | null;
  schedule_id: string | null;
  name: string;
  slug: string;
  description: string | null;
  duration_min: number;
  slot_step_min: number;
  buffer_before_min: number | null;
  buffer_after_min: number | null;
  min_notice_min: number | null;
  location_kind: LocationKind;
  location_value: string | null;
  link_only_url: string | null;
  link_only: boolean;
  questions: Question[];
  is_active: boolean;
  is_bot_default: boolean;
  /** ICP segments of the Business Profile this type is for; empty = any lead. The bot offers the type that matches the lead's segment. */
  segment_ids?: string[];
  version: number;
}

export type MeetingTypeInput = Partial<Omit<MeetingType, "id" | "link_only" | "version" | "team_id">> & { name: string; duration_min: number };

export interface ScheduleWindow {
  id?: string;
  weekday: number;
  start_minute: number;
  end_minute: number;
}

export interface ScheduleException {
  id?: string;
  kind: "block" | "open";
  date: string;
  start_minute: number;
  end_minute: number;
  label: string | null;
  source: string;
}

export interface Schedule {
  id: string;
  user_id: string;
  name: string;
  timezone: string;
  is_default: boolean;
  min_notice_min: number;
  max_days_ahead: number;
  buffer_before_min: number;
  buffer_after_min: number;
  max_per_day: number | null;
  weekly: ScheduleWindow[];
  exceptions: ScheduleException[];
}

export type SchedulePatch = Partial<Omit<Schedule, "id" | "user_id" | "weekly" | "exceptions">> & {
  weekly?: Omit<ScheduleWindow, "id">[];
  exceptions?: Omit<ScheduleException, "id">[];
};

export interface LocalPresentation {
  zone: string;
  date: string;
  time: string;
  weekday?: string;
  [k: string]: unknown;
}

export interface Slot {
  starts_at: string;
  ends_at: string;
  slot_token: string;
  attendee_local: LocalPresentation;
  host_local: LocalPresentation;
}

export type SlotsResponse =
  | { success: true; mode: "link_only"; url: string; slots: []; provider_degraded: false }
  | {
      success: true;
      mode: "slots";
      slots: Slot[];
      provider_degraded: boolean;
      degraded_reason?: "provider_error" | "auth_revoked" | "incomplete" | "no_schedule";
      host_timezone: string | null;
      attendee_timezone: string;
    };

export interface CreateBookingBody {
  meeting_type_id: string;
  starts_at: string;
  attendee_name: string;
  attendee_email?: string | null;
  attendee_email_confirmed?: boolean;
  attendee_timezone: string;
  lead_id?: string | null;
  person_id?: string | null;
  notes?: string | null;
  answers?: Record<string, string>;
  offered_slot_token?: string;
  override_availability?: boolean;
}

export interface BookingListParams {
  range?: "upcoming" | "past" | "needs_outcome" | "all";
  status?: string;
  host_user_id?: string;
  lead_id?: string;
  person_id?: string;
  meeting_type_id?: string;
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string;
}

/** Profile of a booking page (docs/booking-page-redesign.md section 4). Image urls are relative API paths with ?v=<n>, null when there is no image. */
export type CoverPreset = "waves" | "grid" | "dots" | "blobs" | "rays" | "plain";
export const COVER_PRESETS: CoverPreset[] = ["waves", "grid", "dots", "blobs", "rays", "plain"];
export type PageLinkKind = "linkedin" | "website" | "x" | "youtube" | "other";
export interface PageLink {
  kind: PageLinkKind;
  url: string;
}
export type PageImageKind = "photo" | "cover" | "logo";

export interface BookingPage {
  slug: string;
  title: string | null;
  intro: string | null;
  headline: string | null;
  about: string | null;
  cover_preset: CoverPreset | null;
  links: PageLink[];
  photo_url: string | null;
  cover_url: string | null;
  logo_url: string | null;
  accent: PageAccent;
  confirmation_message: string | null;
  meeting_type_ids: string[];
  is_enabled: boolean;
  version: number;
  host_user_id: string;
  path: string;
}

export type PageAccent = "primary" | "green" | "amber" | "slate";

export interface HostPageResponse {
  page: BookingPage | null;
  suggested_slug: string | null;
  meeting_types: { id: string; name: string; slug: string; duration_min: number; is_active: boolean; link_only: boolean }[];
}

export interface BusyBlockDto {
  id: string;
  starts_at: string;
  ends_at: string;
  /** only for your own calendars when you opted in; otherwise null and the block just says busy */
  title: string | null;
}

const qs = (params: Record<string, string | number | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
};

export const bookingApi = {
  listBookings: (params: BookingListParams, signal?: AbortSignal) =>
    apiJson<{ bookings: Booking[]; next_cursor: string | null }>(`${B}/bookings${qs(params as Record<string, string | number | undefined>)}`, { signal }),

  /**
   * Every booking that overlaps the window, oldest first. The API takes from and to (migration 52 release); an older API answers 400
   * for those fields, then the calendar falls back to paging the whole list and clipping here, so a front end deployed first still works.
   */
  async listWindow(p: { from: string; to: string; host_user_id?: string; meeting_type_id?: string; lead_id?: string }, signal?: AbortSignal): Promise<Booking[]> {
    const out: Booking[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < 10; page++) {
        const res = await bookingApi.listBookings({ ...p, limit: 100, cursor }, signal);
        out.push(...res.bookings);
        if (!res.next_cursor) return out;
        cursor = res.next_cursor;
      }
      return out;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 400)) throw e;
    }
    const from = Date.parse(p.from);
    const to = Date.parse(p.to);
    const all: Booking[] = [];
    let cursor2: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await bookingApi.listBookings({ range: "all", host_user_id: p.host_user_id, meeting_type_id: undefined, lead_id: p.lead_id, limit: 100, cursor: cursor2 }, signal);
      all.push(...res.bookings);
      const oldest = res.bookings[res.bookings.length - 1];
      if (!res.next_cursor || (oldest && Date.parse(oldest.ends_at) <= from)) break;
      cursor2 = res.next_cursor;
    }
    return all
      .filter((b) => Date.parse(b.starts_at) < to && Date.parse(b.ends_at) > from && (!p.meeting_type_id || b.meeting_type_id === p.meeting_type_id))
      .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  },

  getBooking: (id: string, signal?: AbortSignal) => apiJson<{ success: true } & BookingDetail>(`${B}/bookings/${id}`, { signal }),

  createBooking: (body: CreateBookingBody, idempotencyKey: string) =>
    apiJsonWithKey<{ booking: Booking; created: boolean; warnings: string[] }>(`${B}/bookings`, body, idempotencyKey),

  rescheduleBooking: (id: string, body: { starts_at: string; offered_slot_token?: string; notify_attendee?: boolean; override_availability?: boolean; version?: number }) =>
    apiJson<{ booking: Booking; warnings?: string[] }>(`${B}/bookings/${id}/reschedule`, { method: "POST", body }),

  cancelBooking: (id: string, body: { reason?: string; notify_attendee?: boolean; version?: number }) =>
    apiJson<{ booking: Booking; warnings?: string[] }>(`${B}/bookings/${id}/cancel`, { method: "POST", body }),

  recordOutcome: (id: string, body: { outcome: "held" | "no_show" | "rescheduled"; notes?: string }) =>
    apiJson<{ booking: Booking }>(`${B}/bookings/${id}/outcome`, { method: "POST", body }),

  patchBooking: (id: string, body: { notes?: string | null; version?: number }) => apiJson<{ booking: Booking }>(`${B}/bookings/${id}`, { method: "PATCH", body }),

  slots: (body: { meeting_type_id: string; from: string; to: string; attendee_timezone?: string; exclude_booking_id?: string; limit?: number }, signal?: AbortSignal) =>
    apiJson<SlotsResponse>(`${B}/slots`, { method: "POST", body, signal }),

  listMeetingTypes: (params: { host_user_id?: string; active?: boolean } = {}, signal?: AbortSignal) =>
    apiJson<{ meeting_types: MeetingType[] }>(`${B}/meeting-types${qs({ host_user_id: params.host_user_id, active: params.active === undefined ? undefined : String(params.active) })}`, { signal }),
  createMeetingType: (body: MeetingTypeInput) => apiJson<{ meeting_type: MeetingType }>(`${B}/meeting-types`, { method: "POST", body }),
  updateMeetingType: (id: string, body: Partial<MeetingTypeInput> & { version?: number }) => apiJson<{ meeting_type: MeetingType }>(`${B}/meeting-types/${id}`, { method: "PATCH", body }),
  deleteMeetingType: (id: string) => apiJson<{ success: true }>(`${B}/meeting-types/${id}`, { method: "DELETE" }),

  listSchedules: (params: { user_id?: string } = {}, signal?: AbortSignal) => apiJson<{ schedules: Schedule[] }>(`${B}/schedules${qs(params)}`, { signal }),
  createSchedule: (body: SchedulePatch & { name?: string; user_id?: string }) => apiJson<{ schedule: Schedule }>(`${B}/schedules`, { method: "POST", body }),
  updateSchedule: (id: string, body: SchedulePatch) => apiJson<{ schedule: Schedule }>(`${B}/schedules/${id}`, { method: "PATCH", body }),

  createLink: (body: { meeting_type_id: string; lead_id: string; attendee_email?: string | null; expires_in_hours?: number; max_uses?: number }) =>
    apiJson<{ link: { id: string; token: string; path: string; expires_at: string; max_uses: number } }>(`${B}/links`, { method: "POST", body }),

  getPage: (params: { user_id?: string } = {}, signal?: AbortSignal) => apiJson<HostPageResponse>(`${B}/page${qs(params)}`, { signal }),
  /** multipart upload of one image (webp, jpeg or png, at most 3 MB; the browser resizes first). Returns the updated page. */
  uploadPageImage: (kind: PageImageKind, file: Blob, filename: string) => {
    const fd = new FormData();
    fd.append("file", file, filename);
    return apiJson<{ page: BookingPage }>(`${B}/page/image/${kind}`, { method: "POST", body: fd });
  },
  removePageImage: (kind: PageImageKind) => apiJson<{ page: BookingPage }>(`${B}/page/image/${kind}`, { method: "DELETE" }),
  putPage: (body: Partial<Omit<BookingPage, "path" | "host_user_id" | "photo_url" | "cover_url" | "logo_url">> & { user_id?: string }) => apiJson<{ page: BookingPage }>(`${B}/page`, { method: "PUT", body }),
  slugCheck: (slug: string, params: { user_id?: string } = {}, signal?: AbortSignal) =>
    apiJson<{ available: boolean; reason: string | null }>(`${B}/page/slug-check${qs({ slug, ...params })}`, { signal }),

  /**
   * Busy time from the Google mirror (K3): GET /api/v1/calendar/external-events. Cancelled and "free" events and events that are one of
   * our own bookings (already drawn as meetings) are left out. Titles arrive only for your own calendars and only when you opted in;
   * everything else is a plain busy block. An API without the endpoint (older server) or with sync off answers an error: null, and the
   * page shows meetings only.
   */
  async externalBusy(from: string, to: string, hostUserId?: string, signal?: AbortSignal): Promise<BusyBlockDto[] | null> {
    if (isCalendarConnectorKnownOff()) return null;
    try {
      const res = await apiJson<{ data?: { events?: Record<string, unknown>[] }; events?: Record<string, unknown>[] }>(`/api/v1/calendar/external-events${qs({ from, to, host_user_id: hostUserId })}`, { signal });
      const list = res.data?.events ?? res.events ?? [];
      return list
        .filter((e) => typeof e.starts_at === "string" && typeof e.ends_at === "string" && e.status !== "cancelled" && e.transparency !== "transparent" && !e.booking_id)
        .map((e, i) => ({ id: String(e.id ?? `ext-${i}`), starts_at: String(e.starts_at), ends_at: String(e.ends_at), title: typeof e.title === "string" && e.title ? e.title : null }));
    } catch (e) {
      if (isCalendarUnavailable(e)) rememberCalendarConnectorOff();
      if (e instanceof ApiError || e instanceof TypeError) return null;
      throw e;
    }
  },
};

async function apiJsonWithKey<T>(path: string, body: unknown, key: string): Promise<{ success: true } & T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key, ...getAuthHeader() },
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.success === false) {
    const raw = json?.error;
    throw new ApiError((typeof raw === "string" ? raw : raw?.message) || `Request failed (${response.status})`, response.status, typeof raw?.code === "string" ? raw.code : null, json);
  }
  return json;
}

/** Messages for the answers a booking action can get, so a 409 reads as a plain sentence. */
export function bookingErrorMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : "Something went wrong";
  switch (e.code) {
    case "slot_unavailable":
    case "slot_not_offered":
      return "That time was just taken. Pick another time from the fresh list.";
    case "slot_held":
      return "That time is held for someone else. Pick another time.";
    case "day_full":
      return "The host has no more meetings available that day.";
    case "stale":
      return "Someone else changed this meeting. It was reloaded, so check it and try again.";
    case "invalid_state":
      return "This meeting is no longer in a state where that is possible.";
    case "too_early":
      return "The meeting has not started yet, so it cannot have an outcome.";
    case "link_only":
      return "This meeting type is booked on an external page.";
    case "forbidden":
      return e.message || "You do not have access to do that.";
    default:
      return e.message;
  }
}

export const isConflict = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409;
export const isSlotConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409 && ["slot_unavailable", "slot_not_offered", "slot_held", "day_full"].includes(e.code ?? "");
