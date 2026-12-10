// Browser test of the LinkedIn and task tools in a REAL Chromium with the extension loaded (new headless mode), against tools-harness.mts
// (real routes and services, throwaway MariaDB, fake Unipile). LinkedIn is NEVER contacted: every https://www.linkedin.com/* request is
// answered by Playwright with test/e2e/linkedin/page.html, any other LinkedIn host is aborted and counted.
//   GP_ENV=test GP_API_ORIGIN=http://127.0.0.1:24575 GP_TEST_GRANT_LINKEDIN=1 node scripts/build.mjs          (the build with the permissions granted)
//   PLAYWRIGHT=/path/to/node_modules/playwright SHOTS=/path/to/shots node test/e2e/run-tools.cjs
// Optional NOGRANT_EXT=/path/to/a test build without GP_TEST_GRANT_LINKEDIN: also draws the "allow linkedin.com" state.
// What this does NOT test: the real Chrome side panel frame (the panel page is opened as a tab; Chrome's side panel cannot be driven by
// automation), Chrome's permission prompt (the test build declares the permissions), real LinkedIn pages, real Unipile.
const { chromium } = require(process.env.PLAYWRIGHT || "playwright");
const path = require("path");
const fs = require("fs");
const EXT = process.env.EXT || path.resolve(__dirname, "../../dist/test");
const SHOTS = process.env.SHOTS || "/tmp/gp-ext-tools-shots";
const API = process.env.API || "http://127.0.0.1:24575";
const LI_AT = `AQEDAR-e2e-${Date.now()}-fake-session-cookie-value`;
const LI_A = `AQJ2-e2e-${Date.now()}-fake-salesnav-cookie`;
const PROFILE = "https://www.linkedin.com/in/priya-nair-12ab/";
const SEARCH = "https://www.linkedin.com/search/results/people/?keywords=head%20of%20sales&origin=GLOBAL_SEARCH_HEADER";
const SALES = "https://www.linkedin.com/sales/search/people?query=(filters%3AList())";
const POST = "https://www.linkedin.com/posts/priya-nair-12ab_pilot-activity-7250123456789012345-AbCd/";
const FEED = "https://www.linkedin.com/feed/";
fs.mkdirSync(SHOTS, { recursive: true });

let fails = 0;
const chk = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); };
const get = async (p) => (await fetch(API + p)).json();
const post = async (p, body) => (await fetch(API + p, { method: "POST", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 200) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await sleep(step); } }
const PAGE_HTML = fs.readFileSync(path.join(__dirname, "linkedin/page.html"), "utf8");

async function launch(ext) {
  const profile = fs.mkdtempSync("/tmp/gp-ext-tools-profile-");
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: false, executablePath: process.env.CHROME || "/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome", viewport: { width: 400, height: 900 },
    args: ["--headless=new", "--no-sandbox", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    ignoreDefaultArgs: ["--disable-extensions", "--headless=old"],
  });
  const linkedinHits = { served: 0, blocked: 0 };
  await ctx.route(/^https?:\/\/([^/]*\.)?linkedin\.com\//, async (route) => {
    const u = new URL(route.request().url());
    if (u.protocol === "https:" && u.hostname === "www.linkedin.com" && route.request().resourceType() === "document") {
      linkedinHits.served++;
      return route.fulfill({ status: 200, contentType: "text/html", body: PAGE_HTML.replace(/__TITLE__/g, `Stand-in for ${u.pathname}`).replace("__ITEMS__", "<li>Person A</li><li>Person B</li>") });
    }
    linkedinHits.blocked++;
    return route.abort();
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
  return { ctx, sw, extId: new URL(sw.url()).host, linkedinHits };
}

(async () => {
  const ids = await post("/__/reset");
  if (!ids.account) throw new Error(`harness reset failed: ${JSON.stringify(ids)}`);
  const { ctx, sw, extId, linkedinHits } = await launch(EXT);
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  chk("the test build is MV3, has the side panel, and no content script on LinkedIn", manifest.manifest_version === 3 && manifest.side_panel?.default_path === "sidepanel.html" && manifest.content_scripts.every((c) => c.matches.every((m) => !/linkedin/.test(m))));
  await ctx.addCookies([
    { name: "li_at", value: LI_AT, domain: ".www.linkedin.com", path: "/", secure: true, httpOnly: true, sameSite: "None" },
    { name: "li_a", value: LI_A, domain: ".www.linkedin.com", path: "/sales", secure: true, httpOnly: true, sameSite: "None" },
  ]);

  // the "LinkedIn" tab the person is on (a stand-in page): it must never be touched by the extension
  const li = await ctx.newPage();
  await li.goto(PROFILE);
  chk("the LinkedIn address is answered by the local stand-in, never the real site", /Stand-in for \/in\/priya-nair-12ab/.test(await li.title()));

  const panelUrl = (tabUrl) => `chrome-extension://${extId}/sidepanel.html?tabUrl=${encodeURIComponent(tabUrl)}`;
  const panel = await ctx.newPage();
  const pageErrors = [];
  panel.on("pageerror", (e) => pageErrors.push(e.message));
  const text = () => panel.locator("body").innerText();
  const shot = async (name, page = panel) => {
    for (const scheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: scheme });
      await sleep(80);
      await page.screenshot({ path: `${SHOTS}/${name}-${scheme}.png`, fullPage: true });
    }
    await page.emulateMedia({ colorScheme: "light" });
  };

  // ---- not paired
  await panel.goto(panelUrl(PROFILE));
  await panel.waitForSelector('[data-testid="tools-pair"]');
  await shot("panel-1-unpaired");
  chk("not paired: the panel asks for a pairing code and offers nothing else", !(await panel.locator('[data-testid="linkedin-card"]').count()));

  // ---- the server has the tools OFF: pairing still works (meeting notes), the panel says the tools are off
  await post("/__/flag/0");
  let { code } = await post("/__/pairing-code");
  await panel.fill("#t-code", code);
  await panel.click('[data-action="pair"]');
  await panel.waitForSelector('[data-testid="tools-off"]');
  await shot("panel-2-tools-off");
  chk("flag off: the panel says the tools are off and shows no LinkedIn or task tool", /tools are off/.test(await text()) && !(await panel.locator('[data-testid="task-card"]').count()));
  const firstDevice = await sw.evaluate(async () => (await chrome.storage.local.get("gp_device")).gp_device);
  chk("flag off: the browser was paired for meeting notes only", Array.isArray(firstDevice.scopes) && firstDevice.scopes.length === 0);

  // ---- flag on: the old pairing has no tools scope -> pair again
  await post("/__/flag/1");
  await panel.reload();
  await panel.waitForSelector('[data-testid="tools-repair"]');
  await shot("panel-3-pair-again");
  ({ code } = await post("/__/pairing-code"));
  await panel.fill("#t-code", code);
  await panel.click('[data-action="pair"]');
  await panel.waitForSelector('[data-testid="linkedin-card"]');
  const devices = (await get("/__/state")).devices;
  chk("pairing again for the tools revokes the old meeting-notes-only token", devices.length === 2 && devices.filter((d) => d.revoked_at).length === 1);

  // ---- ready on a profile: the person, and the LinkedIn account that needs a reconnect
  await panel.waitForSelector('[data-testid="person-card"]');
  const t1 = await text();
  if (process.env.DEBUG) console.log("PANEL TEXT:", t1);
  chk("the account signed out at Unipile shows as Needs reconnect", /Max Member/.test(t1) && /Needs reconnect/.test(t1));
  chk("the profile is matched by its address: lists, score, notes, owner, last message", /Priya Nair/.test(t1) && /In your workspace/.test(t1) && /Founders in Berlin/.test(t1) && /82/.test(t1) && /Olivia Owner/.test(t1) && /Tuesday works/.test(t1) && /SaaStr/.test(t1));
  await shot("panel-4-profile-needs-reconnect");

  // ---- Reconnect (the cookie goes to Plutomis once, the server reconnects the SAME Unipile account)
  await panel.click('[data-testid="linkedin-card"] [data-action="connect"][data-account]');
  await panel.waitForSelector('[data-testid="connect-done"]');
  const reqs = await get("/__/unipile/requests");
  const recon = reqs.find((r) => r.method === "POST" && r.path === "/api/v1/accounts/acc-max");
  chk("reconnect calls Unipile's reconnect for the SAME account with li_at, li_a and the browser's user agent", !!recon && recon.body.access_token === LI_AT && recon.body.premium_token === LI_A && /Chrome|HeadlessChrome/.test(recon.body.user_agent) && recon.body.provider === "LINKEDIN");
  chk("no new Unipile account was created", !reqs.some((r) => r.method === "POST" && r.path === "/api/v1/accounts"));
  let st = await get("/__/state");
  chk("still ONE row for the account, same id, active, and its campaign still points at it", st.accounts.length === 1 && st.accounts[0].id === ids.account && st.accounts[0].status === "active" && st.campaignOnAccount.linkedin_account_id === ids.account);
  chk("the panel shows Connected after the reconnect", /reconnected/.test(await text()) && /Connected/.test(await text()));
  await shot("panel-5-reconnected");

  // ---- person actions: note, draft campaign, list, booking link
  await panel.fill("#t-note", "Asked for the pilot pricing");
  await panel.click('[data-action="add-note"]');
  await panel.waitForSelector('[data-testid="action-done"]');
  st = await get("/__/state");
  chk("a note is appended to the lead (the old note stays)", st.leads.some((l) => /SaaStr[\s\S]*\n\d{4}-\d{2}-\d{2}: Asked for the pilot pricing$/.test(l.notes ?? "")));
  const campOptions = await panel.locator("#t-camp option").allInnerTexts();
  chk("only draft or paused campaigns are offered; the running one is not", campOptions.some((o) => /Pilot outreach/.test(o)) && !campOptions.some((o) => /Live outreach/.test(o)));
  await panel.selectOption("#t-camp", { label: "Pilot outreach (Draft)" });
  await panel.click('[data-action="add-campaign"]');
  await panel.waitForSelector('[data-testid="action-done"]');
  st = await get("/__/state");
  chk("adding to a draft campaign puts the person in its list and starts nothing", st.leads.some((l) => l.lead_sheet_id === ids.draftSheet) && st.campaigns.find((c) => c.id === ids.draft).status === "draft" && st.campaigns.find((c) => c.id === ids.active).status === "active");
  chk("the panel says nothing is sent until the campaign is started", /Nothing is sent until you start it/.test(await text()));
  const listOptions = await panel.locator("#t-list option").evaluateAll((os) => os.map((o) => ({ t: o.textContent, d: o.disabled })));
  chk("a list a running campaign reads cannot be picked", listOptions.some((o) => /Running outreach list/.test(o.t) && o.d));
  await shot("panel-6-profile-actions");

  // ---- task from the panel, linked to this page and the lead
  await panel.fill("#t-title", "Send Priya the pilot quote");
  await panel.fill("#t-due", "2026-11-20");
  await panel.click('[data-action="add-task"]');
  await panel.waitForSelector('[data-testid="task-done"]');
  st = await get("/__/state");
  const task = st.tasks.find((t) => t.title === "Send Priya the pilot quote");
  chk("a task is created in Tasks with the page address and due date", !!task && task.description_md.includes(PROFILE) && String(task.due_at).startsWith("2026-11-20"));

  // ---- a profile that is not a lead yet: add to a new list
  await panel.goto(panelUrl("https://www.linkedin.com/in/omar-haddad-9/"));
  await panel.waitForSelector('[data-testid="person-card"]');
  chk("an unknown profile says Not in your workspace yet", /Not in your workspace yet/.test(await text()));
  await shot("panel-7-profile-new");
  await panel.fill("#t-newlist", "Met at events");
  await panel.click('[data-action="add-list"]');
  await panel.waitForSelector('[data-testid="action-done"]');
  st = await get("/__/state");
  chk("Add to list makes the list and the lead from the address only", st.sheets.some((s) => s.name === "Met at events") && st.leads.some((l) => l.profile_id === "omar-haddad-9" && l.name === "Omar Haddad"));

  // ---- a people search: save to a list through the existing URL import
  await panel.goto(panelUrl(SEARCH));
  await panel.waitForSelector('[data-testid="bulk-card"]');
  await shot("panel-8-save-search");
  await panel.selectOption("#t-count", "250");
  await panel.click('[data-action="save-page"]');
  await panel.waitForSelector('[data-testid="bulk-done"]');
  st = await get("/__/state");
  const call = st.importerCalls.find((c) => c.kind === "url");
  chk("Save hands the search address to the existing LinkedIn URL import with the chosen size and the person's account", !!call && call.input.search_params.url === SEARCH && call.input.target_count === 250 && call.input.search_params.account_id === ids.account);
  chk("the list is a LinkedIn URL search list and the press is recorded", st.sheets.some((s) => s.type === "linkedin_url_search" && s.search_url === SEARCH) && st.saves.some((s) => s.page_kind === "search_people" && s.result === "started"));
  await shot("panel-9-save-started");

  // ---- a post, a Sales Navigator search (not yet), another LinkedIn page, and a page that is not LinkedIn
  await panel.goto(panelUrl(POST));
  await panel.waitForSelector('[data-testid="bulk-card"]');
  chk("a post offers to save the people who reacted", /reacted/.test(await text()));
  await panel.goto(panelUrl(SALES));
  await panel.waitForSelector('[data-testid="bulk-unsupported"]');
  await shot("panel-10-salesnav-not-yet");
  await panel.goto(panelUrl(FEED));
  await panel.waitForSelector('[data-testid="page-other"]');
  await panel.goto(panelUrl("https://docs.example.com/pricing"));
  await panel.waitForSelector('[data-testid="task-card"]');
  chk("on another website only the LinkedIn account and the task are shown", !(await panel.locator('[data-testid="person-card"],[data-testid="bulk-card"],[data-testid="page-other"]').count()) && /Link this page: https:\/\/docs\.example\.com\/pricing/.test(await text()));
  await shot("panel-11-other-site");

  // ---- a new connect that asks for a 2FA code
  await post("/__/unipile/next/connect", { status: 202, body: { object: "Checkpoint", checkpoint: { type: "2FA", source: "SMS" } } });
  await panel.click('[data-testid="linkedin-card"] [data-action="connect"]:not([data-account])');
  await panel.waitForSelector('[data-testid="checkpoint-code"]');
  await shot("panel-12-checkpoint");
  await panel.fill("#t-cp", "246810");
  await panel.click('[data-action="checkpoint-code"]');
  await panel.waitForSelector('[data-testid="connect-done"]');
  chk("the 2FA code finishes the connect", (await get("/__/unipile/requests")).some((r) => r.path === "/api/v1/accounts/checkpoint" && r.body.code === "246810"));

  // ---- signed out of LinkedIn
  await ctx.clearCookies({ name: "li_at" });
  await panel.reload();
  await panel.waitForSelector('[data-testid="linkedin-card"]');
  await panel.click('[data-testid="linkedin-card"] [data-action="connect"]:not([data-account])');
  await panel.waitForSelector('[data-testid="connect-error"]');
  chk("signed out of LinkedIn: nothing is sent and the panel says to sign in", /not signed in to LinkedIn/.test(await text()));
  await shot("panel-13-signed-out");

  // ---- auto-reconnect: the account is signed out again; the person turned "Reconnect by itself" on; they open LinkedIn
  await ctx.addCookies([{ name: "li_at", value: LI_AT, domain: ".www.linkedin.com", path: "/", secure: true, httpOnly: true, sameSite: "None" }]);
  await post("/__/break");
  const before = (await get("/__/unipile/requests")).filter((r) => r.path === "/api/v1/accounts/acc-max" && r.method === "POST").length;
  await sw.evaluate(async () => { await chrome.storage.local.set({ gp_tools: { autoReconnect: false } }); await chrome.storage.session.remove("gp_li_check_at"); });
  await li.reload();
  const notice = await until(async () => (await sw.evaluate(async () => (await chrome.storage.local.get("gp_li_notice")).gp_li_notice)) ?? null);
  const badge = await sw.evaluate(async () => chrome.action.getBadgeText({}));
  chk("setting off: on LinkedIn the extension only tells the person (badge and notice), nothing is sent", notice?.kind === "needs_reconnect" && badge === "!" && (await get("/__/unipile/requests")).filter((r) => r.path === "/api/v1/accounts/acc-max" && r.method === "POST").length === before, JSON.stringify(notice));
  await sw.evaluate(async () => { await chrome.storage.local.set({ gp_tools: { autoReconnect: true } }); await chrome.storage.session.remove("gp_li_check_at"); await chrome.storage.local.remove("gp_li_notice"); });
  await li.reload();
  const notice2 = await until(async () => { const n = await sw.evaluate(async () => (await chrome.storage.local.get("gp_li_notice")).gp_li_notice); return n?.kind === "reconnected" ? n : null; });
  const after = (await get("/__/unipile/requests")).filter((r) => r.path === "/api/v1/accounts/acc-max" && r.method === "POST");
  chk("setting on: opening LinkedIn reconnects the SAME account once by itself", !!notice2 && after.length === before + 1 && after.at(-1).body.access_token === LI_AT);
  await sw.evaluate(async () => chrome.storage.session.remove("gp_li_check_at"));
  await post("/__/break");
  await li.reload();
  await sleep(1500);
  chk("it does not retry the same account within 6 hours", (await get("/__/unipile/requests")).filter((r) => r.path === "/api/v1/accounts/acc-max" && r.method === "POST").length === before + 1);

  // ---- the popup: the tools tab with a quick task, and meeting notes still there
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 380, height: 700 });
  popup.on("pageerror", (e) => pageErrors.push(e.message));
  await popup.goto(`chrome-extension://${extId}/popup.html?tabUrl=${encodeURIComponent("https://docs.example.com/pricing")}`);
  await popup.waitForSelector('#tools [data-testid="task-card"]');
  chk("the popup opens on the tools for a normal page, with a Meeting notes tab", !(await popup.locator("#seg").isHidden()) && (await popup.locator("#seg-tools").getAttribute("aria-selected")) === "true");
  await popup.fill("#t-title", "Read the pricing page again");
  await popup.click('#tools [data-action="add-task"]');
  await popup.waitForSelector('#tools [data-testid="task-done"]');
  chk("a quick task from the popup on any website", (await get("/__/state")).tasks.some((t) => t.title === "Read the pricing page again" && t.description_md.includes("https://docs.example.com/pricing")));
  await shot("popup-1-tools", popup);
  await popup.click("#seg-meetings");
  await popup.waitForSelector('[data-testid="disclosure"]');
  chk("the meeting notes tab still works (the recording notice comes first)", /Before you record a meeting/.test(await popup.locator("#view").innerText()));
  await shot("popup-2-meeting-notes", popup);
  await popup.goto(`chrome-extension://${extId}/popup.html?tabUrl=${encodeURIComponent("https://meet.google.com/abc-defg-hij")}`);
  await popup.waitForSelector('[data-testid="disclosure"]');
  chk("on a Meet call the popup opens on meeting notes", (await popup.locator("#seg-meetings").getAttribute("aria-selected")) === "true");

  // ---- the cookie never leaks, and LinkedIn was never touched
  const logs = (await get("/__/log")).lines.join("\n");
  chk("the API log does not contain the LinkedIn cookies", logs.length > 1000 && !logs.includes(LI_AT) && !logs.includes(LI_A));
  const scan = await get(`/__/scan?needle=${encodeURIComponent(LI_AT.slice(0, 30))}`);
  const scan2 = await get(`/__/scan?needle=${encodeURIComponent(LI_A.slice(0, 26))}`);
  chk("no table of the database contains the cookies", scan.tables > 200 && scan.hits.length === 0 && scan2.hits.length === 0, JSON.stringify(scan));
  const storage = await sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
  chk("extension storage does not contain the cookies", !storage.includes(LI_AT) && !storage.includes(LI_A));
  const touched = await li.evaluate(() => ({ events: window.__events, mutations: window.__mutations, log: window.__mutationLog }));
  chk("the LinkedIn page was never clicked, typed in, scrolled or changed", touched.events.length === 0 && touched.mutations === 0, JSON.stringify(touched));
  chk("no request ever left for a real LinkedIn host", linkedinHits.blocked === 0, JSON.stringify(linkedinHits));
  chk("no page error in the panel or popup", pageErrors.length === 0, pageErrors.join(" | "));
  await ctx.close();

  // ---- a build where LinkedIn access is still optional: the panel asks before it looks at LinkedIn tabs
  if (process.env.NOGRANT_EXT) {
    const b = await launch(process.env.NOGRANT_EXT);
    const p = await b.ctx.newPage();
    const { code: c2 } = await post("/__/pairing-code");
    await p.goto(`chrome-extension://${b.extId}/sidepanel.html?tabUrl=${encodeURIComponent(PROFILE)}`);
    await p.waitForSelector("#t-code");
    await p.fill("#t-code", c2);
    await p.click('[data-action="pair"]');
    await p.waitForSelector('[data-testid="page-permission"]');
    chk("without the optional permission the panel asks to see linkedin.com before showing anyone", !(await p.locator('[data-testid="person-card"]').count()));
    await shot("panel-0-allow-linkedin", p);
    await b.ctx.close();
  }
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
