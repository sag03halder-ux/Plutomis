/**
 * The public booking page client. No cookies, no workspace header, no auth: the slug or the token in the URL is the credential
 * (api-server routes/booking/index.ts and pages.ts, "Public" sections). Every unknown slug or token answers the same 404, which
 * this client turns into `PublicApiError` with `notFound` set, so the page can show one calm "link is not valid" screen.
 */

import { API_URL } from "../auth-api";
import type { CoverPreset, LocalPresentation, PageAccent, PageLink, Question } from "./booking-api";

export class PublicApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly violations: { field: string; message: string }[];
  constructor(message: string, status: number, code: string | null, violations: { field: string; message: string }[] = []) {
    super(message);
    this.name = "PublicApiError";
    this.status = status;
    this.code = code;
    this.violations = violations;
  }
  /**
   * The link does not lead anywhere: unknown (404), or not even shaped like a link (400 with nothing to fix in a form, which is
   * what a mistyped /b/<token> gets). Both show the same calm screen, not "check your connection".
   */
  get notFound() {
    return this.status === 404 || (this.status === 400 && this.violations.length === 0);
  }
  /** a time somebody else took, or one that is no longer offered */
  get slotGone() {
    return this.status === 409 && (this.code === "slot_unavailable" || this.code === "slot_not_offered" || this.code === "slot_held" || this.code === "day_full");
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      credentials: "omit",
      signal,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    throw new PublicApiError("We could not reach the server. Check your connection and try again.", 0, "network");
  }
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.success === false) {
    const raw = json?.error;
    const message = (typeof raw === "string" ? raw : raw?.message) || `Request failed (${response.status})`;
    throw new PublicApiError(message, response.status, typeof raw?.code === "string" ? raw.code : null, Array.isArray(json?.violations) ? json.violations : []);
  }
  return json as T;
}

export interface PublicSlot {
  starts_at: string;
  ends_at: string;
  slot_token: string;
  local: LocalPresentation;
}

export interface PublicSlotsResult {
  mode: "slots" | "link_only";
  link_only_url: string | null;
  provider_degraded: boolean;
  attendee_timezone: string | null;
  /** the host's own zone, when the API sends it (optional: the page shows the host's time only when it is known) */
  host_timezone?: string | null;
  slots: PublicSlot[];
}

export interface PublicMeetingType {
  key: string;
  name: string;
  description: string | null;
  duration_min: number;
  location_kind: string;
  questions: Question[];
  link_only_url: string | null;
}

export interface PublicPage {
  page: {
    title: string | null;
    intro: string | null;
    accent: PageAccent;
    host_name: string;
    headline: string | null;
    about: string | null;
    cover_preset: CoverPreset | null;
    /** relative API paths with ?v=<n>; prefix with the API base when rendering */
    photo_url: string | null;
    cover_url: string | null;
    logo_url: string | null;
    links: PageLink[];
  };
  meeting_types: PublicMeetingType[];
}

export interface PublicBooking {
  status: string;
  starts_at: string;
  ends_at: string;
  meeting_type: string | null;
  host: string | null;
  location: { kind: string; value: string | null };
  meet_url: string | null;
  attendee_timezone: string;
  ics_path: string;
  manage_token?: string;
  host_timezone?: string | null;
  confirmation_message?: string | null;
}

export interface ManagedBooking extends PublicBooking {
  can_cancel: boolean;
  can_reschedule: boolean;
  reschedules_left: number;
  duration_min: number;
}

export interface ResolvedLink {
  host: { display_name: string };
  meeting_type: { name: string; description: string | null; duration_min: number; location_kind: string; questions: Question[] };
  mode: "slots" | "link_only";
  link_only_url: string | null;
  attendee_timezone: string;
  attendee_prefill: { name: string | null; has_email: boolean };
  provider_degraded: boolean;
  slots: PublicSlot[];
  expires_at: string;
}

const P = "/api/v1/booking";

export const publicBookingApi = {
  page: (slug: string, signal?: AbortSignal) => call<PublicPage & { success: true }>("GET", `${P}/public/page/${encodeURIComponent(slug)}`, undefined, signal),
  pageSlots: (slug: string, body: { meeting_type: string; from: string; to: string; attendee_timezone: string }, signal?: AbortSignal) =>
    call<PublicSlotsResult & { success: true }>("POST", `${P}/public/page/${encodeURIComponent(slug)}/slots`, body, signal),
  pageBook: (
    slug: string,
    body: {
      meeting_type: string;
      slot_token: string;
      starts_at: string;
      attendee_name: string;
      attendee_email: string;
      attendee_timezone: string;
      notes?: string;
      answers?: Record<string, string>;
      idempotency_key: string;
      website?: string;
    },
  ) => call<{ success: true; booking: PublicBooking }>("POST", `${P}/public/page/${encodeURIComponent(slug)}/book`, body),

  resolveLink: (token: string, p: { from?: string; to?: string; attendee_timezone?: string }, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ token });
    if (p.from) sp.set("from", p.from);
    if (p.to) sp.set("to", p.to);
    if (p.attendee_timezone) sp.set("attendee_timezone", p.attendee_timezone);
    return call<ResolvedLink & { success: true }>("GET", `${P}/links/resolve?${sp.toString()}`, undefined, signal);
  },
  linkBook: (body: {
    token: string;
    slot_token: string;
    starts_at: string;
    attendee_name: string;
    attendee_email?: string | null;
    attendee_timezone: string;
    notes?: string;
    answers?: Record<string, string>;
  }) => call<{ success: true; booking: PublicBooking }>("POST", `${P}/public/book`, body),

  manage: (token: string, signal?: AbortSignal) => call<{ success: true; booking: ManagedBooking; meeting_type: { name: string; duration_min: number; location_kind: string } }>("GET", `${P}/public/manage/${token}`, undefined, signal),
  manageSlots: (token: string, body: { from: string; to: string; attendee_timezone: string }, signal?: AbortSignal) =>
    call<PublicSlotsResult & { success: true }>("POST", `${P}/public/manage/${token}/slots`, body, signal),
  manageReschedule: (token: string, body: { starts_at: string; slot_token: string }) => call<{ success: true; booking: ManagedBooking }>("POST", `${P}/public/manage/${token}/reschedule`, body),
  manageCancel: (token: string, body: { reason?: string }) => call<{ success: true; booking: ManagedBooking }>("POST", `${P}/public/manage/${token}/cancel`, body),
};

/** Absolute URL of a public download path (the ICS link). */
export const publicUrl = (path: string) => `${API_URL}${path}`;
