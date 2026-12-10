// Runs in the extension's isolated world on Google Meet. It
//   - receives the private channel to the page script (meet-main.js) and relays between it and the service worker;
//   - shows the "Plutomis is recording this meeting" banner (a shadow DOM that Meet's styles cannot reach) BEFORE any audio is recorded and
//     for as long as it records, with a Stop button, and STOPS THE RECORDING when the banner is removed, hidden or covered;
//   - reports the address of the call (so the extension can tell when you leave) and counts of the call's audio tracks.
// It does NOT read the page text, chat, captions or participant names. It only adds the banner element to the page.
import { bytesToBase64 } from "../core/base64.js";
import { BannerWatch } from "../core/banner-health.js";

(() => {
  if (window.__gpMeetBridgeInstalled) return;
  Object.defineProperty(window, "__gpMeetBridgeInstalled", { value: true });

  let mainPort = null;
  let swPort = null;
  let snap = { remote_live: 0, remote_total: 0, mic_live: 0, ever_remote: false, ended_since: null, call_started: false };
  let ctxState = "none";
  let banner = null; // { host, bar, timeEl, stopBtn, observer, interval, watch, startedAt }
  let lastUrl = location.href;
  let prepared = null; // resolver waiting for the page's "prepared"

  const safeSend = (msg) => {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
      return undefined; // the extension was reloaded: this page script is stale
    }
  };
  const toMain = (msg) => mainPort?.postMessage(msg);
  const toSw = (msg) => {
    try {
      swPort?.postMessage(msg);
    } catch {
      /* port closed */
    }
  };

  // ---- the private channel to the page script ----
  window.addEventListener(
    "message",
    (ev) => {
      if (ev.source !== window || ev.data?.__gp !== "meet-tap-init" || !ev.ports?.[0] || mainPort) return;
      ev.stopImmediatePropagation(); // the page's own scripts never see this message or the port
      mainPort = ev.ports[0];
      mainPort.onmessage = fromMain;
      toMain({ t: "get-state" });
    },
    true,
  );

  function fromMain(ev) {
    const m = ev.data;
    if (m.t === "state") {
      const was = snap.call_started;
      snap = m.snap;
      ctxState = m.ctx;
      // idle: tell the service worker only when something it cares about changed
      if (!swPort && snap.call_started !== was) report("call");
      else if (swPort && snap.call_started !== was) toSw({ t: "state", url: location.href, snap, ctx: ctxState });
    } else if (m.t === "prepared") {
      prepared?.(m);
      prepared = null;
    } else if (m.t === "blob") {
      toSw({ t: "blob", rid: m.rid, channel: m.channel, b64: m.buf?.byteLength ? bytesToBase64(new Uint8Array(m.buf)) : "" });
    } else if (m.t === "rec-error") {
      toSw({ t: "rec-error", rid: m.rid, message: m.message });
    }
  }

  // ---- reports while no recording runs (a plain message wakes the service worker when it matters) ----
  function report(ev) {
    safeSend({ t: "page", ev, url: location.href, snap });
  }
  report("hello");
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      if (!swPort) report("url");
      else toSw({ t: "url", url: lastUrl });
    }
  }, 1500);

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg?.t === "get-state") {
      respond({ url: location.href, snap, ctx: ctxState });
      return false;
    }
    if (msg?.t === "begin") {
      // the service worker decided to record this call: open the port that carries the recording, and get the page's audio ready
      begin(msg).then(respond);
      return true;
    }
    return false;
  });

  async function begin({ you }) {
    if (!mainPort) return { ok: false, error: "no_page_script" };
    if (swPort) return { ok: true };
    swPort = chrome.runtime.connect({ name: "gp-meet" });
    swPort.onMessage.addListener(fromSw);
    swPort.onDisconnect.addListener(() => {
      // the service worker is gone: nothing is receiving the audio any more
      swPort = null;
      toMain({ t: "abort" });
      removeBanner();
    });
    const ready = new Promise((resolve) => {
      prepared = resolve;
      setTimeout(() => resolve({ ok: false, ctx: "timeout" }), 4000);
    });
    toMain({ t: "prepare", you: you !== false });
    const res = await ready;
    if (!res.ok) {
      toMain({ t: "abort" });
      swPort.disconnect();
      swPort = null;
      return { ok: false, error: "audio_blocked", ctx: res.ctx };
    }
    return { ok: true };
  }

  function fromSw(m) {
    if (m.t === "rec-start") {
      // the banner is on the page BEFORE the first byte of audio is recorded
      if (!banner && !showBanner(m.startedAt ?? Date.now())) {
        toSw({ t: "rec-error", rid: m.rid, message: "banner_failed" });
        return;
      }
      toMain(m);
    } else if (m.t === "rec-stop") toMain(m);
    else if (m.t === "end") {
      toMain({ t: "abort" });
      removeBanner();
      const p = swPort;
      swPort = null;
      try { p?.disconnect(); } catch { /* closed */ }
    } else if (m.t === "stopping") setStopping();
    else if (m.t === "get-state") toSw({ t: "state", url: location.href, snap, ctx: ctxState });
  }

  // keep the service worker informed during a recording (and awake)
  setInterval(() => swPort && toSw({ t: "state", url: location.href, snap, ctx: ctxState }), 5000);

  // ---- the banner ----
  const CSS = `
    :host { all: initial; }
    .bar { box-sizing: border-box; display: flex; align-items: center; gap: 10px; min-width: 260px; max-width: calc(100vw - 24px); padding: 8px 10px 8px 14px; border-radius: 999px; background: #1f1f1f; color: #fff; font: 600 13px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.45); border: 1px solid #dc2626; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: #ef4444; flex: none; animation: pulse 1.4s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: .35; } }
    .text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .time { font-variant-numeric: tabular-nums; opacity: .85; font-weight: 500; }
    button { all: unset; box-sizing: border-box; cursor: pointer; padding: 5px 12px; border-radius: 999px; background: #dc2626; color: #fff; font: 600 12px/1 system-ui, sans-serif; }
    button:hover { background: #b91c1c; }
    button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    button[disabled] { opacity: .6; cursor: default; }`;

  const fmt = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  };

  function showBanner(startedAt) {
    try {
      const host = document.createElement("div");
      host.setAttribute("data-plutomis-recording-banner", "");
      host.style.cssText = "all: initial !important; position: fixed !important; top: 10px !important; left: 50% !important; transform: translateX(-50%) !important; z-index: 2147483647 !important; display: block !important; visibility: visible !important; opacity: 1 !important; pointer-events: auto !important;";
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `<style>${CSS}</style><div class="bar" role="status" aria-live="polite"><span class="dot" aria-hidden="true"></span><span class="text">Plutomis is recording this meeting</span><span class="time">00:00</span><button type="button" id="stop">Stop</button></div>`;
      const bar = root.querySelector(".bar");
      const stopBtn = root.getElementById("stop");
      const timeEl = root.querySelector(".time");
      (document.fullscreenElement && !/^(VIDEO|IMG|CANVAS|IFRAME)$/.test(document.fullscreenElement.tagName) ? document.fullscreenElement : document.documentElement).appendChild(host);
      stopBtn.addEventListener("click", (e) => {
        if (!e.isTrusted) return; // a script on the page cannot press Stop for the person (it could not start a recording either)
        setStopping();
        toSw({ t: "stop", reason: "user" });
      });
      const b = (banner = { host, bar, timeEl, stopBtn, startedAt, watch: new BannerWatch(2), stopping: false });
      b.interval = setInterval(() => {
        timeEl.textContent = fmt(Date.now() - startedAt);
        checkBanner();
      }, 1000);
      b.observer = new MutationObserver(checkBanner);
      b.observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
      document.addEventListener("fullscreenchange", moveForFullscreen);
      return true;
    } catch {
      banner = null;
      return false;
    }
  }

  function moveForFullscreen() {
    if (!banner) return;
    const fs = document.fullscreenElement;
    const target = fs && !/^(VIDEO|IMG|CANVAS|IFRAME)$/.test(fs.tagName) ? fs : document.documentElement;
    if (banner.host.parentNode !== target) target.appendChild(banner.host);
  }

  function setStopping() {
    if (!banner || banner.stopping) return;
    banner.stopping = true;
    banner.stopBtn.disabled = true;
    banner.stopBtn.textContent = "Saving";
  }

  function measure() {
    const b = banner;
    if (!b) return null;
    const hs = getComputedStyle(b.host);
    const bs = getComputedStyle(b.bar);
    const r = b.bar.getBoundingClientRect();
    const hr = b.host.getBoundingClientRect();
    let covered = false;
    try {
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      covered = !!top && top !== b.host && !b.host.contains(top);
    } catch {
      covered = false;
    }
    return {
      connected: b.host.isConnected, display: hs.display, visibility: hs.visibility, opacity: hs.opacity, hostW: hr.width, hostH: hr.height,
      innerW: r.width, innerH: r.height, innerDisplay: bs.display, innerVisibility: bs.visibility, innerOpacity: bs.opacity,
      left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight, covered, hasStop: !b.stopBtn.disabled || b.stopping,
    };
  }

  function checkBanner() {
    if (!banner) return;
    const reason = banner.watch.check(measure());
    if (reason) {
      // the banner was taken away, hidden or covered: stop recording now, keep what was recorded while it was visible
      toMain({ t: "abort" });
      toSw({ t: "stop", reason: `banner_${reason}` });
      removeBanner(true);
    }
  }

  function removeBanner() {
    if (!banner) return;
    clearInterval(banner.interval);
    banner.observer.disconnect();
    document.removeEventListener("fullscreenchange", moveForFullscreen);
    try { banner.host.remove(); } catch { /* gone */ }
    banner = null;
  }
})();
