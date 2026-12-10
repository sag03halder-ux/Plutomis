/**
 * Calendar connections: /api/v1/calendar/*. Shapes follow the api-server routes/calendar contract. The workspace comes
 * from the `x-workspace-id` header that apiJson adds. While the connector is off on the server every call answers 503 with
 * `calendar_disabled`, `calendar_not_configured` or `encryption_unavailable`.
 */

import { isCalendarConnectorKnownOff, rememberCalendarConnectorOff } from "./calendar-mode";
import { ApiError, apiJson } from "./http";

/** Two-way sync of a calendar with Google. "off" = no calendar is selected for availability. */
export type CalendarSyncStatus = "ok" | "syncing" | "pending" | "polling" | "error" | "no_access" | "needs_reconnect" | "off";

export interface CalendarConnection {
  id: string;
  provider: string;
  account_email: string;
  status: "active" | "revoked" | "error";
  needs_reconnect: boolean;
  scopes: string[];
  last_error: string | null;
  connected_at: string;
  user_id: string;
  is_mine: boolean;
  calendar_count: number;
  /** the worst state across the selected calendars; the fields below are absent on servers older than the sync */
  sync_status?: CalendarSyncStatus;
  /** the OLDEST last successful sync across the selected calendars */
  last_synced_at?: string | null;
  sync_error?: string | null;
}

export interface CalendarItem {
  id: string;
  external_id: string;
  summary: string;
  time_zone: string | null;
  access_role: string;
  is_primary: boolean;
  selected_for_availability: boolean;
  selected_for_booking: boolean;
  can_create_events: boolean;
  /** false for Google's built-in calendars (holidays, birthdays): free/busy cannot be read for them */
  supports_availability?: boolean;
  sync_status?: CalendarSyncStatus;
  last_synced_at?: string | null;
  sync_error?: string | null;
  /** a push-notification channel is live (changes in Google arrive within seconds) */
  watching?: boolean;
  /** the owner allows event titles to be stored; off by default */
  show_titles?: boolean;
}

export interface ConnectionTestResult {
  ok: boolean;
  calendars_checked?: number;
  busy_blocks?: number;
  took_ms?: number;
  needs_reconnect?: boolean;
  error?: { code: string; message: string };
}

// "migration_missing" is the same kind of answer: the server cannot serve calendar routes and asking again changes nothing
const UNAVAILABLE_CODES = ["calendar_disabled", "calendar_not_configured", "encryption_unavailable", "migration_missing"];

/** True for the 503 answers that mean "the connector is not switched on here" (not an outage). */
export function isCalendarUnavailable(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 503 && !!error.code && UNAVAILABLE_CODES.includes(error.code);
}

/**
 * The answer every calendar call gets once this session knows the connector is off: the same 503 the server would send, without
 * the request. Callers already treat it as "local mode".
 */
export function connectorOffError(): ApiError {
  return new ApiError("Google Calendar is not enabled on this server yet.", 503, "calendar_disabled");
}

/** Runs a calendar request; the first "connector is off" answer is remembered so the session never asks again. */
export async function withConnectorMemory<T>(request: () => Promise<T>): Promise<T> {
  if (isCalendarConnectorKnownOff()) throw connectorOffError();
  try {
    return await request();
  } catch (e) {
    if (isCalendarUnavailable(e)) rememberCalendarConnectorOff();
    throw e;
  }
}

export function listCalendarConnections(signal?: AbortSignal): Promise<CalendarConnection[]> {
  return withConnectorMemory(async () => {
    const res = await apiJson<{ data: { connections: CalendarConnection[] } }>("/api/v1/calendar/connections", { signal });
    return res.data.connections;
  });
}

/** Returns the Google authorisation URL; the caller sends the browser there. */
export async function startGoogleConnect(returnTo = "/settings?tab=calendar"): Promise<string> {
  const res = await apiJson<{ data: { url: string } }>("/api/v1/calendar/google/start", { method: "POST", body: { return_to: returnTo } });
  return res.data.url;
}

/** `google_revoked` is false when Google did not confirm the revoke: the grant may still be listed in the person's Google account. */
export async function disconnectCalendarConnection(id: string): Promise<{ google_revoked: boolean }> {
  const res = await apiJson<{ data?: { google_revoked?: boolean } }>(`/api/v1/calendar/connections/${id}/disconnect`, { method: "POST" });
  return { google_revoked: res?.data?.google_revoked !== false };
}

export async function listConnectionCalendars(id: string, signal?: AbortSignal): Promise<CalendarItem[]> {
  const res = await apiJson<{ data: { calendars: CalendarItem[] } }>(`/api/v1/calendar/connections/${id}/calendars`, { signal });
  return res.data.calendars;
}

export async function updateCalendarSelection(
  calendarId: string,
  patch: { selected_for_availability?: boolean; selected_for_booking?: boolean; show_titles?: boolean },
): Promise<CalendarItem> {
  const res = await apiJson<{ data: { calendar: CalendarItem } }>(`/api/v1/calendar/calendars/${calendarId}`, { method: "PATCH", body: patch });
  return res.data.calendar;
}

export async function testCalendarConnection(id: string): Promise<ConnectionTestResult> {
  const res = await apiJson<{ data: ConnectionTestResult }>(`/api/v1/calendar/connections/${id}/test`, { method: "POST" });
  return res.data;
}
