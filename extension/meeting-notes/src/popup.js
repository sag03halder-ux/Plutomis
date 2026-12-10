// The popup: pair, accept the notice, pick a booked meeting, Record and Stop. Everything it shows comes from the API or the recorder status.
// It never records on its own: Record needs a chosen booking, the accepted notice, and a click.
import { API_ORIGIN, APP_ORIGIN, ENV_NAME } from "./config.js";
import { createApi, ApiError } from "./core/api.js";
import { CONSENT_NOTICE, describeError, formatBytes, formatElapsed, isMeetingTabUrl, platformLabel, recordability } from "./core/format.js";
import { autoWindow, describeCalendarStatus, meetingId, pruneSkipped } from "./core/auto.js";
import { createToolsApi } from "./core/tools-api.js";
import { deviceLabel, pairWithCode } from "./core/pairing.js";
import { mountTools } from "./tools-view.js";

const view = document.getElementById("view");
const whereEl = document.getElementById("where");
const STATUS_KEY = "gp_recording_status";
const AUTO_KEY = "gp_auto";
const LAST_KEY = "gp_auto_last";

const store = {
  get: async () => (await chrome.storage.local.get(["gp_device", "gp_mic_allowed"])),
  setDevice: (d) => chrome.storage.local.set({ gp_device: d }),
  clearDevice: () => chrome.storage.local.remove("gp_device"),
};
const api = createApi({ origin: API_ORIGIN, getToken: async () => (await store.get()).gp_device?.token ?? null });
const toolsApi = createToolsApi({ origin: API_ORIGIN, getToken: async () => (await store.get()).gp_device?.token ?? null });

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const send = (msg) => chrome.runtime.sendMessage(msg);
const app = { me: null, meetings: [], calendarStatus: null, auto: { enabled: false, mic: true, skipped: {} }, autoLast: null, selected: null, withMic: false, tab: null, error: null, notice: null, status: null, timer: null };

async function currentTab() {
  // @test-only-start
  // The browser test cannot click the toolbar icon, so it opens this page as a tab and says which call tab it stands for.
  const q = new URLSearchParams(location.search);
  if (q.get("tabUrl")) return { id: 1, url: q.get("tabUrl") };
  // @test-only-end
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

async function recordingStatus() {
  const s = (await chrome.storage.session.get(STATUS_KEY))[STATUS_KEY];
  return s ?? null;
}

async function boot() {
  const { gp_device: device, gp_mic_allowed: micAllowed } = await store.get();
  app.withMic = !!micAllowed && app.withMic;
  app.tab = await currentTab();
  app.status = await recordingStatus();
  whereEl.textContent = device?.workspace?.name ? device.workspace.name : ENV_NAME === "production" ? "" : ENV_NAME;
  if (app.status && ["starting", "recording", "finishing", "done", "error"].includes(app.status.state)) return render();
  if (!device) return render();
  try {
    app.me = await api.me();
    const list = await api.meetings({ calendar: true });
    app.meetings = list.meetings;
    app.calendarStatus = list.calendar_status ?? null;
    const a = (await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY] ?? {};
    app.auto = { enabled: !!a.enabled, mic: a.mic !== false, skipped: pruneSkipped(a.skipped, Date.now()) };
    app.autoLast = (await chrome.storage.session.get(LAST_KEY))[LAST_KEY] ?? null;
    // an owner or admin of a workspace that allows it may also record a call that is not booked in Plutomis
    if (app.me?.other_recordings) app.meetings = [...app.meetings, { booking_id: OTHER_ID, other: true, attendee_name: "This call, not booked in Plutomis" }];
    // nothing is pre-selected: the person says which booked meeting this is
    if (app.selected && !app.meetings.some((m) => meetingId(m) === app.selected)) app.selected = null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      await store.clearDevice();
      app.error = describeError(err);
    } else app.error = describeError(err);
  }
  render();
}

function render() {
  clearInterval(app.timer);
  const st = app.status;
  if (st && st.state !== "idle") return renderRecording(st);
  store.get().then(({ gp_device }) => {
    if (!gp_device) return renderPair();
    if (!app.me) return renderOffline();
    if (!app.me.consent?.accepted) return renderDisclosure();
    renderReady();
  });
}

function errorBox() {
  return app.error ? `<p class="note error" role="alert">${esc(app.error)}</p>` : "";
}

function renderPair() {
  view.innerHTML = `
    <div class="stack">
      <h1>Pair this browser</h1>
      <p class="muted">In Plutomis open <strong>Settings, Meeting notes</strong> and choose <strong>Pair a browser</strong>. Type the code here. It works once and expires after 10 minutes.</p>
      ${errorBox()}
      <label class="stack" style="gap:4px"><span class="small muted">Pairing code</span><input id="code" type="text" inputmode="text" autocomplete="off" maxlength="9" placeholder="ABCD-EFGH" aria-label="Pairing code"></label>
      <div class="row end"><button id="pair" class="primary">Pair</button></div>
    </div>`;
  const input = document.getElementById("code");
  input.focus();
  const go = async () => {
    app.error = null;
    try {
      const res = await pairWithCode(api, input.value, deviceLabel(navigator));
      await store.setDevice({ token: res.device_token, deviceId: res.device_id, workspace: res.workspace, pairedAt: Date.now(), scopes: res.scopes ?? [] });
      whereEl.textContent = res.workspace?.name ?? "";
      await boot();
      await initTools();
    } catch (err) {
      app.error = describeError(err);
      renderPair();
    }
  };
  document.getElementById("pair").addEventListener("click", go);
  input.addEventListener("keydown", (e) => e.key === "Enter" && go());
}

function renderOffline() {
  view.innerHTML = `<div class="stack">${errorBox() || '<p class="note warn">Loading</p>'}<div class="row end"><button id="retry">Try again</button></div></div>`;
  document.getElementById("retry").addEventListener("click", boot);
}

function renderDisclosure() {
  const d = app.me.disclosure;
  view.innerHTML = `
    <div class="stack" data-testid="disclosure">
      <h1>${esc(d.title)}</h1>
      <ul class="points">${d.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
      ${errorBox()}
      <label><input type="checkbox" id="agree"> <span>${esc(d.accept_label)}</span></label>
      <div class="row end"><button id="accept" class="primary" disabled>Continue</button></div>
    </div>`;
  const agree = document.getElementById("agree");
  const accept = document.getElementById("accept");
  agree.addEventListener("change", () => (accept.disabled = !agree.checked));
  accept.addEventListener("click", async () => {
    try {
      await api.consent(d.version);
      app.me = await api.me();
      app.error = null;
      render();
    } catch (err) {
      app.error = describeError(err);
      renderDisclosure();
    }
  });
}

const OTHER_ID = "__other__";
const timeRange = (m) => m.other ? "" : `${new Date(m.starts_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} to ${new Date(m.ends_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "Record my calendar meetings automatically": the browser-level opt-in, why it may not be available, and the meetings it would record. */
function autoSection() {
  const allowed = !!app.me?.auto_record?.allowed;
  const upcoming = app.meetings.filter((m) => m.meeting_key?.startsWith("meet:") && (m.booking_id || m.kind === "calendar") && Date.now() <= autoWindow(m).closes);
  const status = app.calendarStatus && app.calendarStatus !== "ok" ? describeCalendarStatus(app.calendarStatus) : null;
  const last = app.autoLast;
  const lastNote = last?.reason === "start_failed" && Date.now() - last.at < 30 * 60_000 ? `<p class="note error" role="alert">Automatic recording could not start: ${esc(describeError({ code: last.error }))}</p>` : last?.reason === "audio_blocked" && Date.now() - last.at < 30 * 60_000 ? `<p class="note warn">The browser blocked the audio of the call, so nothing was recorded. Click anywhere on the Meet page and it will try again.</p>` : "";
  const rows = upcoming.map((m) => {
    const id = meetingId(m);
    const skipped = !!app.auto.skipped[id];
    return `<div class="autorow ${skipped ? "disabled" : ""}" data-id="${esc(id)}"><span><span class="who">${esc(m.attendee_name ?? m.title)}</span><br><span class="when">${esc(timeOf(m.starts_at))} to ${esc(timeOf(m.ends_at))}${m.booking_id ? " · booked" : ""}${skipped ? " · skipped" : ""}</span></span><button type="button" class="skip small" data-skip="${esc(id)}">${skipped ? "Undo skip" : "Skip"}</button></div>`;
  }).join("");
  return `<div class="stack auto" data-testid="auto-section">
      <h2>Record my calendar meetings automatically</h2>
      ${allowed ? `<label><input type="checkbox" id="auto-toggle" ${app.auto.enabled ? "checked" : ""}> <span>Start recording by itself when I am in a Google Meet call that matches one of my meetings</span></label>` : `<p class="note warn" data-testid="auto-unavailable">${esc(describeCalendarStatus("off").text)} An owner or admin can switch it on in Plutomis, Settings, Meeting notes.</p>`}
      ${allowed && status ? `<p class="note warn" data-testid="calendar-status">${esc(status.text)}</p>` : ""}
      ${allowed && app.auto.enabled ? `<label><input type="checkbox" id="auto-mic" ${app.auto.mic ? "checked" : ""}> <span>Also record my own voice, as "You"</span></label>` : ""}
      ${allowed && app.auto.enabled ? `<p class="small muted">It records only from 2 minutes before the meeting starts to 15 minutes after it ends, and only after you have joined the call. A red banner with a Stop button stays on the Meet page the whole time. Tell the others on the call that you are recording.</p>` : ""}
      ${allowed && app.auto.enabled ? (rows ? `<div class="autorows" aria-label="Meetings it would record">${rows}</div>` : `<p class="small muted" data-testid="auto-empty">No meetings to record in the next few hours.</p>`) : ""}
      ${allowed && app.auto.enabled ? lastNote : ""}
    </div>`;
}

function wireAuto() {
  const save = async (patch) => {
    const cur = (await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY] ?? {};
    await chrome.storage.local.set({ [AUTO_KEY]: { ...cur, ...patch } });
    app.auto = { ...app.auto, ...patch };
    renderReady();
  };
  document.getElementById("auto-toggle")?.addEventListener("change", (e) => save({ enabled: e.target.checked }));
  document.getElementById("auto-mic")?.addEventListener("change", (e) => save({ mic: e.target.checked }));
  view.querySelectorAll("[data-skip]").forEach((b) =>
    b.addEventListener("click", () => {
      const id = b.dataset.skip;
      const m = app.meetings.find((x) => meetingId(x) === id);
      const skipped = { ...app.auto.skipped };
      if (skipped[id]) delete skipped[id];
      else skipped[id] = m ? autoWindow(m).closes : Date.now() + 4 * 3600_000;
      void save({ skipped });
    }),
  );
}

function renderReady() {
  const tabUrl = app.tab?.url ?? "";
  const onCall = isMeetingTabUrl(tabUrl);
  const chosen = app.meetings.find((m) => meetingId(m) === app.selected) ?? null;
  const check = recordability(chosen, tabUrl);
  const items = app.meetings.length
    ? app.meetings.map((m) => {
        const r = recordability(m, tabUrl);
        const usable = r.code !== "too_early" && r.code !== "too_late" && r.code !== "closed";
        return `<label class="meeting ${meetingId(m) === app.selected ? "selected" : ""} ${usable ? "" : "disabled"}">
          <input type="radio" name="meeting" value="${esc(meetingId(m))}" ${meetingId(m) === app.selected ? "checked" : ""} ${usable ? "" : "disabled"}>
          <span><span class="who">${esc(m.attendee_name ?? m.title)}</span><br><span class="when">${m.other ? "Recorded without a booking" : m.kind === "calendar" ? "From your calendar · " + esc(timeRange(m)) : esc(timeRange(m))}${usable ? "" : ` · ${esc(r.reason)}`}</span></span></label>`;
      }).join("")
    : `<p class="empty">No meetings around now. ${app.me?.other_recordings ? "" : "Only meetings booked in Plutomis can be recorded. An admin can allow other calls in Settings, Meeting notes."}</p>`;
  view.innerHTML = `
    <div class="stack">
      ${autoSection()}
      <div class="stack"><h2>Which meeting is this?</h2><div class="meetings" role="radiogroup" aria-label="Meetings">${items}</div></div>
      <p class="note ${onCall ? "" : "warn"}">${onCall ? `This tab: ${esc(platformLabel(tabUrl))} call.` : "Open your Google Meet or Zoom call in this tab, then open this popup again."}</p>
      <label><input type="checkbox" id="mic" ${app.withMic ? "checked" : ""}> <span>Also record my microphone, as "You"<br><button class="link small" id="allow-mic" type="button">Allow the microphone first</button></span></label>
      ${errorBox()}
      ${chosen && !check.ok ? `<p class="note warn">${esc(check.reason)}</p>` : ""}
      <div class="row"><button id="copy" type="button">Copy notice for the chat</button><span class="muted small" id="copied" role="status"></span></div>
      <div class="row end"><button id="unpair" class="link small" type="button">Unpair</button><button id="record" class="primary" ${check.ok ? "" : "disabled"}>Record</button></div>
    </div>`;
  wireAuto();
  view.querySelectorAll('input[name="meeting"]').forEach((el) => el.addEventListener("change", () => ((app.selected = el.value), renderReady())));
  document.getElementById("mic").addEventListener("change", (e) => (app.withMic = e.target.checked));
  document.getElementById("allow-mic").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") }));
  document.getElementById("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(CONSENT_NOTICE);
      document.getElementById("copied").textContent = "Copied. Paste it in the meeting chat.";
    } catch {
      document.getElementById("copied").textContent = "Could not copy.";
    }
  });
  document.getElementById("unpair").addEventListener("click", async () => {
    // the token stops working on the server too (only when the workspace's server has the extension tools on; otherwise it is just forgotten here)
    await toolsApi.forgetDevice().catch(() => {});
    await store.clearDevice();
    hideTools();
    app.me = null;
    app.meetings = [];
    render();
  });
  document.getElementById("record").addEventListener("click", startRecording);
}

async function startRecording() {
  app.error = null;
  const chosen = app.meetings.find((m) => meetingId(m) === app.selected);
  const check = recordability(chosen, app.tab?.url);
  if (!check.ok || !app.tab?.id) return renderReady();
  const { gp_device: device } = await store.get();
  try {
    // this click is the user gesture that lets the extension capture THIS tab; nothing else can start a capture
    let streamId = null;
    // @prod-only-start
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: app.tab.id });
    // @prod-only-end
    // @test-only-start
    streamId = "test-tone"; // a real tab capture needs the person's click on the toolbar icon, which an automated test cannot make
    // @test-only-end
    const res = await send({ type: "start", token: device.token, bookingId: chosen.other ? null : chosen.booking_id ?? null, calendarEventRef: chosen.kind === "calendar" ? chosen.event_ref : undefined, otherRecording: !!chosen.other, meetingUrl: app.tab.url, streamId, withMic: app.withMic, chunkMs: Number(new URLSearchParams(location.search).get("chunkMs")) || undefined });
    if (!res?.ok) throw Object.assign(new Error(res?.error?.message), { code: res?.error?.code });
    app.notice = res.micWarning ?? null;
    app.status = await recordingStatus();
    render();
  } catch (err) {
    app.error = describeError(err);
    renderReady();
  }
}

function renderRecording(st) {
  const meeting = app.meetings.find((m) => meetingId(m) === app.selected);
  const auto = st.mode === "auto";
  const live = st.state === "recording";
  const finishing = st.state === "finishing" || st.state === "starting";
  const done = st.state === "done";
  const failed = st.state === "error";
  const total = st.uploaded + st.pending;
  const pct = total ? Math.round((st.uploaded / total) * 100) : 0;
  view.innerHTML = `
    <div class="stack" data-testid="recording-${esc(st.state)}">
      ${live ? `<div class="rec"><span class="dot" aria-hidden="true"></span> Recording <span class="time" id="elapsed">${formatElapsed(st.elapsedMs)}</span></div>` : ""}
      ${live && auto ? `<p class="note" data-testid="auto-note">Plutomis started this recording by itself because this call matches a meeting on your calendar. A red banner on the Meet page shows it. Stop it here or on the banner.</p>` : ""}
      ${finishing ? `<p class="rec">Finishing the upload</p>` : ""}
      ${done ? `<p class="note ok" role="status">Uploaded. The transcript and summary will appear on the meeting in Plutomis in a few minutes.</p>` : ""}
      ${failed ? `<p class="note error" role="alert">${esc(describeError(st.error))}</p>` : ""}
      ${app.notice ? `<p class="note warn">${esc(app.notice)}</p>` : ""}
      ${meeting ? `<p class="muted small">Meeting with ${esc(meeting.attendee_name)}</p>` : ""}
      ${!done ? `<div class="stack" style="gap:4px"><div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
        <p class="muted small">Uploaded ${st.uploaded} part${st.uploaded === 1 ? "" : "s"}${st.pending ? `, ${st.pending} waiting` : ""} (${esc(formatBytes(st.bytesUploaded))})${st.retrying ? ` · retrying, ${esc(describeError({ code: st.retrying.code }))}` : ""}</p></div>` : ""}
      <div class="row end">
        ${live ? `<button id="cancel" class="link small">Discard</button><button id="stop" class="danger">Stop</button>` : ""}
        ${done || failed ? `<button id="open">Open Plutomis</button><button id="dismiss" class="primary">Done</button>` : ""}
      </div>
    </div>`;
  document.getElementById("stop")?.addEventListener("click", async () => {
    await send({ type: "stop" });
    app.status = await recordingStatus();
    render();
  });
  document.getElementById("cancel")?.addEventListener("click", async () => {
    if (!confirm("Discard this recording? Nothing will be kept.")) return;
    await send({ type: "cancel" });
    await send({ type: "dismiss" });
    app.status = null;
    boot();
  });
  document.getElementById("open")?.addEventListener("click", () => chrome.tabs.create({ url: `${APP_ORIGIN}/meeting-notes` }));
  document.getElementById("dismiss")?.addEventListener("click", async () => {
    await send({ type: "dismiss" });
    app.status = null;
    app.notice = null;
    boot();
  });
  if (live) app.timer = setInterval(() => (document.getElementById("elapsed").textContent = formatElapsed(Date.now() - st.startedAt)), 1000);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes[STATUS_KEY]) {
    app.status = changes[STATUS_KEY].newValue ?? null;
    render();
  }
});

// ---- the LinkedIn and task tools: a second tab in the popup, only when this workspace's server has them on --------------------------
const seg = document.getElementById("seg");
const toolsRoot = document.getElementById("tools");
let toolsView = null;

function showSection(which) {
  const tools = which === "tools";
  document.getElementById("seg-tools").setAttribute("aria-selected", String(tools));
  document.getElementById("seg-meetings").setAttribute("aria-selected", String(!tools));
  toolsRoot.hidden = !tools;
  view.hidden = tools;
  if (tools && !toolsView) {
    toolsView = mountTools(toolsRoot, { mode: "popup", getTab: currentTab });
    void toolsView.load();
  }
}
function hideTools() {
  seg.hidden = true;
  showSection("meetings");
}
document.getElementById("seg-tools").addEventListener("click", () => showSection("tools"));
document.getElementById("seg-meetings").addEventListener("click", () => showSection("meetings"));

async function initTools() {
  const { gp_device: device } = await store.get();
  if (!device) return hideTools();
  try {
    await toolsApi.features();
  } catch (err) {
    // 404: the tools are off for this workspace, the popup stays what it was. 403: paired before, the tab offers to pair again.
    if (!(err instanceof ApiError && err.status === 403)) return hideTools();
  }
  seg.hidden = false;
  const tab = await currentTab();
  const recording = app.status && ["starting", "recording", "finishing"].includes(app.status.state);
  showSection(recording || isMeetingTabUrl(tab?.url ?? "") ? "meetings" : "tools");
}

boot().then(initTools, initTools);
