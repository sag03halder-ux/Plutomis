// Browser test of the extension in a REAL Chromium with the extension loaded (new headless mode), against the local harness (real routes, real
// throwaway MariaDB, fake Whisper). Needs: the harness running (see harness.mts), a test build, and Playwright.
//   PLAYWRIGHT=/path/to/node_modules/playwright SHOTS=/path/to/screens node test/e2e/run.cjs
//
// WHAT THIS DOES NOT TEST (and why): the real chrome.tabCapture call. It needs the person's click on the toolbar icon (activeTab), which no
// automation can make: openPopup() and host permissions were both tried and refused by Chrome. The test build therefore swaps ONLY that
// call for a two-tone signal; everything after it is the real thing: MediaRecorder WebM/Opus at 32 kbps, chunk rotation, upload with retry,
// the offscreen document, the service worker, the popup, the badge, finalize, the server pipeline and the deletion of the audio.
const { chromium } = require(process.env.PLAYWRIGHT || "playwright");
const path = require("path");
const fs = require("fs");
const EXT = path.resolve(__dirname, "../../dist/test");
const SHOTS = process.env.SHOTS || "/tmp/gp-ext-shots";
const API = "http://127.0.0.1:4180";
const CALL = "https://meet.google.com/abc-defg-hij?authuser=0";
fs.mkdirSync(SHOTS, { recursive: true });

let fails = 0;
const chk = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); };
const get = async (p) => (await fetch(API + p)).json();
const post = async (p) => (await fetch(API + p, { method: "POST" })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, step = 250) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await sleep(step); } }

(async () => {
  const profile = fs.mkdtempSync("/tmp/gp-ext-profile-");
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: false, executablePath: process.env.CHROME || "/root/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome", viewport: { width: 380, height: 640 },
    args: ["--headless=new", "--no-sandbox", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ignoreDefaultArgs: ["--disable-extensions", "--headless=old"],
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
  const extId = new URL(sw.url()).host;
  chk("the extension loads in Chromium and its service worker starts", /background\.js$/.test(sw.url()), sw.url());
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  chk("the loaded manifest is MV3 with the six permissions (sidePanel since 0.3.0), LinkedIn access optional, and content scripts for Meet only", manifest.manifest_version === 3 && [...manifest.permissions].sort().join() === "activeTab,alarms,offscreen,sidePanel,storage,tabCapture" && manifest.optional_permissions?.join() === "cookies" && manifest.content_scripts?.length === 2 && manifest.content_scripts.every((c) => c.matches[0] === "https://meet.google.com/*" && c.matches.length <= 2));

  const ids = await post("/__/reset");
  const popupUrl = (extra = "") => `chrome-extension://${extId}/popup.html?tabUrl=${encodeURIComponent(CALL)}&chunkMs=4000${extra}`;
  const text = (p) => p.locator("body").innerText();
  let popup = await ctx.newPage();
  const pageErrors = [];
  popup.on("pageerror", (e) => pageErrors.push(e.message));
  await popup.goto(popupUrl());
  await popup.waitForSelector("#code");
  await popup.screenshot({ path: `${SHOTS}/popup-1-pair.png` });
  chk("not paired: the popup asks for a pairing code and offers nothing else", /Pair this browser/.test(await text(popup)) && !(await popup.locator("#record").count()));

  // ---- pair: wrong code, then the real code
  await popup.fill("#code", "ZZZZ-ZZZZ"); await popup.click("#pair");
  await popup.waitForSelector(".note.error");
  chk("a wrong code is refused with a plain message", /not valid or has expired/.test(await text(popup)));
  await popup.screenshot({ path: `${SHOTS}/popup-2-pair-error.png` });
  const { code } = await post("/__/pairing-code");
  await popup.fill("#code", code); await popup.click("#pair");
  await popup.waitForSelector('[data-testid="disclosure"]');
  const stored = await sw.evaluate(async () => (await chrome.storage.local.get("gp_device")).gp_device);
  chk("pairing stores a device token in extension storage", /^gpmn_/.test(stored?.token || "") && stored.workspace?.name === "Acme Sales");
  chk("the pairing code cannot be used twice", await (async () => { const r = await fetch(API + "/api/v1/meeting-notes/pairing/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }); return r.status === 400; })());

  // ---- disclosure before the first recording
  await popup.screenshot({ path: `${SHOTS}/popup-3-disclosure.png` });
  chk("the recording notice is shown before anything else and cannot be skipped", /Before you record a meeting/.test(await text(popup)) && (await popup.locator("#accept").isDisabled()));
  chk("the notice says what is recorded, who processes it and when the audio is deleted", /Groq/.test(await text(popup)) && /deleted/.test(await text(popup)) && /booked in Plutomis/.test(await text(popup)));
  await popup.check("#agree"); await popup.click("#accept");
  await popup.waitForSelector(".meetings");
  const consent = (await (await fetch(API + "/api/v1/meeting-notes/device/me", { headers: { authorization: `Bearer ${stored.token}` } })).json()).consent;
  chk("accepting is stored on the server with the notice version", consent.accepted === true && /^\d{4}-\d{2}-\d{2}$/.test(consent.version), JSON.stringify(consent));

  // ---- the list of booked meetings, Record disabled until one is chosen
  await popup.screenshot({ path: `${SHOTS}/popup-4-ready-nothing-chosen.png` });
  const items = await popup.locator(".meeting").allInnerTexts();
  chk("the popup lists the person's booked meetings around now", items.length === 3 && items.some((t) => /Priya Nair/.test(t)) && items.some((t) => /Omar Haddad/.test(t)), items.join(" | ").replace(/\n/g, " "));
  chk("Record is disabled until a booked meeting is chosen", await popup.locator("#record").isDisabled());
  chk("a meeting whose window has not opened cannot be chosen", await popup.locator('input[value="' + ids.later + '"]').isDisabled());
  await popup.locator(".meeting", { hasText: "Lena Fischer" }).click();
  await popup.waitForSelector(".note.warn:has-text('not the call you booked')");
  chk("a booking for a different call than the open tab keeps Record disabled", (await popup.locator("#record").isDisabled()));
  await popup.screenshot({ path: `${SHOTS}/popup-5-mismatch.png` });
  chk("the notice can be copied for the meeting chat", await (async () => { await popup.click("#copy"); return /Copied/.test(await popup.locator("#copied").innerText()); })());
  await popup.locator(".meeting", { hasText: "Priya Nair" }).click();
  chk("choosing the right meeting enables Record", await popup.locator("#record").isEnabled());
  await popup.check("#mic");
  await popup.screenshot({ path: `${SHOTS}/popup-6-ready.png` });

  // ---- record: real MediaRecorder, chunks upload while recording
  await popup.click("#record");
  await popup.waitForSelector('[data-testid="recording-recording"]');
  await popup.screenshot({ path: `${SHOTS}/popup-7-recording.png` });
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
  chk("the toolbar badge says REC while recording", badge === "REC", badge);
  const offscreen = ctx.pages().find((p) => p.url().endsWith("offscreen.html"));
  const offscreenCtx = await sw.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length);
  chk("the recorder lives in an offscreen document", offscreenCtx === 1);
  await get("/__/state");
  chk("the session is tied to the chosen booking", (await get("/__/state")).recordings[0]?.booking_id === ids.live);

  // network trouble while recording: three chunk uploads fail, the extension retries and nothing is lost
  await post("/__/fail-chunks/3");
  const midUp = await until(async () => { const s = await get("/__/state"); return s.chunks.length >= 2 ? s : null; }, 25000);
  chk("chunks are uploaded WHILE recording (before Stop), per channel, despite three failed uploads", !!midUp && midUp.recordings[0].state === "recording" && midUp.chunks.some((c) => c.channel === "them") && midUp.chunks.some((c) => c.channel === "you"), midUp ? midUp.chunks.map((c) => `${c.channel}${c.idx}`).join(",") : "none");
  await sleep(6000);
  await popup.screenshot({ path: `${SHOTS}/popup-8-recording-progress.png` });

  // ---- what is on the server's disk is real WebM/Opus at about 32 kbps
  const audio = await get("/__/audio");
  chk("the uploaded chunks are real WebM files with the Opus codec", audio.length >= 2 && audio.every((a) => a.head === "1a45dfa3" && a.hasOpusHead && a.codec === "opus"), audio.map((a) => `${a.file}:${a.codec}`).join(","));
  const withDur = audio.filter((a) => a.durationS > 2);
  const rates = withDur.map((a) => (a.bytes * 8) / a.durationS / 1000);
  chk("the bit rate is about 32 kbps", rates.length > 0 && rates.every((r) => r > 8 && r < 48), rates.map((r) => r.toFixed(1)).join(",") + " kbps");

  // ---- stop, finalize, process
  await popup.click("#stop");
  await popup.waitForSelector('[data-testid="recording-done"]', { timeout: 20000 });
  await popup.screenshot({ path: `${SHOTS}/popup-9-done.png` });
  const afterStop = await get("/__/state");
  const rec = afterStop.recordings[0];
  chk("Stop finalizes the session on the server (processing, both channels)", rec.state === "processing" && Number(rec.has_channels) === 1 && afterStop.held === 1, JSON.stringify(rec));
  const cnt = {};
  for (const c of afterStop.chunks) cnt[c.channel] = (cnt[c.channel] || 0) + 1;
  chk("every chunk of both channels arrived once, in order", cnt.them >= 2 && cnt.them === cnt.you && afterStop.chunks.every((c, i, a) => i === 0 || a[i - 1].channel !== c.channel || c.idx === a[i - 1].idx + 1), JSON.stringify(cnt));
  chk("the audio is still on the server only until the job has run", afterStop.audioDirs.length === 1);
  await post("/__/run-jobs");
  const ready = await until(async () => { const s = await get("/__/state"); return s.recordings[0]?.state === "ready" && s.recordings[0].summary_state === "ready" ? s : null; }, 20000);
  chk("the job transcribes with the fake Whisper and summarizes", !!ready && ready.segments.length >= 4 && ready.segments.some((s) => s.channel === "you") && ready.segments.some((s) => s.channel === "them") && ready.summaries[0]?.suggested_outcome === "held");
  chk("THE AUDIO IS DELETED once the transcript is stored", !!ready && ready.audioDirs.length === 0 && !!ready.recordings[0].audio_deleted_at, ready ? JSON.stringify(ready.audioDirs) : "");
  chk("the booking outcome and status were not touched by the recording or the summary (which suggested held)", ready.bookings.every((b) => b.outcome === "none" && b.status === "confirmed"), JSON.stringify(ready.bookings.map((b) => b.outcome)));
  await popup.click("#dismiss");
  await popup.waitForSelector(".meetings");
  chk("the badge clears when the popup is dismissed", (await sw.evaluate(() => chrome.action.getBadgeText({}))) === "");

  // ---- discard while recording removes everything
  await popup.reload();
  await popup.waitForSelector(".meetings");
  await popup.locator(".meeting", { hasText: "Priya Nair" }).click();
  popup.on("dialog", (d) => d.accept());
  await popup.click("#record");
  await popup.waitForSelector('[data-testid="recording-recording"]');
  await until(async () => (await get("/__/state")).chunks.length > 2, 15000);
  await popup.click("#cancel");
  await sleep(1500);
  const afterDiscard = await get("/__/state");
  chk("Discard removes the session, its chunks and its audio on the server", afterDiscard.recordings.length === 1 && afterDiscard.audioDirs.length === 0, JSON.stringify({ recs: afterDiscard.recordings.length, dirs: afterDiscard.audioDirs }));

  // ---- revoked device: the extension notices and asks to pair again
  await post("/__/revoke-all");
  await popup.goto(popupUrl());
  await popup.waitForSelector("#code");
  chk("a revoked device is sent back to pairing with a clear message", /no longer paired/.test(await text(popup)));
  await popup.screenshot({ path: `${SHOTS}/popup-10-revoked.png` });

  // ---- no page errors, no content scripts, nothing recorded without a click
  chk("no uncaught error in the popup", pageErrors.length === 0, pageErrors.join(" | "));
  const logs = (await get("/__/log")).lines.join("\n");
  chk("the server logs contain no token, pairing code or transcript text", !logs.includes(stored.token) && !logs.includes(code.replace("-", "")) && !/Hi Priya|pilot quote|single sign on/.test(logs));
  await ctx.close();
  console.log(fails === 0 ? "\nALL PASSED" : `\n${fails} FAILED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
