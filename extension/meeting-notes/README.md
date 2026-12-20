# Plutomis (Chrome and Edge extension)

Two jobs, in one extension:

1. **Meeting notes** (since 0.1.0): record the audio of meetings scheduled in Plutomis and attach the transcript to them. Unchanged in 0.3.0; everything below "What changed in 0.2.0" still applies.
2. **LinkedIn and task tools** (new in 0.3.0, **only when the workspace's server has `EXTENSION_LINKEDIN=true`**; off by default): one-click LinkedIn connect and reconnect, a side panel on LinkedIn profiles, "Save to Plutomis list" for LinkedIn people searches and posts, and quick tasks from any website. See "LinkedIn and task tools" below.

The folder and the zip keep their old names (`extension/meeting-notes`, `/downloads/plutomis-meeting-notes.zip`) so existing links and the web image build keep working.

You book a meeting in Plutomis, open the Google Meet or Zoom web call in a browser tab, click the extension, choose the booked meeting and press Record. The audio is uploaded while you record, transcribed by a hosted speech-to-text service, and deleted as soon as the transcript is saved. The transcript, a summary, action items, objections and next steps then appear on the meeting in Plutomis.

What meeting notes will not do: it records only meetings booked in Plutomis (unless an owner or admin switched on "Allow recordings that are not tied to a booking" in Settings, Meeting notes, and then only for owners and admins), and only in the tab you click it on after you pressed Record, **or, new in 0.2.0, a Google Meet call that matches a meeting on your Google Calendar, but only if the workspace owner switched on "Record Google Meet calls from my calendar automatically" AND you switched on "Record my calendar meetings automatically" in this browser** (both are off by default; see "Automatic recording" below). It does not watch your browsing, reads no page text, chat, captions or participant names, and runs scripts on one site only: `https://meet.google.com/*`.

## LinkedIn and task tools (0.3.0)

**Switch:** `EXTENSION_LINKEDIN=true` in the API environment (`.env.v2`, then `up -d`). Off: every `/api/v1/extension/*` route answers 404, pairing grants nothing extra, the popup looks exactly as in 0.2.0 and the side panel says the tools are off. Migration `140-extension-tools.sql` must be applied before the switch.

**Who may use them:** a browser paired with the tools scope. The popup and the side panel pair with `scopes: ["tools"]`; the server stores the scope only while the switch is on (`extension_device_scopes`). A browser paired earlier keeps its meeting notes powers and gets `403 tools_not_allowed` for the tools: the panel asks for a new pairing code, and the old token is revoked as soon as the new one works. Viewers cannot pair at all (as before).

**What it reads from LinkedIn:** the ADDRESS of the current tab, nothing else. There is no content script on LinkedIn. It never clicks, types, scrolls or changes a LinkedIn page and never sends a LinkedIn request itself; every LinkedIn action runs on the server through Unipile with the existing rules. The browser test proves the page is untouched (no event, no DOM change) while every tool is used.

| Tool | What happens | Server path |
|---|---|---|
| Connect LinkedIn | On the click, Chrome asks for `cookies` on `https://www.linkedin.com/*` (optional permission). The extension reads `li_at` (and `li_a`, the Sales Navigator session, if present) and the browser's user agent, and sends them ONCE to `POST /api/v1/extension/linkedin/connect`. The server passes them to Unipile `POST /api/v1/accounts` (`{ provider: "LINKEDIN", access_token, premium_token?, user_agent }`). The seat rule of the hosted connect runs first, unchanged. The new account is matched to this workspace's row for the same LinkedIn identity (`provider_id`): that row is updated in place (no duplicate row, campaigns and lists stay attached); an account of another workspace is never moved (409). | `services/extension/linkedin-connect.service.ts` |
| Reconnect | For an account Unipile reports as signed out (`sources[].status` CREDENTIALS or ERROR, read from Unipile's account record, cached 10 minutes), the same cookie goes to Unipile `POST /api/v1/accounts/{the SAME account id}`: same Unipile account, same Plutomis row. Afterwards the identity must still be the row's (else 409 `wrong_linkedin_account`). Who may: the person who connected it, or the workspace owner (the rule of the hosted reconnect link). | same |
| Checkpoints | 2FA or OTP: the panel asks for the code (`POST /api/v1/accounts/checkpoint`). Approval in the LinkedIn app: "Check" after approving. Captcha, phone, QR code, Recruiter contract: the panel sends the person to Connect in Plutomis, Accounts. Pending checkpoints keep only the Unipile account id (`extension_linkedin_pending`, 15 minutes). | same |
| Reconnect by itself | Off by default, per browser. When on and the person opens linkedin.com while signed in, the service worker (at most every 30 minutes, at most one try per account every 6 hours) reconnects the SAME account. When off, it only shows a `!` badge and a note. | `src/linkedin-controller.js` |
| Side panel on a profile | Matches `linkedin.com/in/<id>` and Sales Navigator lead addresses against CRM identifiers and leads' profile ids: lists, campaigns, status, score, notes, owner, the stored last-message line. Add to list (the CSV import path), add to a DRAFT or PAUSED campaign's list (never a running one: nothing is sent until a person starts it), add a note (appended), copy my booking link, open in Plutomis. | `services/extension/people.service.ts` |
| Save to Plutomis list | People search: the existing "LinkedIn URL search" import (`autoImportLeadsFromUrl`). Post: the existing post engagers import (`autoImportPostEngagers`, reactions). Up to 800 a run (the app's cap), through the person's own active account, never into a list a running campaign reads. Sales Navigator searches and lists, event attendees and company people pages are recognised but say "not yet": no server import takes their address today. | `services/extension/page-save.service.ts` |
| Tasks | Popup and panel, any website: title, due date, the page address (in the task's description) and the lead. The Tasks feature's own schema and checks (`createTask`). | `people.service.ts` |

**The session cookie is a credential.** It exists in the extension only inside one call (`core/session.js`, `withLinkedInSession`), is sent only to the Plutomis API over HTTPS (the API origin is the only required host), only on the person's click or their own "Reconnect by itself" setting, and is never stored in extension storage. On the server it is taken out of the request body before anything else runs, passed to Unipile, never logged (the log redaction also covers `access_token` and `premium_token`), never stored and never echoed in an error. Tests prove it is absent from every log line, every response, extension storage and every text column of every table.

## What changed in 0.3.0

- The extension is called **Plutomis**. New permission `sidePanel` (no warning). Optional permissions, asked for only when used: `cookies` and the host `https://www.linkedin.com/*`.
- Pairing asks for the tools scope (an older server without the field is handled: the extension pairs again without it).
- Unpair also revokes the token on the server when the tools are on.

## What changed in 0.2.0

- **Automatic recording of Google Meet calls from the calendar** (opt-in per browser, switched on per workspace by an owner or admin). No click on the extension is needed.
- **Two content scripts on `https://meet.google.com/*`** (the first version had none). Before 0.2.0 this README said the extension had no content scripts and read no page content. That statement is now different, and exactly this: the scripts touch only the call's media streams (which audio tracks the call uses, and, once recording is on, that audio) and the recording banner they add to the page. They do not read the page text, the chat, the captions, the participant names or any other element of the page.
- New permission `alarms` (see the checklist below).
- The recording engine takes its audio from either the offscreen tab-capture recorder (click to record, unchanged) or the Meet page (automatic).
- The popup has a section "Record my calendar meetings automatically" with the toggle, the status of the calendar, the meetings it would record, and a Skip button for each.
- The recording notice (version 2026-11-05) now says that automatic recording exists and that a banner with a Stop button stays on the Meet page. Everyone has to accept the new version once.

## Automatic recording

Rules (all must hold; the table is `src/core/auto.js`, the server checks again):

1. The workspace owner switched on **Record Google Meet calls from my calendar automatically** (Settings, Meeting notes). Default off.
2. The person switched on **Record my calendar meetings automatically** in this browser's popup. Default off, stored in `chrome.storage.local`. The toggle is only shown when the server says it is allowed (`/device/me` `auto_record.allowed`) and the recording notice was accepted. Viewers cannot use it.
3. The open tab is a Meet call (`meet.google.com/abc-defg-hij`) whose code equals the Meet link of a meeting in the list from `GET /device/meetings?calendar=1`: a Plutomis booking, or an event on the person's own Google Calendar. Events that are cancelled, declined by the person, all-day, only the person (no other attendee) or without a Meet link are never listed. A booking wins over a calendar event with the same link.
4. The window is open: from 2 minutes before the meeting starts to 15 minutes after it ends.
5. Nothing else is recording, and the call really started: Meet's remote audio exists (sitting in the lobby does not count).

Then the extension creates the session (`calendar_event_ref` or `booking_id`, `record_mode: auto`) and starts. The server refuses with `auto_record_off`, `calendar_event_not_found`, `outside_event_window` or `meeting_mismatch` when any rule does not hold on its side, after reading the calendar again from Google.

**How the audio is captured without `tabCapture`** (which needs a click): `content/meet-main.js` runs in the page's own JavaScript world at document start and wraps `RTCPeerConnection` (to see the remote audio tracks of the call) and `getUserMedia` plus `addTrack` and `replaceTrack` (to see the microphone the page opens and whether it is still being sent). Nothing is read from a track until the service worker decides to record. Then it mixes the remote tracks with Web Audio into "them", records "them" and "you" with MediaRecorder IN THE PAGE (a stream cannot cross to the service worker), rotates a complete WebM/Opus file every minute (a closed tab loses at most the last minute) and passes each file to `content/meet-bridge.js` over a private `MessageChannel`. The bridge (isolated world) takes the first message of the page for itself so the page's own scripts never see the channel, sends the chunks to the service worker as base64 over a `chrome.runtime` Port, and the same uploader as the click path sends them to Plutomis. A muted microphone (`track.enabled = false` or detached from its sender) is recorded as silence.

**The banner.** Before the first byte of audio is recorded the bridge adds "Plutomis is recording this meeting", the elapsed time and a **Stop** button in a closed shadow DOM, fixed at the top of the page with the highest z-index. A check runs every second and on every change of the page: if the banner is removed, `display:none`, not visible, see-through, smaller than a readable size, outside the window, covered by another element, or loses its button, the recording **stops** (two bad checks in a row, a removal at once) and what was recorded while the banner was visible is finalized. A script on the page cannot press Stop for the person (the click must be a trusted one). After Stop the same meeting is not recorded again. If the banner cannot be made at all, nothing is recorded.

**Stop conditions:** Stop on the banner or in the popup; the tab closes or goes to another page; the tab goes to another call; all remote audio ended for 60 seconds (the call is over); the window closes (15 minutes after the end); the monthly minutes cap (the server answers 402 and the engine halts); 4 hours; automatic mode switched off in the popup. Whatever was uploaded is finalized.

**Calendar access.** The server reads `events.list` of the person's primary calendar with the scopes the connector already has (`calendar.events.owned`). It is **not verified against a real Google account** that this scope returns the person's invitations. If Google answers 403, the status is `no_event_access` and both the popup and Settings say "Reconnect Google Calendar to let Plutomis see your meetings". The scopes were not widened.

## Privacy: exactly what the content scripts touch

| Script | World | Touches | Does not touch |
|---|---|---|---|
| `content/meet-main.js` | the page's own | `RTCPeerConnection` (track events, `addTrack`, `close`), `RTCRtpSender.replaceTrack`, `navigator.mediaDevices.getUserMedia` (audio tracks only), Web Audio and MediaRecorder on those tracks, once recording was switched on | page text, DOM elements, chat, captions, names, cookies, storage, the network. It cannot call any extension API. |
| `content/meet-bridge.js` | extension's isolated | its own banner element, the page address (to tell when you leave the call), counts of audio tracks | everything else on the page. It never reads an element it did not create. |

The build test (`test/build.test.mjs`) fails if either script uses `innerText`, `document.body`, `document.querySelector`, `getElementsBy*`, cookies, storage, `fetch`, `WebSocket` and similar.

## How it works

| Piece | File | Job |
|---|---|---|
| Popup | `src/popup.*` | Pair with a code, show and store the recording notice acceptance, list the user's booked meetings around now, Record and Stop, upload progress, errors, copy the attendee notice |
| Service worker | `src/background.js` | Keeps the offscreen document alive, mirrors the status for the popup, paints the `REC` badge. Starts nothing on its own |
| Offscreen document | `src/offscreen.*` | Click-to-record: turns the tab-capture stream into a MediaRecorder (WebM/Opus, 32 kbps), optionally adds the microphone as a second track |
| Auto controller | `src/auto-controller.js`, `src/core/auto.js` | Automatic mode in the service worker: the decision table, the Port to the Meet page, the engine with page recorders, the poll alarm |
| Meet page scripts | `src/content/meet-main.js`, `src/content/meet-bridge.js` | See "Privacy: exactly what the content scripts touch". Built into single classic scripts by `scripts/build.mjs` |
| Core (no `chrome.*`) | `src/core/*` | API client, chunk uploader with retry, recording engine, helpers. Unit tested with fakes |
| Microphone page | `src/mic.*` | Explains and asks for the microphone permission once (an offscreen document cannot show a prompt) |

Audio: each channel (`them` = the tab, `you` = your microphone) is recorded as its own mono WebM/Opus stream. Every 5 minutes a new recorder starts before the old one stops, so each chunk is a complete file and no audio falls between two chunks. A chunk is about 1.2 MB, carries its SHA-256 and is uploaded at once with retry and backoff; sending a chunk again is always safe. Nothing is written to disk: chunks wait in memory until the server confirms them. A recording is limited to 4 hours.

Pairing: Plutomis (Settings, Meeting notes) shows a one-time code that works for 10 minutes. The extension trades it for a device token. The server stores only a hash of the token. The token can only create sessions, upload chunks and list your own meetings around now; an admin or you can revoke it at any time.

## Build

```bash
cd v2/extension/meeting-notes
npm run build                 # production: API from PLUTOMIS_API_URL (default http://localhost:4000), app from PLUTOMIS_APP_URL (default http://localhost:3000)
npm run build:review          # review stack (dev.plutomis.com)
npm run build:dev             # http://localhost:4000
GP_ENV=production GP_API_ORIGIN=https://api.example.com GP_APP_ORIGIN=https://app.example.com node scripts/build.mjs   # another address
node scripts/build.mjs --copy-to ../../sitev2/public/downloads   # also copy the zip where the web app serves downloads
npm test                      # unit tests (node:test, no dependencies)
```

Output: `dist/<env>/` (the unpacked extension) and `dist/plutomis-meeting-notes-<env>-<version>.zip`. The API address is a build-time constant (`config.js`) and is the only host permission in the manifest. There is no runtime setting for it.

The web app's Settings page links to `/downloads/plutomis-meeting-notes.zip`. Publish the production zip there with `--copy-to` before deploying the web app (the zip is not committed).

## Install for testing (sideload)

1. Download the zip and unzip it, or use `dist/<env>/`.
2. Open `chrome://extensions` (Edge: `edge://extensions`), switch on **Developer mode**.
3. Choose **Load unpacked** and select the folder that contains `manifest.json`.
4. Pin the extension. In Plutomis open **Settings, Meeting notes, Pair a browser**, copy the code, click the extension and type it in.
5. Read and accept the recording notice. It appears once, before your first recording.

Using it: book a meeting in Plutomis. Open the Meet or Zoom call in a browser tab. Click the extension, choose the booked meeting (the list shows your meetings from 15 minutes before they start to 60 minutes after they end), tick the microphone if you want your side recorded as "You", and press Record. Press **Copy notice for the chat** and paste it in the meeting chat so everyone knows. A red `REC` badge shows on the icon while recording. Press Stop (or end the call or close the tab) and the upload finishes.

The Zoom desktop app cannot be recorded (there is no tab). Use the Zoom web client (`zoom.us/wc/...`), or upload the recording afterwards from the Meeting notes page.

## What was tested, and how

**LinkedIn and task tools (0.3.0):** `npm test` (the page rules on the fixture shared with the server, the session reader, the auto-reconnect decisions, the tools API client, pairing, and the build: optional permissions, no LinkedIn content script, the cookie read in one module and never stored or logged). Browser test `test/e2e/run-tools.cjs` with `tools-harness.mts` (real routes, throwaway MariaDB, fake Unipile; every `https://www.linkedin.com/*` address is answered by `test/e2e/linkedin/page.html` and any other LinkedIn host is aborted, so the real site is never opened). It does not test the real Chrome side panel frame (the panel page is opened as a tab), Chrome's permission prompt (the test build declares the permissions, `GP_TEST_GRANT_LINKEDIN=1`), real LinkedIn pages or real Unipile.

```bash
GP_ENV=test GP_API_ORIGIN=http://127.0.0.1:24575 GP_TEST_GRANT_LINKEDIN=1 node scripts/build.mjs
cd ../.. && DATABASE_URL=mysql://... TZ=UTC node_modules/.bin/tsx extension/meeting-notes/test/e2e/tools-harness.mts &
cd extension/meeting-notes && PLAYWRIGHT=/path/to/node_modules/playwright SHOTS=./shots node test/e2e/run-tools.cjs
```

**Meeting notes:**

Unit tests (`npm test`): the API client, the chunk uploader (retry, backoff, order, fatal codes, give-up, memory limit), the recording engine with fake recorders and a fake clock (rotation, offsets, finalize, tab closed, cap, 4 hours, discard), the helpers (meeting identity shared with the server through `test/fixtures/meeting-keys.json`), and the build (exact permissions, no remote code, no test code in a real build, valid zip).

Browser test (`test/e2e/`): Chromium with the extension loaded, against the real meeting notes routes and a throwaway database with a fake Whisper. It covers pairing, the notice, the meeting list, Record gating, the offscreen recorder with real MediaRecorder WebM/Opus at about 32 kbps, chunks uploading while recording and surviving failed uploads, Stop, the server pipeline, deletion of the audio, Discard, a revoked device, and the log scan. **It does not test the real `chrome.tabCapture` call**: that needs the person's click on the toolbar icon (the activeTab grant), which automation cannot make (`openPopup()` and host permissions were both tried and refused by Chrome). The test build swaps only that call for a two-tone signal. Capturing a real Meet or Zoom tab, the real microphone permission prompt and the real Chrome Web Store review remain manual steps.

**Automatic recording browser test** (`test/e2e/run-auto.cjs`, fake Meet page `test/e2e/fake-meet.html`, harness with the real calendar connector against a fake Google): the page is served in place of `https://meet.google.com/<code>` so the real match pattern and meeting-code rules apply; it opens a microphone and runs two `RTCPeerConnection`s in a loopback with a two-tone voice played in an audio element. It proves: start without any click, the banner with the Stop button, chunks in order for both channels with real sound in them (checked with ffmpeg), Stop on the banner finalizes and does not restart, closing the tab finalizes, a non-matching tab, the opt-in off, the workspace switch off, a declined event and a solo event do not record, a muted microphone is silent, removing/hiding/fading the banner stops the recording, the call ending (the page closing its connections) ends it, calendar 403 and a missing scope show "Reconnect Google Calendar", Skip, the poll alarm finds an event that appears later, switching the opt-in off stops a running recording, a booking wins over the same call on the calendar, and the page's own scripts never see the private channel. **It does not test**: the real Google Meet (its use of `RTCPeerConnection` may differ and change), Zoom, a real Google Calendar account, and the Chrome Web Store review.

To run it:

```bash
cd v2/extension/meeting-notes
GP_ENV=test GP_TEST_HOSTS=http://127.0.0.1:4190/* node scripts/build.mjs   # test build, API http://127.0.0.1:4180 (the host is the local non-Meet page of run-auto.cjs)
cd ../.. && DATABASE_URL=mysql://... TZ=UTC MN_HARNESS_PORT=4180 node_modules/.bin/tsx extension/meeting-notes/test/e2e/harness.mts &
cd extension/meeting-notes && PLAYWRIGHT=/path/to/node_modules/playwright SHOTS=./shots node test/e2e/run.cjs && PLAYWRIGHT=... SHOTS=./shots node test/e2e/run-auto.cjs
```

## Chrome Web Store submission checklist

- [ ] Developer account and a listing named **Plutomis** (was Plutomis Meeting Notes).
- [ ] **Single purpose** statement (Store field): `Record the audio of meetings scheduled in Plutomis and attach the transcript to them.` (Automatic recording of the same meetings from the person's Google Calendar is part of this purpose.)
- [ ] **Description** (Store field and `manifest.json`): the single purpose sentence, then the paragraph at the top of this file.
- [ ] **Privacy policy URL**: publish `docs/agentic/meeting-notes-privacy-draft.md` (after legal review) at a public URL and enter it. The listing must also disclose, in the privacy practices tab: *Website content / Audio*: collected, used only for the single purpose, not sold, not used for unrelated purposes, not used for creditworthiness. *Authentication information*: the device token.
- [ ] **Remote code**: answer *No*. All code is in the package, the content security policy is `script-src 'self'; object-src 'self'`, there is no `eval`, no remote script (checked by a test).
- [ ] **Single purpose (0.3.0): DECIDE BEFORE SUBMITTING.** The Store requires one narrow purpose. A suggested statement: `Work with Plutomis from your browser: record booked meetings into notes, and connect LinkedIn, look up and save LinkedIn people and add tasks in your Plutomis workspace.` If review rejects it, the fallback is two listings (meeting notes and LinkedIn tools) built from the same code.
- [ ] **Privacy practices (0.3.0):** *Authentication information*: the LinkedIn session cookie, read only when the person presses Connect (or switched on "Reconnect by itself"), sent once to Plutomis to sign the account in through its LinkedIn provider, not stored. *Website content*: only the address of LinkedIn tabs (and of the current tab when the person adds a task with "Link this page").
- [ ] **Permission justifications** (paste these):
  - `sidePanel`: Shows Plutomis next to the page the person is on: whether a LinkedIn profile is already a lead, and quick actions (add to list, draft campaign, note, task).
  - `cookies` (optional, asked when the person presses Connect LinkedIn): Reads the person's own LinkedIn session cookie on www.linkedin.com, once, to connect or reconnect their LinkedIn account in Plutomis without a password or 2FA screen. Not stored.
  - Host `https://www.linkedin.com/*` (optional, asked when the person turns the LinkedIn panel on): Lets the side panel see the address of the LinkedIn tab (which profile, search or post it is) and lets `cookies` read the LinkedIn session for Connect. No script runs on LinkedIn.
  - `tabCapture`: Captures the audio of the one meeting tab the person is on, only after they click the extension and press Record, so the meeting they booked in Plutomis can be transcribed. It is the extension's core function.
  - `alarms`: While a Google Meet tab is open and the person switched on automatic recording, wakes the service worker every 2 minutes to read the person's upcoming meetings again (the service worker is otherwise stopped by Chrome). Created only while such a tab is open, cleared otherwise.
  - Content scripts on `https://meet.google.com/*` (not a permission, but declared and reviewed like one): needed because `tabCapture` requires a click and automatic recording has none. They only see which audio tracks the call uses and, after the person switched on automatic recording and the meeting matched, record that audio; they add one recording banner with a Stop button. They do not read page text, chat, captions or names and have no network access.
  - `offscreen`: An offscreen document is the only place MediaRecorder can run for a captured tab in Manifest V3 (the service worker has no audio APIs and the popup closes). It exists only while a recording runs.
  - `activeTab`: Gives access to the current tab only when the person clicks the extension, to read its address (to check it is the booked Meet or Zoom call) and to start tab capture on it. No other tab and no background access.
  - `storage`: Stores the device token that pairs this browser with the person's Plutomis workspace, and the temporary recording status shown in the popup.
  - Host permission for your Plutomis API address (`PLUTOMIS_API_URL`, the only host): Uploads the audio chunks and reads the person's booked meetings. No other site is accessed.
  - Microphone (not a manifest permission; the browser asks once from the extension's page): Optional. Records the person's own voice as a separate "You" track so the transcript can tell the two sides apart. Off unless the person ticks it.
- [ ] **In-product disclosure**: the popup shows the recording notice before the first recording and requires acceptance (stored with a version). Make sure the screenshots of the listing show it.
- [ ] **Screenshots** 1280x800 or 640x400 (the popup states under `shots/`), and a 440x280 small promo tile.
- [ ] **Category**: Productivity. **Languages**: English.
- [ ] The privacy practices tab must also say that the extension runs content scripts on `https://meet.google.com/*` and what they do (see the table above), and the in-product disclosure screenshots must show the automatic recording toggle, the banner and the notice.
- [ ] Zip uploaded: `dist/plutomis-meeting-notes-production-<version>.zip`, version bumped in `package.json`.
- [ ] Support contact and homepage: the Plutomis support address and site.
- [ ] Edge Add-ons listing: the same zip and text.

## Limits worth knowing

- Chrome and Edge only (Manifest V3, tab capture). No Firefox, no Safari, no mobile.
- A separate "You" track needs the microphone permission. Without headphones the microphone also hears the speakers; the server drops a "You" line that only repeats what "Them" said at the same time.
- The upload keeps working while the popup is closed. If the browser or computer dies, what already reached the server is processed after 30 minutes of silence. What was still in memory is lost.
