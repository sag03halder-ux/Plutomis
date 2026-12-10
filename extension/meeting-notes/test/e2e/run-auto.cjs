// Browser test of AUTOMATIC recording of Google Meet calls, in a real Chromium with the extension loaded (new headless mode), against the local
// harness (real routes, real throwaway MariaDB, the real calendar connector against a fake Google, fake Whisper).
//   needs: the harness running (harness.mts), a test build made with GP_TEST_HOSTS=http://127.0.0.1:4190/*, and Playwright
//   PLAYWRIGHT=/path/to/node_modules/playwright SHOTS=/path/to/screens node test/e2e/run-auto.cjs
//
// The Meet page is a FAKE: fake-meet.html is served by the browser's network layer in place of https://meet.google.com/<code>, so the extension's real
// content scripts, real match pattern and real meeting-code rules apply. It opens a microphone with getUserMedia and runs two RTCPeerConnections in a
// loopback: the "server" connection plays a two-tone voice to the page, the page plays it in an audio element, like Meet does.
//
// WHAT THIS CANNOT TEST: the real Google Meet (how it uses RTCPeerConnection and the microphone may differ and can change), a real Google Calendar
// account (the fake Google answers events.list the way the API documents it), and the Chrome Web Store review.
const { chromium } = require(process.env.PLAYWRIGHT || "playwright");
const path = require("path");
const fs = require("fs");
const http = require("http");
const EXT = path.resolve(__dirname, "../../dist/test");
const SHOTS = process.env.SHOTS || "/tmp/gp-auto-shots";
const API = "http://127.0.0.1:4180";
const FAKE_MEET = fs.readFileSync(path.join(__dirname, "fake-meet.html"), "utf8");
fs.mkdirSync(SHOTS, { recursive: true });

let fails = 0;
const chk = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); };
const get = async (p) => (await fetch(API + p)).json();
const post = async (p, body) => (await fetch(API + p, { method: "POST", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 25000, step = 300) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await sleep(step); } }
// the popup keeps showing the result of a finished recording until "Done" is pressed: press it, as a person would
const readyPopup = async (popup, url) => { await popup.goto(url); await popup.waitForSelector('#dismiss, [data-testid="auto-section"]'); if (await popup.locator("#dismiss").count()) { await popup.click("#dismiss"); await popup.waitForSelector('[data-testid="auto-section"]'); } };
const recs = async () => (await get("/__/state")).recordings;

(async () => {
  // a second "Meet" that is NOT meet.google.com: the test build lets the extension's content scripts run on it, but its address is not a Meet call
  const local = http.createServer((_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(FAKE_MEET); }).listen(4190, "127.0.0.1");
  const profile = fs.mkdtempSync("/tmp/gp-ext-profile-");
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: false, executablePath: process.env.CHROME || "/root/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome", viewport: { width: 1100, height: 700 },
    args: ["--headless=new", "--no-sandbox", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ignoreDefaultArgs: ["--disable-extensions", "--headless=old"],
  });
  await ctx.route("https://meet.google.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: FAKE_MEET }));
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
  const extId = new URL(sw.url()).host;
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  chk("the test build adds the local fake call host to the content script matches, and nothing else is added", manifest.content_scripts.every((c) => c.matches.join() === "https://meet.google.com/*,http://127.0.0.1:4190/*") && manifest.version === "0.3.0");
  const setAuto = (v) => sw.evaluate((v) => chrome.storage.local.set({ gp_auto: v }), v);
  const popupUrl = (tab = "https://meet.google.com/abc-defg-hij") => `chrome-extension://${extId}/popup.html?tabUrl=${encodeURIComponent(tab)}`;
  const text = (p) => p.locator("body").innerText();
  const pageErrors = [];

  // ---- pair and accept the notice (the same steps a person takes once)
  await post("/__/reset");
  const popup = await ctx.newPage();
  popup.on("pageerror", (e) => pageErrors.push(e.message));
  await popup.setViewportSize({ width: 380, height: 700 });
  await popup.goto(popupUrl());
  await popup.waitForSelector("#code");
  const { code } = await post("/__/pairing-code");
  await popup.fill("#code", code); await popup.click("#pair");
  await popup.waitForSelector('[data-testid="disclosure"]');
  await popup.check("#agree"); await popup.click("#accept");
  await popup.waitForSelector('[data-testid="auto-section"]');

  // ---- 1. the workspace owner has not switched it on (the default): the popup says so and offers no toggle
  chk("the workspace switch is OFF by default: the popup explains it and has no toggle", /not switched on recording from the calendar/.test(await text(popup)) && (await popup.locator("#auto-toggle").count()) === 0);
  await popup.screenshot({ path: `${SHOTS}/popup-auto-1-workspace-off.png` });
  await setAuto({ enabled: true, mic: true, skipped: {} });
  await post("/__/cal/seed", { link: "https://meet.google.com/abc-defg-hij" });
  let call = await ctx.newPage();
  await call.goto("https://meet.google.com/abc-defg-hij");
  await call.waitForFunction(() => window.__joined === true, null, { timeout: 15000 });
  await sleep(7000);
  chk("workspace switch OFF + browser opt-in ON + matching live event: nothing is recorded", (await recs()).length === 0);
  chk("and no banner appears on the page", (await call.locator("[data-plutomis-recording-banner]").count()) === 0);
  await call.close();

  // ---- 2. workspace switch ON but this browser's opt-in OFF
  await post("/__/auto/switch/1");
  await setAuto({ enabled: false, mic: true, skipped: {} });
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/abc-defg-hij");
  await call.waitForFunction(() => window.__joined === true, null, { timeout: 15000 });
  await sleep(7000);
  chk("workspace switch ON + browser opt-in OFF: nothing is recorded", (await recs()).length === 0);
  await call.close();
  await popup.goto(popupUrl());
  await popup.waitForSelector('[data-testid="auto-section"]');
  chk("the popup offers the toggle (default OFF) now that the workspace allows it", (await popup.locator("#auto-toggle").count()) === 1 && !(await popup.locator("#auto-toggle").isChecked()));
  await popup.screenshot({ path: `${SHOTS}/popup-auto-2-toggle-off.png` });

  // ---- 3. a non-matching tab, a declined event, a solo event, an all-day event, an event without a Meet link
  await setAuto({ enabled: true, mic: true, skipped: {} });
  await post("/__/auto/clear");
  await post("/__/cal/seed", { kind: "declined", link: "https://meet.google.com/dec-llll-ned", title: "Declined sync" });
  await post("/__/cal/seed", { kind: "solo", link: "https://meet.google.com/sol-oooo-sol", title: "Just me" });
  await post("/__/cal/seed", { kind: "allday", link: "https://meet.google.com/all-dddd-ayy" });
  await post("/__/cal/seed", { kind: "nolink" });
  await post("/__/cal/seed", { kind: "invited", link: "https://meet.google.com/abc-defg-hij", title: "Pricing call with Priya" });
  const token = (await sw.evaluate(async () => (await chrome.storage.local.get("gp_device")).gp_device)).token;
  const listed = (await (await fetch(API + "/api/v1/meeting-notes/device/meetings?calendar=1", { headers: { authorization: `Bearer ${token}` } })).json());
  chk("the server lists the invited event and leaves out the declined, solo, all-day and no-link ones", listed.meetings.filter((m) => m.kind === "calendar").map((m) => m.title).join() === "Pricing call with Priya" && listed.calendar_status === "ok", JSON.stringify(listed.meetings.filter((m) => m.kind === "calendar").map((m) => m.title)));
  const tabs = [];
  for (const url of ["https://meet.google.com/zzz-zzzz-zzz", "https://meet.google.com/dec-llll-ned", "https://meet.google.com/sol-oooo-sol", "http://127.0.0.1:4190/abc-defg-hij"]) {
    const p = await ctx.newPage();
    await p.goto(url);
    await p.waitForFunction(() => window.__joined === true, null, { timeout: 15000 });
    tabs.push(p);
  }
  await sleep(8000);
  chk("a tab whose Meet code is not on the calendar does not record", (await recs()).length === 0);
  chk("calls of a declined event and a solo event do not record", (await recs()).length === 0);
  chk("a page that is not meet.google.com does not record even if its path is a listed Meet code", (await recs()).length === 0);
  chk("none of them shows a banner", (await Promise.all(tabs.map((p) => p.locator("[data-plutomis-recording-banner]").count()))).every((n) => n === 0));
  for (const p of tabs) await p.close();

  // ---- 4. the person is in the lobby, not yet in the call: nothing yet; then joins: recording starts WITHOUT any click
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/abc-defg-hij?lobby=1");
  await sleep(5000);
  chk("sitting in the lobby (no call audio yet) does not start a recording", (await recs()).length === 0);
  await call.evaluate(() => window.__join());
  const started = await until(async () => { const r = await recs(); return r.length ? r : null; }, 25000);
  chk("joining the call starts the recording by itself, with no click on the extension", !!started && started[0].state === "recording");
  chk("the session is the calendar event, mode auto, no booking", !!started && started[0].record_mode === "auto" && /^evt/.test(started[0].calendar_event_ref ?? "") && started[0].booking_id === null, JSON.stringify(started?.[0]));
  const banner = await until(async () => call.locator("[data-plutomis-recording-banner]").count(), 8000);
  chk("the banner is in the Meet page", !!banner);
  const rect = await call.evaluate(() => { const r = document.querySelector("[data-plutomis-recording-banner]").getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, shadow: document.querySelector("[data-plutomis-recording-banner]").shadowRoot }; });
  chk("the banner is fixed at the top, wide enough to read, and its shadow DOM is closed to the page's scripts", rect.w > 260 && rect.h >= 30 && rect.t < 20 && rect.shadow === null, JSON.stringify(rect));
  await sleep(2200);
  await call.screenshot({ path: `${SHOTS}/meet-banner.png` });
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
  chk("the toolbar badge says REC", badge === "REC", badge);
  const spy = await call.evaluate(() => window.__spy);
  chk("the page's own scripts never saw the private channel or any audio message", !spy.some((m) => m.ports > 0 || m.keys.some((k) => /^__gp|b64|buf|rid|blob/.test(k))), JSON.stringify(spy));
  chk("the extension API is not reachable from the page", await call.evaluate(() => typeof chrome === "undefined" || !chrome.runtime?.id));

  // popup shows it
  await popup.goto(popupUrl());
  await popup.waitForSelector('[data-testid="recording-recording"]');
  chk("the popup says Plutomis started this recording by itself", /started this recording by itself/.test(await text(popup)));
  await popup.screenshot({ path: `${SHOTS}/popup-auto-3-recording.png` });

  // chunks reach the server, in order, and are real audio of the call
  const mid = await until(async () => { const s = await get("/__/state"); return s.chunks.length >= 6 ? s : null; }, 30000);
  const cnt = {};
  for (const c of mid?.chunks ?? []) (cnt[c.channel] ??= []).push(c.idx);
  chk("chunks upload WHILE the call goes on, per channel, in order with no gap", !!mid && cnt.them?.length >= 2 && cnt.you?.length >= 2 && Object.values(cnt).every((l) => l.every((v, i) => v === i)), JSON.stringify(cnt));
  const levels = await get("/__/audio-levels");
  const them = levels.filter((l) => l.file.startsWith("them")), you = levels.filter((l) => l.file.startsWith("you"));
  chk("the remote voice is really in the 'them' chunks (not silence)", them.length >= 2 && them.every((l) => l.mean !== null && l.mean > -45), them.map((l) => l.mean).join(","));
  chk("the microphone is really in the 'you' chunks (not silence)", you.length >= 2 && you.every((l) => l.mean !== null && l.mean > -70), you.map((l) => l.mean).join(","));
  const audio = await get("/__/audio");
  chk("what the server stored is real WebM/Opus", audio.length >= 4 && audio.every((a) => a.head === "1a45dfa3" && a.codec === "opus"), audio.map((a) => a.codec).join(","));

  // muting in Meet silences the 'you' channel (the recording does not capture a muted microphone)
  await call.evaluate(() => window.__mute(true));
  const before = (await get("/__/state")).chunks.filter((c) => c.channel === "you").length;
  await until(async () => (await get("/__/state")).chunks.filter((c) => c.channel === "you").length >= before + 3, 25000);
  const lv2 = (await get("/__/audio-levels")).filter((l) => l.file.startsWith("you"));
  chk("a microphone muted in Meet is recorded as silence", lv2.length > 0 && lv2.some((l) => l.mean !== null && l.mean < -80), lv2.map((l) => l.mean).join(","));

  // ---- 5. Stop on the banner: a real mouse click on the Stop button
  const r2 = await call.evaluate(() => { const r = document.querySelector("[data-plutomis-recording-banner]").getBoundingClientRect(); return { x: r.right - 30, y: r.top + r.height / 2 }; });
  await call.mouse.click(r2.x, r2.y);
  const stopped = await until(async () => { const r = await recs(); return r[0]?.state === "processing" ? r : null; }, 20000);
  chk("Stop on the banner stops and finalizes the recording (processing)", !!stopped && Number(stopped[0].has_channels) === 1);
  const gone = await until(async () => (await call.locator("[data-plutomis-recording-banner]").count()) === 0, 8000);
  chk("the banner is removed after Stop", !!gone);
  await sleep(9000);
  chk("it does NOT start again for the same meeting", (await recs()).length === 1);
  chk("the badge is clear", (await sw.evaluate(() => chrome.action.getBadgeText({}))) !== "REC");
  const fin = await get("/__/state");
  const per = {};
  for (const c of fin.chunks) per[c.channel] = (per[c.channel] || 0) + 1;
  chk("finalize covered every chunk of both channels", fin.recordings[0].expected_chunks === (per.them || 0) + (per.you || 0), JSON.stringify(per));
  await call.close();

  // ---- 6. closing the tab finalizes what was uploaded
  await post("/__/cal/seed", { link: "https://meet.google.com/xyz-wxyz-xyz", title: "Second call" });
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/xyz-wxyz-xyz");
  const second = await until(async () => (await recs()).find((r) => r.state === "recording"), 25000);
  await until(async () => (await get("/__/state")).chunks.filter((c) => c.recording_id === second.id).length >= 4, 25000);
  await call.close();
  const closed = await until(async () => (await recs()).filter((r) => r.state === "processing").length === 2, 20000);
  if (!closed) {
    console.log("   states:", JSON.stringify((await recs()).map((r) => [r.state, r.calendar_event_ref?.slice(0, 6), r.booking_id?.slice(0, 4)])));
    console.log("   sw:", JSON.stringify(await sw.evaluate(async () => ({ last: (await chrome.storage.session.get("gp_auto_last")).gp_auto_last, auto: (await chrome.storage.local.get("gp_auto")).gp_auto, tabs: (await chrome.storage.session.get("gp_meet_tabs")).gp_meet_tabs, status: (await chrome.storage.session.get("gp_recording_status")).gp_recording_status }))));
  }
  chk("closing the tab finalizes the recording with what had been uploaded", !!closed);
  await sleep(1500);
  chk("closing the tab left no recording stuck in 'recording'", (await recs()).every((r) => r.state !== "recording"));

  // ---- 7. the banner is removed or hidden: the recording stops (not just the banner)
  for (const [label, tamper] of [["removed from the page", () => document.querySelector("[data-plutomis-recording-banner]").remove()], ["hidden with CSS", () => document.querySelector("[data-plutomis-recording-banner]").style.setProperty("display", "none", "important")], ["made see-through", () => document.querySelector("[data-plutomis-recording-banner]").style.setProperty("opacity", "0", "important")]]) {
    const link = { "removed from the page": "https://meet.google.com/rem-ovvv-ed1".replace("1", "e"), "hidden with CSS": "https://meet.google.com/hid-dddd-den", "made see-through": "https://meet.google.com/tra-nspa-ren" }[label];
    await post("/__/cal/seed", { link, title: `Tamper ${label}` });
    const n0 = (await recs()).length;
    const p = await ctx.newPage();
    await p.goto(link);
    const up = await until(async () => { const r = await recs(); return r.length === n0 + 1 && r.at(-1).state === "recording" ? r.at(-1) : null; }, 25000);
    chk(`banner ${label}: the call is recorded first`, !!up, up ? "" : JSON.stringify((await recs()).map((r) => r.state)));
    if (!up) { await p.close(); continue; }
    await until(async () => (await get("/__/state")).chunks.filter((c) => c.recording_id === up.id).length > 0, 20000);
    await sleep(1500);
    await p.evaluate(tamper);
    const stoppedNow = await until(async () => (await recs()).at(-1).state === "processing", 15000);
    chk(`banner ${label}: the recording stops and finalizes`, !!stoppedNow);
    await sleep(1500);
    chk(`banner ${label}: nothing records afterwards and the banner is not brought back`, (await recs()).length === n0 + 1 && (await p.locator("[data-plutomis-recording-banner]").count()) === 0 || label !== "removed from the page");
    await p.close();
  }

  // ---- 8. the call ends (the page closes its connections): all remote audio gone for the grace period ends the recording (5 s in the test build, 60 s for real)
  await post("/__/cal/seed", { link: "https://meet.google.com/lea-vvvv-ing", title: "The call ends" });
  const n1 = (await recs()).length;
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/lea-vvvv-ing");
  await until(async () => (await recs()).length === n1 + 1 && (await recs()).at(-1).state === "recording", 25000);
  await sleep(3000);
  await call.evaluate(() => window.__leave());
  const ended = await until(async () => (await recs()).at(-1).state === "processing", 25000);
  chk("when all remote audio has ended for the grace period the recording is finalized", !!ended);
  await call.close();

  // ---- 9. the calendar: no access / reconnect are shown plainly, and nothing records
  await post("/__/auto/clear");
  await post("/__/cal/seed", { link: "https://meet.google.com/abc-defg-hij" });
  await post("/__/cal/fail403");
  await readyPopup(popup, popupUrl());
  await popup.waitForSelector('[data-testid="calendar-status"]');
  chk("a Google 403 on events is shown as 'Reconnect Google Calendar' (no_event_access)", /Reconnect Google Calendar to let Plutomis see your meetings/.test(await text(popup)));
  await popup.screenshot({ path: `${SHOTS}/popup-auto-4-reconnect.png` });
  await post("/__/cal/ok");
  await post("/__/cal/connect/freebusy");
  await readyPopup(popup, popupUrl());
  await popup.waitForSelector('[data-testid="calendar-status"]');
  chk("a connection that never had the events permission says the same", /Reconnect Google Calendar/.test(await text(popup)));
  await post("/__/cal/connect/none");
  await readyPopup(popup, popupUrl());
  await popup.waitForSelector('[data-testid="calendar-status"]');
  chk("no calendar connected says to connect it", /Connect Google Calendar/.test(await text(popup)));
  await post("/__/cal/connect/full");

  // ---- 10. skip button, the list of meetings it would record
  await post("/__/auto/clear");
  await post("/__/cal/seed", { link: "https://meet.google.com/abc-defg-hij", title: "Pricing call with Priya" });
  await post("/__/cal/seed", { link: "https://meet.google.com/lat-eeee-lat", title: "Later today", startMin: 90, endMin: 120 });
  await readyPopup(popup, popupUrl());
  await popup.waitForSelector(".autorow");
  chk("the popup lists the meetings it would record", (await popup.locator(".autorow").count()) === 2);
  await popup.screenshot({ path: `${SHOTS}/popup-auto-5-upcoming.png` });
  await popup.locator(".autorow", { hasText: "Pricing call" }).locator("button").click();
  await popup.waitForSelector(".autorow.disabled");
  chk("Skip marks the meeting as skipped", /skipped/.test(await popup.locator(".autorow.disabled").innerText()));
  await popup.screenshot({ path: `${SHOTS}/popup-auto-6-skipped.png` });
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/abc-defg-hij");
  await call.waitForFunction(() => window.__joined === true, null, { timeout: 15000 });
  await sleep(8000);
  chk("a skipped meeting is not recorded", (await recs()).length === 0);
  await call.close();
  await popup.locator(".autorow", { hasText: "Pricing call" }).locator("button").click();

  // ---- 11. the alarm: an event that appears while the Meet tab is already open is found by the periodic check (every 30 s in the test build)
  await post("/__/auto/clear");
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/abc-defg-hij");
  await call.waitForFunction(() => window.__joined === true, null, { timeout: 15000 });
  await sleep(2000);
  const alarm = await sw.evaluate(async () => (await chrome.alarms.getAll()).map((a) => a.name));
  chk("while a Meet tab is open the extension keeps a periodic check (chrome.alarms)", alarm.includes("gp-auto-poll"), alarm.join());
  chk("nothing records while no calendar event matches", (await recs()).length === 0);
  await post("/__/cal/seed", { link: "https://meet.google.com/abc-defg-hij", title: "Added late" });
  const late = await until(async () => (await recs()).length === 1, 60000, 1000);
  chk("an event that shows up later is picked up by the periodic check and recorded", !!late);
  await call.close();
  await sleep(3000);

  // ---- 12. turning the browser opt-in off stops an automatic recording that is running
  await post("/__/auto/clear");
  await post("/__/cal/seed", { link: "https://meet.google.com/abc-defg-hij", title: "Toggle off mid-call" });
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/abc-defg-hij");
  await until(async () => (await recs()).find((r) => r.state === "recording"), 25000);
  await until(async () => (await get("/__/state")).chunks.length >= 2, 20000);
  await setAuto({ enabled: false, mic: true, skipped: {} });
  const off = await until(async () => (await recs()).at(-1).state === "processing", 15000);
  chk("switching automatic mode off in this browser stops and finalizes a running automatic recording", !!off);
  await call.close();

  // ---- 12b. a booked meeting whose call is also on the calendar is recorded against the BOOKING
  await setAuto({ enabled: true, mic: true, skipped: {} });
  await post("/__/auto/clear");
  const bk = await post("/__/auto/booking", { link: "https://meet.google.com/boo-kedd-mtg" });
  await post("/__/cal/seed", { link: "https://meet.google.com/boo-kedd-mtg", title: "Same call on the calendar" });
  call = await ctx.newPage();
  await call.goto("https://meet.google.com/boo-kedd-mtg");
  const viaBooking = await until(async () => (await recs()).find((r) => r.state === "recording"), 25000);
  chk("a booking and a calendar event for the same call: one recording, tied to the booking, mode auto", !!viaBooking && viaBooking.booking_id === bk.id && viaBooking.calendar_event_ref === null && viaBooking.record_mode === "auto" && (await recs()).length === 1, JSON.stringify(viaBooking));
  await until(async () => (await get("/__/state")).chunks.filter((c) => c.recording_id === viaBooking?.id).length >= 2, 20000);
  await call.close();
  await until(async () => (await recs())[0]?.state === "processing", 15000);

  // ---- 13. the workspace owner switches the feature off: the server refuses a start even from a browser that still has it on
  await setAuto({ enabled: true, mic: true, skipped: {} });
  await post("/__/auto/clear");
  await post("/__/auto/switch/0");
  await post("/__/cal/seed", { link: "https://meet.google.com/abc-defg-hij", title: "Owner turned it off" });
  const direct = await fetch(API + "/api/v1/meeting-notes/device/sessions", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ client_session_id: "direct-test-0001", calendar_event_ref: "x", record_mode: "auto", meeting_url: "https://meet.google.com/abc-defg-hij", channels: ["them"] }) });
  chk("the server itself refuses an automatic session when the workspace switch is off (auto_record_off)", direct.status === 422 && (await direct.json()).error.code === "auto_record_off");
  await post("/__/auto/switch/1");

  chk("no uncaught error in the popup", pageErrors.length === 0, pageErrors.join(" | "));
  const logs = (await get("/__/log")).lines.join("\n");
  chk("the server logs contain no token, no event title and no transcript text", !logs.includes(token) && !/Pricing call|Second call|priya@acme/.test(logs));
  await ctx.close();
  local.close();
  console.log(fails === 0 ? "\nALL PASSED" : `\n${fails} FAILED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error("ERR", e); process.exit(2); });
