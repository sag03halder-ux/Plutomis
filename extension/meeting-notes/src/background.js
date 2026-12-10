// Service worker. It keeps the offscreen document (which records a tab the person clicked the extension on) alive while that recording runs,
// mirrors the recording status into chrome.storage.session for the popup, and shows the recording badge on the toolbar icon.
// A recording starts in exactly two ways: a message from the popup (a person's click), or the automatic mode in auto-controller.js, which the
// person switched on in this browser, the workspace owner allows, and which only ever records a Google Meet call that matches one of their meetings.
import { API_ORIGIN } from "./config.js";
import { initLinkedInController } from "./linkedin-controller.js";
import { autoRecording, discardAuto, initAutoController, onAlarm, onAutoSettingsChanged, onConnect, onPageMessage, onTabRemoved, stopAuto } from "./auto-controller.js";

const OFFSCREEN_URL = "offscreen.html";
const STATUS_KEY = "gp_recording_status";

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA"],
    justification: "Record the audio of the booked meeting tab the person chose, and upload it to Plutomis.",
  });
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

function paintBadge(status) {
  const state = status?.state;
  if (state === "recording") {
    chrome.action.setBadgeText({ text: "REC" });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    chrome.action.setTitle({ title: "Plutomis is recording this meeting. Click to stop." });
  } else if (state === "finishing" || state === "starting") {
    chrome.action.setBadgeText({ text: "..." });
    chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    chrome.action.setTitle({ title: "Plutomis is finishing the upload." });
  } else if (state === "error") {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    chrome.action.setTitle({ title: "Plutomis meeting notes: something needs your attention." });
  } else {
    chrome.action.setBadgeText({ text: "" });
    chrome.action.setTitle({ title: "Plutomis" });
  }
}

initAutoController({ paintBadge });
// LinkedIn tools: the reconnect check (it does nothing until the person paired the browser for the tools and allowed linkedin.com)
initLinkedInController();

chrome.runtime.onConnect.addListener((port) => void onConnect(port));
chrome.alarms.onAlarm.addListener((alarm) => void onAlarm(alarm));
chrome.tabs.onRemoved.addListener((tabId) => void onTabRemoved(tabId));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.gp_auto) void onAutoSettingsChanged();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // a report from the Meet page script (the address of the call and how many audio tracks it has)
  if (msg?.t === "page") {
    void onPageMessage(msg, sender);
    return false;
  }
  (async () => {
    if (msg?.target === "offscreen") return; // addressed to the offscreen document
    if (msg?.type === "status") {
      // from the offscreen document
      await chrome.storage.session.set({ [STATUS_KEY]: msg.status });
      paintBadge(msg.status);
      if (msg.status.state === "done" || (msg.status.state === "idle" && msg.status.sessionId == null)) setTimeout(closeOffscreen, 5000);
      return;
    }
    if (msg?.type === "start") {
      const { token, bookingId, otherRecording, calendarEventRef, meetingUrl, streamId, withMic, chunkMs } = msg;
      if (autoRecording()) return sendResponse({ ok: false, error: { code: "busy", message: "An automatic recording is running." } });
      await ensureOffscreen();
      const res = await chrome.runtime.sendMessage({ target: "offscreen", type: "start", origin: API_ORIGIN, token, bookingId, otherRecording, calendarEventRef, meetingUrl, streamId, withMic, chunkMs });
      sendResponse(res ?? { ok: false, error: { code: "no_recorder", message: "The recorder did not start." } });
      return;
    }
    if ((msg?.type === "stop" || msg?.type === "cancel") && autoRecording()) {
      // the recording the extension started by itself: the same Stop and Discard as for one the person started
      if (msg.type === "stop") await stopAuto("user");
      else await discardAuto();
      return sendResponse({ ok: true });
    }
    if (msg?.type === "stop" || msg?.type === "cancel") {
      const res = await chrome.runtime.sendMessage({ target: "offscreen", type: msg.type });
      sendResponse(res ?? { ok: true });
      return;
    }
    if (msg?.type === "dismiss") {
      await chrome.storage.session.remove(STATUS_KEY);
      paintBadge(null);
      await closeOffscreen();
      sendResponse({ ok: true });
    }
  })().catch((err) => sendResponse({ ok: false, error: { code: "background_error", message: String(err?.message ?? err) } }));
  return true; // answered asynchronously
});

// A restarted browser has no recording: clear anything stale.
chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.session.remove(STATUS_KEY);
  paintBadge(null);
});
chrome.runtime.onInstalled.addListener(() => paintBadge(null));
chrome.runtime.onStartup.addListener(() => void onAutoSettingsChanged());
