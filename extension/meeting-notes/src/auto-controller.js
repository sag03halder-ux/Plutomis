// Automatic recording of Google Meet calls that match a meeting in Plutomis (a booking or an event on the person's Google Calendar).
// Runs in the service worker. It starts a recording only when ALL of this holds (the table is core/auto.js):
//   the person switched it on in this browser, the workspace owner allows it, the recording notice was accepted, the open tab is a Meet call whose code
//   equals a listed meeting, that meeting's window is open, nothing else is recording, and the call really started (Meet's remote audio exists).
// The audio is recorded in the Meet page (content/meet-main.js) and arrives here as finished chunks over a Port; the same engine and uploader as the
// click-to-record path send them. The page shows a banner with a Stop button before the first byte of audio and for as long as it records.
import { API_ORIGIN } from "./config.js";
// @test-only-start
import { ENV_NAME } from "./config.js";
// @test-only-end
import { createApi } from "./core/api.js";
import { RecordingEngine } from "./core/engine.js";
import { describeError, meetingKey } from "./core/format.js";
import { AUTO_CHUNK_MS, MEETINGS_MAX_AGE_MS, autoWindow, decideAutoStart, decideAutoStop, meetKeyOfUrl, meetingId, pruneSkipped } from "./core/auto.js";
import { createPageRecorderFactory } from "./core/page-recorder.js";

const AUTO_KEY = "gp_auto"; // local: { enabled, mic, skipped: { id: until } }
const CACHE_KEY = "gp_auto_cache"; // session: { at, me: { allowed, accepted }, meetings, status }
const TABS_KEY = "gp_meet_tabs"; // session: { [tabId]: { url, snap, seen } }
const LAST_KEY = "gp_auto_last"; // session: { at, reason, error }
const STATUS_KEY = "gp_recording_status";
const ALARM = "gp-auto-poll";
let POLL_MINUTES = 2;
let CHUNK_MS = AUTO_CHUNK_MS;
let LEAVE_MS; // undefined = the default grace period
// @test-only-start
if (ENV_NAME === "test") {
  POLL_MINUTES = 0.5; // the browser test cannot wait two minutes
  CHUNK_MS = 4000;
  LEAVE_MS = 5000;
}
// @test-only-end

let hooks = { paintBadge: () => {} };
let run = null; // the recording in progress
let starting = false;
const ports = new Map(); // tabId -> Port
const lastForced = new Map(); // tabId -> when the calendar was last re-read because nothing matched
const sha256 = async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function initAutoController(h) {
  hooks = { ...hooks, ...h };
}

// ---- storage helpers ----
export async function getAuto() {
  const v = (await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY] ?? {};
  return { enabled: !!v.enabled, mic: v.mic !== false, skipped: pruneSkipped(v.skipped, Date.now()) };
}
async function setAuto(patch) {
  await chrome.storage.local.set({ [AUTO_KEY]: { ...(await getAuto()), ...patch } });
}
async function getTabs() {
  return (await chrome.storage.session.get(TABS_KEY))[TABS_KEY] ?? {};
}
async function setTabs(t) {
  await chrome.storage.session.set({ [TABS_KEY]: t });
}
async function note(reason, error = null) {
  await chrome.storage.session.set({ [LAST_KEY]: { at: Date.now(), reason, error } });
}
async function device() {
  return (await chrome.storage.local.get("gp_device")).gp_device ?? null;
}
const apiFor = (token) => createApi({ origin: API_ORIGIN, getToken: async () => token });

/** Ids the person skipped, or stopped, for the rest of that meeting's window. */
async function block(id, untilMs) {
  const a = await getAuto();
  await setAuto({ skipped: { ...a.skipped, [id]: untilMs } });
}

// ---- the list of meetings (cached a few minutes; the server caches the calendar for a minute) ----
async function refreshMeetings(maxAgeMs = MEETINGS_MAX_AGE_MS) {
  const cached = (await chrome.storage.session.get(CACHE_KEY))[CACHE_KEY];
  if (cached && Date.now() - cached.at < maxAgeMs) return cached;
  const dev = await device();
  if (!dev) return null;
  try {
    const api = apiFor(dev.token);
    const me = await api.me();
    const res = await api.meetings({ calendar: true });
    const value = { at: Date.now(), me: { allowed: !!me.auto_record?.allowed, accepted: !!me.consent?.accepted }, meetings: res.meetings ?? [], status: res.calendar_status ?? "ok" };
    await chrome.storage.session.set({ [CACHE_KEY]: value });
    return value;
  } catch (err) {
    await note("server_unreachable", err?.code ?? "error");
    return cached ?? null;
  }
}

// ---- messages from the Meet page ----
export async function onPageMessage(msg, sender) {
  const tabId = sender?.tab?.id;
  if (tabId == null) return;
  const tabs = await getTabs();
  tabs[tabId] = { url: msg.url, snap: msg.snap, seen: Date.now() };
  await setTabs(tabs);
  if (run?.tabId === tabId) return;
  await ensureAlarm();
  await evaluate(tabId);
}

export async function onTabRemoved(tabId) {
  const tabs = await getTabs();
  if (tabs[tabId]) {
    delete tabs[tabId];
    await setTabs(tabs);
  }
  if (run?.tabId === tabId) await stopAuto("tab_closed");
  await ensureAlarm();
}

async function ensureAlarm() {
  const [tabs, auto, dev] = await Promise.all([getTabs(), getAuto(), device()]);
  if (auto.enabled && dev && Object.keys(tabs).length > 0) {
    if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: POLL_MINUTES });
  } else await chrome.alarms.clear(ALARM);
}

export async function onAlarm(alarm) {
  if (alarm.name !== ALARM) return;
  const tabs = await getTabs();
  if (Object.keys(tabs).length === 0) return ensureAlarm();
  await refreshMeetings(0);
  for (const id of Object.keys(tabs)) {
    try {
      const st = await chrome.tabs.sendMessage(Number(id), { t: "get-state" });
      if (st) tabs[id] = { url: st.url, snap: st.snap, seen: Date.now() };
    } catch {
      delete tabs[id]; // the page is gone
    }
  }
  await setTabs(tabs);
  for (const id of Object.keys(tabs)) await evaluate(Number(id));
  await ensureAlarm();
}

export async function onAutoSettingsChanged() {
  const auto = await getAuto();
  if (!auto.enabled && run) await stopAuto("auto_off");
  await ensureAlarm();
  if (auto.enabled) for (const id of Object.keys(await getTabs())) await evaluate(Number(id));
}

// ---- the decision ----
async function evaluate(tabId) {
  if (run || starting) return;
  const [tabs, auto, dev] = await Promise.all([getTabs(), getAuto(), device()]);
  const tab = tabs[tabId];
  if (!tab || !auto.enabled || !dev) return;
  // cheap checks first: no server call for a tab that is not a Meet call in progress
  if (!meetKeyOfUrl(tab.url, meetingKey) || !tab.snap?.call_started) return;
  // a call that just started is a good moment to look at the calendar again (the server keeps it for a minute at most)
  const cache = await refreshMeetings(20_000);
  if (!cache) return;
  const recStatus = (await chrome.storage.session.get(STATUS_KEY))[STATUS_KEY];
  const busy = !!recStatus && ["starting", "recording", "finishing"].includes(recStatus.state);
  const decide = (c) => decideAutoStart({
    autoEnabled: auto.enabled, allowed: c.me.allowed, consentAccepted: c.me.accepted, paired: true, recordingActive: busy, tabUrl: tab.url, keyOf: meetingKey,
    meetings: c.meetings, blocked: new Set(Object.keys(auto.skipped)), page: tab.snap, now: Date.now(),
  });
  let d = decide(cache);
  // nothing matches the call that just started: the meeting may have been added a moment ago, so look once more (at most every 30 seconds per tab)
  if (d.action === "wait" && d.reason === "no_matching_meeting" && Date.now() - (lastForced.get(tabId) ?? 0) > 30_000) {
    lastForced.set(tabId, Date.now());
    const fresh = await refreshMeetings(0);
    if (fresh) d = decide(fresh);
  }
  if (d.action !== "start") return void (await note(d.reason));
  await startAuto(tabId, tab, d.meeting, d.target, auto, dev);
}

async function startAuto(tabId, tab, meeting, target, auto, dev) {
  if (starting || run) return;
  starting = true;
  const id = meetingId(meeting);
  const window_ = autoWindow(meeting);
  try {
    const began = await chrome.tabs.sendMessage(tabId, { t: "begin", you: auto.mic });
    if (!began?.ok) {
      await block(id, Date.now() + 5 * 60_000);
      return void (await note("audio_blocked", began?.error ?? "no_reply"));
    }
    const port = await waitForPort(tabId);
    if (!port) return void (await note("no_port"));
    const factory = createPageRecorderFactory({ send: (m) => port.postMessage(m) });
    const engine = new RecordingEngine({
      api: apiFor(dev.token),
      makeRecorder: factory.makeRecorder,
      sha256,
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t),
      uuid: () => crypto.randomUUID(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      onStatus: (status) => void onEngineStatus(engine, status),
      onCaptureStopped: () => {
        try { port.postMessage({ t: "end" }); } catch { /* page gone */ }
      },
    });
    run = { engine, tabId, port, factory, meeting, id, startedAt: Date.now(), closesAt: window_.closes, meetingKey: meeting.meeting_key, url: tab.url, page: tab.snap, stopping: false, timer: null };
    run.timer = setInterval(() => void tick(), 5000);
    const streams = { them: { channel: "them", getTracks: () => [] }, ...(auto.mic ? { you: { channel: "you", getTracks: () => [] } } : {}) };
    await engine.start({ ...target, recordMode: "auto", meetingUrl: tab.url, streams, chunkMs: CHUNK_MS });
    await note("recording");
  } catch (err) {
    const code = err?.code ?? "error";
    // the server or the page refused: do not try again for this meeting (a short pause for a network problem)
    const longBlock = code !== "network" && code !== "http_503";
    await block(id, longBlock ? window_.closes : Date.now() + 2 * 60_000);
    await note("start_failed", code);
    if (run) {
      clearInterval(run.timer);
      try { run.port.postMessage({ t: "end" }); } catch { /* page gone */ }
      run = null;
    }
    await chrome.storage.session.set({ [STATUS_KEY]: { state: "error", mode: "auto", sessionId: null, startedAt: null, elapsedMs: 0, uploaded: 0, pending: 0, bytesUploaded: 0, retrying: null, error: { code, message: describeError(err) } } });
    hooks.paintBadge({ state: "error" });
  } finally {
    starting = false;
  }
}

async function waitForPort(tabId) {
  for (let i = 0; i < 20; i++) {
    if (ports.has(tabId)) return ports.get(tabId);
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

async function onEngineStatus(engine, status) {
  await chrome.storage.session.set({ [STATUS_KEY]: { ...status, mode: "auto" } });
  hooks.paintBadge(status);
  if (run?.engine === engine && ["done", "error", "idle"].includes(status.state)) {
    clearInterval(run.timer);
    try { run.port.postMessage({ t: "end" }); } catch { /* page gone */ }
    run = null;
    setTimeout(() => void ensureAlarm(), 0);
  }
}

async function tick() {
  if (!run || run.stopping) return;
  const reason = decideAutoStop({ now: Date.now(), startedAt: run.startedAt, closesAt: run.closesAt, meetingKey: run.meetingKey, tabUrl: run.url, keyOf: meetingKey, page: run.page, graceMs: LEAVE_MS });
  if (reason) await stopAuto(reason);
}

export async function stopAuto(reason) {
  if (!run || run.stopping) return;
  const r = run;
  r.stopping = true;
  // a recording the person stopped does not start again for the same meeting
  if (reason === "user" || reason === "auto_off" || reason.startsWith("banner_")) await block(r.id, r.closesAt);
  try { r.port.postMessage({ t: "stopping" }); } catch { /* page gone */ }
  await r.engine.stop(reason);
}

export async function discardAuto() {
  if (!run) return false;
  const r = run;
  r.stopping = true;
  await block(r.id, r.closesAt);
  await r.engine.cancel();
  return true;
}

export const autoRecording = () => !!run;

// ---- the Port the page keeps open while it records ----
export function onConnect(port) {
  if (port.name !== "gp-meet") return false;
  const tabId = port.sender?.tab?.id;
  if (tabId == null) return false;
  ports.set(tabId, port);
  port.onMessage.addListener((m) => void onPortMessage(tabId, m));
  port.onDisconnect.addListener(() => {
    if (ports.get(tabId) === port) ports.delete(tabId);
    if (run?.tabId === tabId && run.port === port) {
      // the tab closed or navigated away: whatever the page still held is lost, what was uploaded is finalized
      run.factory.failAll();
      void stopAuto("tab_closed");
    }
  });
  return true;
}

async function onPortMessage(tabId, m) {
  if (!run || run.tabId !== tabId) return;
  if (m.t === "blob") run.factory.receive(m);
  else if (m.t === "state") {
    run.page = m.snap;
    run.url = m.url ?? run.url;
  } else if (m.t === "url") run.url = m.url;
  else if (m.t === "stop") await stopAuto(m.reason === "user" ? "user" : m.reason);
  else if (m.t === "rec-error") {
    if (m.message === "banner_failed") {
      // never record without the banner
      await note("start_failed", "banner_failed");
      await discardAuto();
    }
  }
}
