// The LinkedIn and task tools, drawn into the side panel (mode "panel") or the toolbar popup (mode "popup"). Everything it shows comes from
// the Plutomis API; from LinkedIn it uses ONLY the address of the current tab, and (when the person presses Connect or Reconnect) the
// LinkedIn session cookie, which goes to Plutomis in that one request and is never stored. It never clicks, types or scrolls in a page.
import { API_ORIGIN, APP_ORIGIN } from "./config.js";
import { createApi } from "./core/api.js";
import { createToolsApi } from "./core/tools-api.js";
import { kindLabel } from "./core/linkedin.js";
import { deviceLabel, pairWithCode } from "./core/pairing.js";
import { CONNECT_PERMISSION, PAGE_PERMISSION, hasPermission, isSignedInToLinkedIn, requestPermission, withLinkedInSession } from "./core/session.js";
import { TARGET_COUNTS, accountsNeedingReconnect, describeToolsError, healthLabel, pageSection, toolsGate } from "./core/tools-state.js";

const SETTINGS_KEY = "gp_tools";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const when = (iso) => {
  try {
    return new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
  } catch {
    return "";
  }
};
const pill = (text, tone = "neutral") => `<span class="pill ${tone}">${esc(text)}</span>`;
const words = (s) => {
  const t = String(s ?? "").replace(/_/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
};
const statusTone = (s) => (s === "active" ? "ok" : s === "paused" ? "warn" : "neutral");

export function mountTools(root, { mode = "panel", getTab, onPaired } = {}) {
  const store = {
    device: async () => (await chrome.storage.local.get("gp_device")).gp_device ?? null,
    setDevice: (d) => chrome.storage.local.set({ gp_device: d }),
    clearDevice: () => chrome.storage.local.remove("gp_device"),
    settings: async () => (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] ?? {},
    saveSettings: async (patch) => chrome.storage.local.set({ [SETTINGS_KEY]: { ...(await store.settings()), ...patch } }),
  };
  const getToken = async () => (await store.device())?.token ?? null;
  const tools = createToolsApi({ origin: API_ORIGIN, getToken });
  const mn = createApi({ origin: API_ORIGIN, getToken: async () => null });

  const S = {
    loading: true, gate: "unpaired", error: null, features: null, device: null, settings: {},
    accounts: null, accountsError: null, connect: { busy: false, error: null, done: null, pending: null },
    tab: null, perm: { page: false, cookies: false }, signedIn: false,
    person: null, personError: null, personLoading: false, lists: null, campaigns: null,
    bulk: { info: null, busy: false, result: null, error: null }, task: { busy: false, result: null, error: null },
    action: { busy: false, result: null, error: null }, pairError: null, copied: null,
  };

  async function refreshTab() {
    S.tab = getTab ? await getTab() : null;
  }

  async function load() {
    S.loading = true;
    render();
    S.device = await store.device();
    S.settings = await store.settings();
    S.error = null;
    S.features = null;
    if (S.device?.token) {
      try {
        S.features = await tools.features();
      } catch (err) {
        S.error = err;
        if (err?.status === 401) await store.clearDevice();
      }
    }
    S.gate = toolsGate({ device: S.device, error: S.error });
    if (S.gate === "ready") {
      S.perm.page = await hasPermission(chrome.permissions, PAGE_PERMISSION);
      S.perm.cookies = await hasPermission(chrome.permissions, CONNECT_PERMISSION);
      S.signedIn = S.perm.cookies && chrome.cookies ? await isSignedInToLinkedIn(chrome.cookies) : false;
      await Promise.all([loadAccounts(), refreshTab()]);
      S.loading = false;
      render();
      await loadPage();
      return;
    }
    S.loading = false;
    render();
  }

  async function loadAccounts() {
    try {
      S.accounts = (await tools.linkedinAccounts()).accounts;
      S.accountsError = null;
    } catch (err) {
      S.accountsError = describeToolsError(err);
    }
  }

  let pageSeq = 0;
  async function loadPage() {
    const seq = ++pageSeq;
    const sec = pageSection(S.tab?.url, { hasPagePermission: S.perm.page });
    S.person = null;
    S.personError = null;
    S.bulk = { info: null, busy: false, result: null, error: null };
    S.action = { busy: false, result: null, error: null };
    if (mode !== "panel") return;
    if (sec.area === "person") {
      S.personLoading = true;
      render();
      try {
        const [p, lists, campaigns] = await Promise.all([tools.person({ url: S.tab.url }), S.lists ? null : tools.lists(), S.campaigns ? null : tools.campaigns()]);
        if (seq !== pageSeq) return;
        S.person = p;
        if (lists) S.lists = lists.lists;
        if (campaigns) S.campaigns = campaigns.campaigns;
      } catch (err) {
        if (seq !== pageSeq) return;
        S.personError = describeToolsError(err);
      }
      S.personLoading = false;
    } else if (sec.area === "bulk") {
      try {
        const lists = S.lists ? null : await tools.lists();
        if (lists) S.lists = lists.lists;
      } catch {
        /* the picker falls back to "new list" */
      }
    }
    if (seq === pageSeq) render();
  }

  // ---- drawing --------------------------------------------------------------------------------------------------------------

  // What the person typed or picked survives a redraw (data arriving later redraws the cards); a field is emptied only after it was used.
  const clearAfter = new Set();
  function snapshotFields() {
    const out = new Map();
    root.querySelectorAll("input[id], select[id], textarea[id]").forEach((el) => out.set(el.id, el.type === "checkbox" ? { checked: el.checked } : { value: el.value }));
    for (const id of clearAfter) out.delete(id);
    clearAfter.clear();
    return out;
  }
  function restoreFields(saved) {
    for (const [id, v] of saved) {
      const el = root.querySelector(`#${id}`);
      if (!el) continue;
      if ("checked" in v) el.checked = v.checked;
      else if (el.tagName !== "SELECT" || [...el.options].some((o) => o.value === v.value && !o.disabled)) el.value = v.value;
    }
    const list = root.querySelector("#t-list");
    if (list) root.querySelector("#t-newlist")?.classList.toggle("hidden", list.value !== "__new__");
  }

  function render() {
    root.dataset.state = S.loading ? "loading" : S.gate;
    const saved = snapshotFields();
    if (S.loading) root.innerHTML = skeleton();
    else if (S.gate === "unpaired") root.innerHTML = pairCard(false);
    else if (S.gate === "repair") root.innerHTML = pairCard(true);
    else if (S.gate === "off") root.innerHTML = offCard();
    else if (S.gate === "error") root.innerHTML = errorCard();
    else root.innerHTML = [linkedinCard(), mode === "panel" ? pageCard() : openPanelCard(), taskCard()].join("");
    restoreFields(saved);
  }

  const skeleton = () => `<div class="stack" aria-busy="true" aria-label="Loading"><div class="sk h"></div><div class="sk"></div><div class="sk"></div><div class="sk b"></div></div>`;

  function pairCard(repair) {
    return `<section class="card" data-testid="${repair ? "tools-repair" : "tools-pair"}">
      <h2>${repair ? "Turn on the LinkedIn and task tools" : "Pair this browser"}</h2>
      <p class="muted">${repair ? "This browser was paired for meeting notes only. To use the LinkedIn and task tools, make a new code in Plutomis (Settings, Meeting notes, Pair a browser) and type it here. Meeting notes keep working." : "In Plutomis open <strong>Settings, Meeting notes</strong> and choose <strong>Pair a browser</strong>. Type the code here. It works once and expires after 10 minutes."}</p>
      ${S.pairError ? `<p class="note error" role="alert">${esc(S.pairError)}</p>` : ""}
      <label class="field"><span>Pairing code</span><input id="t-code" type="text" class="code" autocomplete="off" maxlength="9" placeholder="ABCD-EFGH"></label>
      <div class="row end"><button class="primary" data-action="pair">${repair ? "Pair again" : "Pair"}</button></div>
    </section>`;
  }

  const offCard = () => `<section class="card" data-testid="tools-off"><h2>LinkedIn and task tools are off</h2><p class="muted">They are not turned on for your workspace yet. Meeting notes still work from the toolbar button.</p></section>`;

  const errorCard = () => `<section class="card" data-testid="tools-error"><p class="note error" role="alert">${esc(describeToolsError(S.error))}</p><div class="row end"><button data-action="reload">Try again</button></div></section>`;

  function linkedinCard() {
    const c = S.connect;
    const accounts = S.accounts ?? [];
    const due = accountsNeedingReconnect(accounts);
    const rows = accounts.map((a) => `<li class="acct">
        <span class="avatar" aria-hidden="true">${esc((a.name || "?").slice(0, 1).toUpperCase())}</span>
        <span class="grow"><span class="name">${esc(a.name)}</span>${a.mine ? "" : `<span class="muted small"> (a teammate's)</span>`}<br>${pill(healthLabel(a.health), a.health === "ok" ? "ok" : a.health === "needs_reconnect" ? "danger" : "warn")}</span>
        ${a.health === "needs_reconnect" && a.can_reconnect ? (mode === "popup" && !S.perm.cookies ? `<button class="primary small" data-action="open-panel">Reconnect</button>` : `<button class="primary small" data-action="connect" data-account="${esc(a.id)}">Reconnect</button>`) : ""}
      </li>`).join("");
    const pending = c.pending;
    return `<section class="card" data-testid="linkedin-card" aria-labelledby="li-h">
      <div class="row between"><h2 id="li-h">LinkedIn account</h2>${due.length ? pill("Action needed", "danger") : ""}</div>
      ${S.accountsError ? `<p class="note error" role="alert">${esc(S.accountsError)}</p>` : ""}
      ${accounts.length ? `<ul class="accts" aria-label="Your LinkedIn accounts">${rows}</ul>` : S.accounts ? `<p class="muted">No LinkedIn account is connected for you in this workspace.</p>` : ""}
      ${c.error ? `<p class="note error" role="alert" data-testid="connect-error">${esc(c.error)}</p>` : ""}
      ${c.done ? `<p class="note ok" role="status" data-testid="connect-done">${esc(c.done)}</p>` : ""}
      ${pending ? checkpointBlock(pending) : ""}
      ${!pending && mode === "popup" && !S.perm.cookies ? `<div class="row end"><button class="${accounts.length ? "" : "primary"}" data-action="open-panel">Connect in the side panel</button></div>` : ""}
      ${!pending && (mode === "panel" || S.perm.cookies) ? `<div class="row end">${S.perm.cookies && !S.signedIn ? `<button class="link" data-action="open-linkedin">Sign in to LinkedIn</button>` : ""}<button class="${accounts.length ? "" : "primary"}" data-action="connect" ${c.busy ? "disabled" : ""}>${c.busy ? "Connecting" : accounts.length ? "Connect another account" : "Connect LinkedIn"}</button></div>` : ""}
      <label class="check"><input type="checkbox" id="t-auto" ${S.settings.autoReconnect ? "checked" : ""}> <span>Reconnect by itself when LinkedIn signs this account out, the next time I am on LinkedIn</span></label>
      <details class="why"><summary>What Connect reads</summary><p class="small muted">Connect reads your LinkedIn sign-in (the <code>li_at</code> session cookie, and <code>li_a</code> for Sales Navigator) from this browser, on linkedin.com only, and sends it once to Plutomis, which passes it to its LinkedIn service to sign your account in. It is not saved in the extension or in Plutomis. Chrome asks you for this permission the first time. What Plutomis sends from your account afterwards keeps the account's daily and weekly limits.</p></details>
    </section>`;
  }

  function checkpointBlock(p) {
    if (!p.solvable) {
      return `<p class="note warn" data-testid="checkpoint-unsolvable">LinkedIn asked for an extra check that cannot be done here. Connect from Plutomis instead: <button class="link" data-action="open-app" data-path="/accounts">Accounts</button>.</p>`;
    }
    if (p.checkpoint === "IN_APP_VALIDATION") {
      return `<div class="stack" data-testid="checkpoint-app"><p class="note">Open the LinkedIn app on your phone and approve the sign-in. Then press Check.</p><div class="row end"><button class="primary" data-action="checkpoint-check">Check</button></div></div>`;
    }
    return `<div class="stack" data-testid="checkpoint-code"><p class="note">LinkedIn sent you a code${p.checkpoint === "2FA" ? " (two-step sign-in)" : ""}. Type it here.</p>
      <label class="field"><span>Code</span><input id="t-cp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12"></label>
      <div class="row end"><button class="link" data-action="checkpoint-cancel">Cancel</button><button class="primary" data-action="checkpoint-code">Confirm</button></div></div>`;
  }

  const openPanelCard = () => `<section class="card"><div class="row between"><span class="muted">See people, save searches and posts</span><button data-action="open-panel">Open side panel</button></div></section>`;

  function pageCard() {
    const sec = pageSection(S.tab?.url, { hasPagePermission: S.perm.page });
    if (sec.area === "not_linkedin") return "";
    if (sec.area === "needs_permission") {
      return `<section class="card" data-testid="page-permission"><h2>See the LinkedIn page you are on</h2><p class="muted">To show who a profile is and to save searches and posts, Plutomis needs to see the address of your LinkedIn tab. It reads nothing else on the page and never clicks or scrolls there.</p><div class="row end"><button class="primary" data-action="allow-page">Allow on linkedin.com</button></div></section>`;
    }
    if (sec.area === "linkedin_other") {
      return `<section class="card" data-testid="page-other"><h2>This LinkedIn page</h2><p class="muted">Open a profile to see the person here, or a people search or a post to save people to a list.</p></section>`;
    }
    if (sec.area === "person") return personCard(sec.page);
    return bulkCard(sec.page);
  }

  function personCard(page) {
    if (S.personLoading) return `<section class="card" aria-busy="true"><div class="sk h"></div><div class="sk"></div><div class="sk"></div></section>`;
    if (S.personError) return `<section class="card"><p class="note error" role="alert">${esc(S.personError)}</p><div class="row end"><button data-action="reload-page">Try again</button></div></section>`;
    const p = S.person;
    if (!p) return "";
    const lead = p.leads?.[0] ?? null;
    const name = p.person?.name || lead?.name || page.publicId || "This person";
    const lists = S.lists ?? [];
    const camps = (S.campaigns ?? []).filter((c) => c.can_add);
    const a = S.action;
    const leadsHtml = (p.leads ?? []).map((l) => `<li class="lead">
        <div class="row between"><span class="name">${esc(l.list?.name ?? "No list")}</span>${l.status ? pill(words(l.status)) : ""}</div>
        ${l.campaigns.length ? `<div class="pills">${l.campaigns.map((c) => pill(`${c.name}: ${words(c.status)}`, statusTone(c.status))).join("")}</div>` : `<p class="small muted">Not in a campaign</p>`}
        ${l.score ? `<p class="small">Score <strong>${esc(l.score.total)}</strong>${l.score.grade ? ` (${esc(l.score.grade)})` : ""}</p>` : ""}
        ${l.last_message ? `<p class="small quote"><span class="muted">${l.last_message.from === "them" ? "They wrote" : "You wrote"} on ${esc(when(l.last_message.at))}:</span> ${esc(l.last_message.text)}</p>` : ""}
        ${l.notes ? `<p class="small notes">${esc(l.notes)}</p>` : ""}
      </li>`).join("");
    return `<section class="card" data-testid="person-card" aria-labelledby="p-h">
      <div class="row between"><h2 id="p-h">${esc(name)}</h2>${p.found ? pill("In your workspace", "ok") : pill("Not in your workspace yet")}</div>
      ${lead?.headline ? `<p class="muted small">${esc(lead.headline)}</p>` : ""}
      ${p.person?.owner ? `<p class="small">Owner: <strong>${esc(p.person.owner)}</strong></p>` : ""}
      ${leadsHtml ? `<ul class="leads">${leadsHtml}</ul>` : ""}
      ${a.error ? `<p class="note error" role="alert" data-testid="action-error">${esc(a.error)}</p>` : ""}
      ${a.result ? `<p class="note ok" role="status" data-testid="action-done">${esc(a.result)}</p>` : ""}
      <div class="stack">
        <label class="field"><span>Add to list</span><span class="row"><select id="t-list" aria-label="List">${listOptions(lists)}</select><button data-action="add-list" ${a.busy ? "disabled" : ""}>Add</button></span></label>
        <input id="t-newlist" type="text" placeholder="New list name" aria-label="New list name" maxlength="120" value="From LinkedIn ${esc(today())}">
        ${lead ? `<label class="field"><span>Add to campaign</span><span class="row"><select id="t-camp" aria-label="Campaign">${camps.length ? camps.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(words(c.status))})</option>`).join("") : `<option value="">No draft or paused campaign</option>`}</select><button data-action="add-campaign" ${camps.length && !a.busy ? "" : "disabled"}>Add</button></span></label>
        <p class="small muted">Only draft or paused campaigns: nothing is sent until you start or resume it in Plutomis.</p>
        <label class="field"><span>Note</span><textarea id="t-note" rows="2" maxlength="1000" placeholder="Add a note to this lead"></textarea></label>
        <div class="row end"><button data-action="add-note" ${a.busy ? "disabled" : ""}>Save note</button></div>` : `<p class="small muted">Add this person to a list to add notes and campaigns.</p>`}
        <div class="row">${S.features?.booking_path ? `<button data-action="copy-booking">Copy my booking link</button>` : ""}${p.person ? `<button class="link" data-action="open-app" data-path="${esc(p.person.path)}">Open in Plutomis</button>` : ""}<span class="small muted" role="status">${esc(S.copied ?? "")}</span></div>
      </div>
    </section>`;
  }

  function listOptions(lists) {
    const usable = lists.filter((l) => !l.feeds_active_campaign);
    const busy = lists.filter((l) => l.feeds_active_campaign);
    return `<option value="__new__">New list...</option>${usable.map((l) => `<option value="${esc(l.id)}">${esc(l.name)} (${esc(l.lead_count)})</option>`).join("")}${busy.length ? `<optgroup label="Used by a running campaign">${busy.map((l) => `<option value="${esc(l.id)}" disabled>${esc(l.name)}</option>`).join("")}</optgroup>` : ""}`;
  }

  function bulkCard(page) {
    const b = S.bulk;
    const savable = (S.features?.save_kinds ?? []).includes(page.kind);
    if (!savable) {
      return `<section class="card" data-testid="bulk-unsupported"><h2>${esc(kindLabel(page.kind))}</h2><p class="muted">${page.kind === "sales_search" ? "Sales Navigator searches cannot be saved from the browser yet. In Plutomis, make a Sales Navigator list with the same filters." : page.kind === "company_people" ? "A company's people page cannot be saved yet. Use a LinkedIn people search with the company as a filter instead." : "This kind of page cannot be saved yet."}</p></section>`;
    }
    const lists = S.lists ?? [];
    return `<section class="card" data-testid="bulk-card" aria-labelledby="b-h">
      <h2 id="b-h">Save to a Plutomis list</h2>
      <p class="muted small">${esc(kindLabel(page.kind))}${page.kind === "post" ? ". Plutomis saves the people who reacted to it." : "."}</p>
      ${b.error ? `<p class="note error" role="alert" data-testid="bulk-error">${esc(b.error)}</p>` : ""}
      ${b.result ? `<p class="note ok" role="status" data-testid="bulk-done">${esc(b.result.text)} <button class="link" data-action="open-app" data-path="${esc(b.result.path)}">Open the list</button></p>` : ""}
      <label class="field"><span>List</span><select id="t-list" aria-label="List">${listOptions(lists)}</select></label>
      <input id="t-newlist" type="text" placeholder="New list name" aria-label="New list name" maxlength="120" value="${esc(page.kind === "post" ? "Post reactions" : "LinkedIn search")} ${esc(today())}">
      <label class="field"><span>How many people</span><select id="t-count" aria-label="How many people">${TARGET_COUNTS.map((n) => `<option value="${n}" ${n === 100 ? "selected" : ""}>Up to ${n}</option>`).join("")}</select></label>
      <p class="small muted">Plutomis imports them on its servers through your connected LinkedIn account, at most 800 a run. Nothing is clicked or scrolled on this page, and nobody is contacted.</p>
      <div class="row end"><button class="primary" data-action="save-page" ${b.busy ? "disabled" : ""}>${b.busy ? "Starting" : "Save to list"}</button></div>
    </section>`;
  }

  function taskCard() {
    const t = S.task;
    const url = S.tab?.url && /^https?:/.test(S.tab.url) ? S.tab.url : null;
    const lead = S.person?.leads?.[0] ?? null;
    return `<section class="card" data-testid="task-card" aria-labelledby="t-h">
      <h2 id="t-h">Add a task</h2>
      ${t.error ? `<p class="note error" role="alert" data-testid="task-error">${esc(t.error)}</p>` : ""}
      ${t.result ? `<p class="note ok" role="status" data-testid="task-done">${esc(t.result)} <button class="link" data-action="open-app" data-path="/tasks">Open Tasks</button></p>` : ""}
      <label class="field"><span>Title</span><input id="t-title" type="text" maxlength="300" placeholder="${lead ? `Follow up with ${esc(lead.name)}` : "What needs doing?"}"></label>
      <label class="field"><span>Due</span><input id="t-due" type="date" min="${today()}"></label>
      ${url ? `<label class="check"><input type="checkbox" id="t-link" checked> <span class="clip">Link this page: ${esc(url)}</span></label>` : ""}
      ${lead ? `<label class="check"><input type="checkbox" id="t-lead" checked> <span>Link the lead ${esc(lead.name)}</span></label>` : ""}
      <div class="row end"><button class="primary" data-action="add-task" ${t.busy ? "disabled" : ""}>Add task</button></div>
    </section>`;
  }

  // ---- actions ----------------------------------------------------------------------------------------------------------------

  const val = (id) => root.querySelector(`#${id}`)?.value ?? "";
  const checked = (id) => !!root.querySelector(`#${id}`)?.checked;
  const openApp = (path) => chrome.tabs.create({ url: `${APP_ORIGIN}${path}` });

  async function pair() {
    S.pairError = null;
    const old = S.device;
    try {
      const res = await pairWithCode(mn, val("t-code"), deviceLabel(navigator));
      // the old token of a browser paired for meeting notes only stops working at once
      if (old?.token) await tools.forgetDevice().catch(() => {});
      await store.setDevice({ token: res.device_token, deviceId: res.device_id, workspace: res.workspace, pairedAt: Date.now(), scopes: res.scopes ?? [] });
      onPaired?.(res);
      await load();
    } catch (err) {
      S.pairError = err?.code === "invalid_code" ? "This code is not valid or has expired. Make a new one in Plutomis." : describeToolsError(err);
      render();
    }
  }

  async function connect(accountId) {
    S.connect = { busy: true, error: null, done: null, pending: null };
    // the permission prompt needs the click: ask before anything else is awaited
    const granted = await requestPermission(chrome.permissions, CONNECT_PERMISSION);
    if (!granted || !chrome.cookies) {
      S.connect = { busy: false, error: granted ? "Close and open this panel again, then press Connect." : "Chrome did not allow Plutomis to read your LinkedIn sign-in, so nothing was sent.", done: null, pending: null };
      return render();
    }
    S.perm.cookies = true;
    render();
    try {
      const out = await withLinkedInSession(chrome.cookies, (s) => tools.connectLinkedIn({ ...s, userAgent: navigator.userAgent, accountId }));
      if (!out.signedIn) {
        S.signedIn = false;
        S.connect = { busy: false, error: "You are not signed in to LinkedIn in this browser. Sign in to LinkedIn, then press Connect again.", done: null, pending: null };
        return render();
      }
      S.signedIn = true;
      afterConnect(out.result);
    } catch (err) {
      S.connect = { busy: false, error: describeToolsError(err), done: null, pending: null };
    }
    await loadAccounts();
    render();
  }

  function afterConnect(r) {
    if (r.result === "checkpoint") S.connect = { busy: false, error: null, done: null, pending: { id: r.pending_id, checkpoint: r.checkpoint, solvable: r.solvable } };
    else S.connect = { busy: false, error: null, done: r.result === "reconnected" ? `${r.account.name} is reconnected.` : r.matched_existing ? `${r.account.name} is connected again. Its campaigns and lists are unchanged.` : `${r.account.name} is connected.`, pending: null };
    void chrome.runtime.sendMessage({ type: "linkedin-changed" }).catch(() => {});
  }

  async function checkpoint(code) {
    const p = S.connect.pending;
    S.connect = { ...S.connect, busy: true, error: null };
    try {
      afterConnect(await tools.solveCheckpoint(p.id, code));
    } catch (err) {
      S.connect = { busy: false, error: describeToolsError(err), done: null, pending: err?.code === "wrong_code" ? p : null };
      clearAfter.add("t-cp");
    }
    await loadAccounts();
    render();
  }

  async function addToList() {
    const listId = val("t-list");
    S.action = { busy: true, result: null, error: null };
    render();
    try {
      const body = listId === "__new__" ? { url: S.tab.url, new_list_name: val("t-newlist") || `From LinkedIn ${today()}` } : { url: S.tab.url, lead_sheet_id: listId };
      const r = await tools.addToList(body);
      S.person = r.person;
      S.lists = (await tools.lists()).lists;
      S.action = { busy: false, result: r.added ? `Added to ${r.list.name}.` : `Already in ${r.list.name}.`, error: null };
      clearAfter.add("t-newlist").add("t-list");
    } catch (err) {
      S.action = { busy: false, result: null, error: describeToolsError(err) };
    }
    render();
  }

  async function addToCampaign() {
    const lead = S.person?.leads?.[0];
    S.action = { busy: true, result: null, error: null };
    render();
    try {
      const r = await tools.addToCampaign(lead.id, val("t-camp"));
      S.person = await tools.person({ url: S.tab.url });
      S.action = { busy: false, result: r.added ? `Added to ${r.campaign.name}. Nothing is sent until you ${r.campaign.status === "paused" ? "resume" : "start"} it.` : `Already in ${r.campaign.name}.`, error: null };
    } catch (err) {
      S.action = { busy: false, result: null, error: describeToolsError(err) };
    }
    render();
  }

  async function addNote() {
    const lead = S.person?.leads?.[0];
    S.action = { busy: true, result: null, error: null };
    try {
      await tools.addNote(lead.id, val("t-note"));
      S.person = await tools.person({ url: S.tab.url });
      S.action = { busy: false, result: "Note saved.", error: null };
      clearAfter.add("t-note");
    } catch (err) {
      S.action = { busy: false, result: null, error: describeToolsError(err) };
    }
    render();
  }

  async function savePageNow() {
    const listId = val("t-list");
    S.bulk = { ...S.bulk, busy: true, error: null, result: null };
    render();
    try {
      const body = { url: S.tab.url, target_count: Number(val("t-count")) || 100, ...(listId === "__new__" ? { new_list_name: val("t-newlist") } : { lead_sheet_id: listId }) };
      const r = await tools.savePage(body);
      S.bulk = { ...S.bulk, busy: false, result: { text: `Import started into ${r.list.name} (up to ${r.target_count} people). It runs in Plutomis; you can close this tab.`, path: r.list.path } };
      S.lists = null;
      clearAfter.add("t-newlist").add("t-list");
    } catch (err) {
      S.bulk = { ...S.bulk, busy: false, error: describeToolsError(err) };
    }
    render();
  }

  async function addTask() {
    S.task = { busy: true, result: null, error: null };
    const lead = S.person?.leads?.[0];
    const title = val("t-title").trim() || (lead ? `Follow up with ${lead.name}` : "");
    try {
      if (!title) throw Object.assign(new Error("Give the task a title."), { code: "x" });
      const r = await tools.createTask({ title, ...(val("t-due") ? { due_date: val("t-due") } : {}), ...(checked("t-link") ? { url: S.tab.url } : {}), ...(lead && checked("t-lead") ? { lead_id: lead.id } : {}) });
      S.task = { busy: false, result: `Task added${r.task.number ? ` (#${r.task.number})` : ""}.`, error: null };
      clearAfter.add("t-title").add("t-due");
    } catch (err) {
      S.task = { busy: false, result: null, error: describeToolsError(err) };
    }
    render();
  }

  root.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-action]");
    if (!el || el.disabled) return;
    const a = el.dataset.action;
    if (a === "pair") return pair();
    if (a === "reload") return load();
    if (a === "reload-page") return loadPage();
    if (a === "connect") return connect(el.dataset.account || undefined);
    if (a === "checkpoint-code") return checkpoint(val("t-cp").trim());
    if (a === "checkpoint-check") return checkpoint(null);
    if (a === "checkpoint-cancel") return ((S.connect = { busy: false, error: null, done: null, pending: null }), render());
    if (a === "open-linkedin") return chrome.tabs.create({ url: "https://www.linkedin.com/login" });
    if (a === "open-app") return openApp(el.dataset.path || "/");
    if (a === "open-panel") return openSidePanel();
    if (a === "allow-page") {
      S.perm.page = await requestPermission(chrome.permissions, PAGE_PERMISSION);
      render();
      return loadPage();
    }
    if (a === "add-list") return addToList();
    if (a === "add-campaign") return addToCampaign();
    if (a === "add-note") return addNote();
    if (a === "save-page") return savePageNow();
    if (a === "add-task") return addTask();
    if (a === "copy-booking") {
      try {
        await navigator.clipboard.writeText(`${APP_ORIGIN}${S.features.booking_path}`);
        S.copied = "Booking link copied.";
      } catch {
        S.copied = "Could not copy.";
      }
      render();
    }
  });
  root.addEventListener("change", async (e) => {
    if (e.target.id === "t-list") root.querySelector("#t-newlist")?.classList.toggle("hidden", e.target.value !== "__new__");
    if (e.target.id === "t-auto") {
      const on = e.target.checked;
      // reconnecting by itself needs the same permission as Connect: ask now, while the person is clicking
      if (on && !(await requestPermission(chrome.permissions, CONNECT_PERMISSION))) {
        e.target.checked = false;
        return;
      }
      await store.saveSettings({ autoReconnect: on });
      S.settings.autoReconnect = on;
    }
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.id === "t-code") void pair();
  });

  async function openSidePanel() {
    try {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
      if (mode === "popup") window.close();
    } catch {
      /* older Chrome: the person can open it from the side panel menu */
    }
  }

  return {
    load,
    async tabChanged() {
      const before = S.tab?.url;
      await refreshTab();
      if (S.gate === "ready" && S.tab?.url !== before) {
        for (const id of ["t-list", "t-newlist", "t-count", "t-note", "t-camp", "t-link", "t-lead"]) clearAfter.add(id);
        render();
        await loadPage();
      }
    },
    state: S,
  };
}
