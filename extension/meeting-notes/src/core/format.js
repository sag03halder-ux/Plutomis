// Small pure helpers shared by the popup, the service worker and the recorder. No chrome.* calls here, so they run under node:test.

export const CONSENT_NOTICE = "Heads up: I am recording this call to take notes. The audio is transcribed by a speech service and deleted right after. Tell me if you would rather I did not.";

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n || 0))} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * What identifies a call: a Meet code (abc-defg-hij), a Zoom meeting number (9 to 11 digits) or host and path. Query strings and
 * fragments are never part of it (a Zoom password lives there). Same rules as the server (api-server lib/meeting-notes.ts); both are
 * tested against test/fixtures/meeting-keys.json.
 */
export function meetingKey(raw) {
  if (typeof raw !== "string" || raw.length > 2000 || !raw.trim()) return null;
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.replace(/\/+$/, "");
  if (host === "meet.google.com") {
    const m = /\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:\/|$)/i.exec(path);
    return m ? `meet:${m[1].toLowerCase()}` : `url:${host}${path.toLowerCase()}`;
  }
  if (host === "zoom.us" || host.endsWith(".zoom.us") || host.endsWith(".zoom.com")) {
    const m = /(?:^|\/)(\d{9,11})(?:\/|$)/.exec(path);
    return m ? `zoom:${m[1]}` : `url:${host.replace(/^[^.]+\./, "")}${path.toLowerCase()}`;
  }
  return `url:${host}${path.toLowerCase()}`;
}

/** The tab is a Google Meet or Zoom web call: the only pages this extension records. */
export function isMeetingTabUrl(url) {
  const key = meetingKey(url);
  return !!key && (key.startsWith("meet:") || key.startsWith("zoom:"));
}

/** "Meet", "Zoom" or null. */
export function platformLabel(url) {
  const key = meetingKey(url);
  if (!key) return null;
  return key.startsWith("meet:") ? "Meet" : key.startsWith("zoom:") ? "Zoom" : null;
}

/**
 * Can this booked meeting be recorded in this tab right now? Returns { ok, reason, code }.
 * The server decides again (booking window, call match); this only keeps the Record button honest.
 */
export function recordability(meeting, tabUrl, now = Date.now()) {
  if (!meeting) return { ok: false, code: "no_booking", reason: "Choose the booked meeting first." };
  if (!isMeetingTabUrl(tabUrl)) return { ok: false, code: "not_a_call_tab", reason: "Open the Google Meet or Zoom call in this tab, then click the extension." };
  // a call that is not booked in Plutomis (the workspace allows it): there is no time window or booked link to check
  if (meeting.other) return { ok: true, code: "ok", reason: "" };
  if (meeting.opens_at && now < Date.parse(meeting.opens_at)) return { ok: false, code: "too_early", reason: `Recording opens ${new Date(meeting.opens_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` };
  if (meeting.closes_at && now > Date.parse(meeting.closes_at)) return { ok: false, code: "too_late", reason: "This meeting ended too long ago to record." };
  if (meeting.can_record_now === false && !meeting.opens_at) return { ok: false, code: "closed", reason: "Recording is not open for this meeting." };
  const tabKey = meetingKey(tabUrl);
  if (meeting.meeting_key && tabKey && meeting.meeting_key !== tabKey) return { ok: false, code: "meeting_mismatch", reason: "This tab is not the call you booked." };
  return { ok: true, code: "ok", reason: "" };
}

/** The server's error codes in plain words. */
export function describeError(err) {
  const code = err && (err.code || err.error?.code);
  const map = {
    unauthorized: "This browser is no longer paired. Pair it again from Plutomis.",
    booking_required: "Choose the booked meeting you want to record.",
    other_recordings_off: err?.message || "Recording calls that are not booked in Plutomis is switched off for this workspace.",
    consent_required: "Read and accept the recording notice first.",
    outside_booking_window: err?.message || "This meeting is outside its recording window.",
    meeting_mismatch: "This tab is not the meeting you booked.",
    auto_record_off: "Recording meetings from the calendar is switched off for this workspace. An owner or admin can switch it on in Settings, Meeting notes.",
    calendar_event_not_found: err?.message || "That meeting is not on your Google Calendar any more, or it cannot be recorded.",
    outside_event_window: err?.message || "This meeting is outside its recording window.",
    already_recorded: "This meeting is already being recorded or was recorded.",
    booking_not_active: err?.message || "This meeting is cancelled or finished.",
    minutes_cap_reached: err?.message || "Your workspace has used its meeting note minutes for this month.",
    too_many_sessions: "This browser already has recordings in progress.",
    network: "Cannot reach Plutomis. Check your connection; the recording keeps uploading when it is back.",
    invalid_code: "That code is not valid or has expired. Make a new one in Plutomis.",
  };
  return map[code] || (err && err.message) || "Something went wrong.";
}
