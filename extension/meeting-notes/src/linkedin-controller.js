// Service worker part of the LinkedIn tools: notices when the person's LinkedIn account in Plutomis was signed out, and then, the next
// time they are on linkedin.com and signed in, either tells them (badge, panel) or, if THEY switched on "Reconnect by itself", reconnects
// that SAME account once. It sees LinkedIn tab addresses only because the person granted the optional linkedin.com permission; it never
// injects a script, clicks, types or scrolls, and it never sends a LinkedIn request itself (Plutomis does that through Unipile).
import { API_ORIGIN } from "./config.js";
import { createToolsApi } from "./core/tools-api.js";
import { CONNECT_PERMISSION, hasPermission, isNewLinkedInSession, isSignedInToLinkedIn, withLinkedInSession } from "./core/session.js";
import { autoReconnectDecision, shouldCheckNow } from "./core/tools-state.js";

const CHECK_KEY = "gp_li_check_at"; // session storage: when the last check ran
const ATTEMPTS_KEY = "gp_li_attempts"; // local storage: { [accountId]: when it was last reconnected by itself }
const NOTICE_KEY = "gp_li_notice"; // local storage: what the panel and popup show about it
let running = false;

const tools = createToolsApi({ origin: API_ORIGIN, getToken: async () => (await chrome.storage.local.get("gp_device")).gp_device?.token ?? null });

async function recordingActive() {
  const s = (await chrome.storage.session.get("gp_recording_status")).gp_recording_status;
  return !!s && ["starting", "recording", "finishing", "error"].includes(s.state);
}

async function setBadge(notice) {
  if (await recordingActive()) return; // the recording badge always wins
  if (notice?.kind === "needs_reconnect" || notice?.kind === "failed") {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    chrome.action.setTitle({ title: `Plutomis: ${notice.text}` });
  } else {
    chrome.action.setBadgeText({ text: "" });
    chrome.action.setTitle({ title: "Plutomis" });
  }
}

/** One check: which of the person's accounts need a reconnect, and what to do about it. Never throws. */
export async function checkLinkedIn({ url, force = false, now = Date.now() } = {}) {
  if (running) return { skipped: "running" };
  const last = (await chrome.storage.session.get(CHECK_KEY))[CHECK_KEY] ?? 0;
  if (!shouldCheckNow({ now, lastCheckAt: last, url, force })) return { skipped: "throttled" };
  const { gp_device: device } = await chrome.storage.local.get("gp_device");
  if (!device?.token) return { skipped: "unpaired" };
  running = true;
  try {
    await chrome.storage.session.set({ [CHECK_KEY]: now });
    let accounts;
    try {
      accounts = (await tools.linkedinAccounts()).accounts;
    } catch {
      return { skipped: "unavailable" }; // tools off (404), paired before (403), offline: nothing to say
    }
    const settings = (await chrome.storage.local.get("gp_tools")).gp_tools ?? {};
    const hasCookiePermission = await hasPermission(chrome.permissions, CONNECT_PERMISSION);
    const signedIn = hasCookiePermission && chrome.cookies ? await isSignedInToLinkedIn(chrome.cookies) : false;
    const attempts = (await chrome.storage.local.get(ATTEMPTS_KEY))[ATTEMPTS_KEY] ?? {};
    const d = autoReconnectDecision({ autoReconnect: !!settings.autoReconnect, hasCookiePermission, signedIn, accounts, attempts, now });
    let notice = null;
    if (d.action === "notify") notice = { kind: "needs_reconnect", accountId: d.account.id, text: `${d.account.name} needs to reconnect to LinkedIn. Open the extension to reconnect.`, at: now };
    if (d.action === "reconnect") {
      await chrome.storage.local.set({ [ATTEMPTS_KEY]: { ...attempts, [d.account.id]: now } });
      try {
        const out = await withLinkedInSession(chrome.cookies, (s) => tools.connectLinkedIn({ ...s, userAgent: navigator.userAgent, accountId: d.account.id }));
        if (!out.signedIn) notice = { kind: "needs_reconnect", accountId: d.account.id, text: `${d.account.name} needs to reconnect to LinkedIn.`, at: now };
        else if (out.result.result === "checkpoint") notice = { kind: "failed", accountId: d.account.id, text: `LinkedIn asked for an extra check to reconnect ${d.account.name}. Open the extension to finish.`, at: now };
        else notice = { kind: "reconnected", accountId: d.account.id, text: `${d.account.name} was reconnected by itself.`, at: now };
      } catch (err) {
        notice = { kind: "failed", accountId: d.account.id, text: `Reconnecting ${d.account.name} did not work: ${err?.message ?? "error"}`, at: now };
      }
    }
    await chrome.storage.local.set({ [NOTICE_KEY]: notice });
    await setBadge(notice);
    return { decision: d.action, notice };
  } finally {
    running = false;
  }
}

function onTabUpdated(_tabId, info, tab) {
  // tab.url is only there for linkedin.com tabs, and only after the person granted that permission
  if (info.status === "complete" && tab?.url) void checkLinkedIn({ url: tab.url });
}

function onCookieChanged(change) {
  // a NEW LinkedIn session in this browser (the person just signed in): check at once instead of waiting 30 minutes
  if (!isNewLinkedInSession(change)) return;
  void checkLinkedIn({ url: "https://www.linkedin.com/", force: true });
}

let cookieListening = false;
async function listenToCookies() {
  if (cookieListening || !chrome.cookies?.onChanged) return;
  if (!(await hasPermission(chrome.permissions, CONNECT_PERMISSION))) return;
  chrome.cookies.onChanged.addListener(onCookieChanged);
  cookieListening = true;
}

export function initLinkedInController() {
  chrome.tabs.onUpdated.addListener(onTabUpdated);
  chrome.permissions.onAdded.addListener(() => void listenToCookies());
  void listenToCookies();
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "linkedin-changed") void chrome.storage.local.set({ [NOTICE_KEY]: null }).then(() => setBadge(null));
    return false;
  });
}
