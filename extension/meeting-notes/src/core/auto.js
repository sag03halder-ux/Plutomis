// When does the extension start and stop recording BY ITSELF? Every rule lives here as plain functions of plain inputs, so the whole decision
// table runs under node:test. Nothing in this file touches the browser. The server decides again (settings switch, calendar, window, call).

export const AUTO_BEFORE_MS = 2 * 60_000; // recording may start 2 minutes before the meeting starts
export const AUTO_AFTER_MS = 15 * 60_000; // and must end 15 minutes after it ends
export const LEAVE_GRACE_MS = 60_000; // all remote audio gone for this long = the call ended
export const MAX_AUTO_MS = 4 * 60 * 60_000;
export const AUTO_CHUNK_MS = 60_000; // a closed tab loses at most the last minute of audio
export const MEETINGS_MAX_AGE_MS = 3 * 60_000;

/** `meet:abc-defg-hij` of a Meet call URL, or null (the landing page, other sites, Zoom: auto mode is Google Meet only). */
export function meetKeyOfUrl(url, keyOf) {
  const key = keyOf(url);
  return key && key.startsWith("meet:") ? key : null;
}

const idOf = (m) => m.booking_id || m.event_ref || null;
export const meetingId = idOf;

/** The recording window of a listed meeting: the server's window narrowed to 2 minutes before to 15 minutes after the meeting itself. */
export function autoWindow(m) {
  const s = Date.parse(m.starts_at);
  const e = Date.parse(m.ends_at);
  const opens = Math.max(Number.isFinite(s) ? s - AUTO_BEFORE_MS : -Infinity, m.opens_at ? Date.parse(m.opens_at) : -Infinity);
  const closes = Math.min(Number.isFinite(e) ? e + AUTO_AFTER_MS : Infinity, m.closes_at ? Date.parse(m.closes_at) : Infinity);
  return { opens, closes };
}

/** `blocked`: ids the person skipped or stopped (a Set or an array). Returns { meeting, reason }. A booking wins over a calendar meeting with the same call. */
export function pickMeeting(meetings, tabKey, now, blocked = []) {
  if (!tabKey) return { meeting: null, reason: "not_a_meet_call" };
  const block = blocked instanceof Set ? blocked : new Set(blocked);
  const same = (meetings ?? []).filter((m) => m && m.meeting_key === tabKey);
  if (same.length === 0) return { meeting: null, reason: "no_matching_meeting" };
  const open = same.filter((m) => {
    const w = autoWindow(m);
    return now >= w.opens && now <= w.closes;
  });
  if (open.length === 0) return { meeting: null, reason: "outside_window" };
  const free = open.filter((m) => !block.has(idOf(m)));
  if (free.length === 0) return { meeting: null, reason: "skipped" };
  free.sort((a, b) => (b.booking_id ? 1 : 0) - (a.booking_id ? 1 : 0));
  return { meeting: free[0], reason: "ok" };
}

/**
 * inputs: { autoEnabled, allowed, consentAccepted, paired, recordingActive, tabUrl, keyOf, meetings, blocked, page: { call_started, remote_live }, now }
 * Returns { action: "start", meeting, target } or { action: "wait", reason }.
 */
export function decideAutoStart(i) {
  if (!i.paired) return { action: "wait", reason: "not_paired" };
  if (!i.autoEnabled) return { action: "wait", reason: "auto_off" };
  if (!i.allowed) return { action: "wait", reason: "workspace_off" };
  if (!i.consentAccepted) return { action: "wait", reason: "notice_not_accepted" };
  if (i.recordingActive) return { action: "wait", reason: "already_recording" };
  const tabKey = meetKeyOfUrl(i.tabUrl, i.keyOf);
  if (!tabKey) return { action: "wait", reason: "not_a_meet_call" };
  // the call must really have started: Meet's remote audio exists. Sitting in the lobby is not a call.
  if (!i.page || !(i.page.call_started || i.page.remote_live > 0)) return { action: "wait", reason: "call_not_started" };
  const { meeting, reason } = pickMeeting(i.meetings, tabKey, i.now, i.blocked);
  if (!meeting) return { action: "wait", reason };
  return { action: "start", meeting, target: meeting.booking_id ? { bookingId: meeting.booking_id } : { calendarEventRef: meeting.event_ref } };
}

/**
 * inputs: { now, startedAt, closesAt, meetingKey, tabUrl, keyOf, page: { remote_live, ended_since } }
 * Returns the reason to stop, or null. (Stop button, tab closed and a refusal by the server are events, not polled.)
 */
export function decideAutoStop(i) {
  if (i.now - i.startedAt >= MAX_AUTO_MS) return "max_length";
  if (Number.isFinite(i.closesAt) && i.now > i.closesAt) return "event_window_closed";
  const key = meetKeyOfUrl(i.tabUrl, i.keyOf);
  if (i.tabUrl !== undefined && key !== i.meetingKey) return "left_call";
  const p = i.page;
  if (p && p.remote_live === 0 && p.ended_since != null && i.now - p.ended_since >= (i.graceMs ?? LEAVE_GRACE_MS)) return "call_ended";
  return null;
}

/** Drops skip entries of meetings that are over. */
export function pruneSkipped(skipped, now) {
  const out = {};
  for (const [id, until] of Object.entries(skipped ?? {})) if (Number(until) > now) out[id] = until;
  return out;
}

/** Plain words for the calendar status the server returned. */
export function describeCalendarStatus(status) {
  switch (status) {
    case "ok": return { tone: "ok", text: "Google Calendar is connected." };
    case "not_connected": return { tone: "warn", text: "Connect Google Calendar in Plutomis (Settings, Calendar) so it can see your meetings." };
    case "needs_reconnect": return { tone: "warn", text: "Reconnect Google Calendar to let Plutomis see your meetings. Do it in Plutomis, Settings, Calendar." };
    case "no_event_access": return { tone: "warn", text: "Reconnect Google Calendar to let Plutomis see your meetings. The connection you have does not let it read them. Do it in Plutomis, Settings, Calendar." };
    case "unavailable": return { tone: "warn", text: "Google Calendar could not be reached just now. It will try again." };
    case "off": return { tone: "warn", text: "Your workspace has not switched on recording from the calendar." };
    default: return { tone: "warn", text: "" };
  }
}
