import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { classifyLinkedInUrl, kindLabel } from "../src/core/linkedin.js";
import { CONNECT_PERMISSION, PAGE_PERMISSION, isNewLinkedInSession, isSignedInToLinkedIn, requestPermission, withLinkedInSession } from "../src/core/session.js";
import { AUTO_CHECK_EVERY_MS, AUTO_RETRY_EVERY_MS, accountsNeedingReconnect, autoReconnectDecision, describeToolsError, pageSection, shouldCheckNow, toolsGate } from "../src/core/tools-state.js";
import { createToolsApi } from "../src/core/tools-api.js";
import { ApiError } from "../src/core/api.js";
import { pairWithCode } from "../src/core/pairing.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/linkedin-pages.json", import.meta.url), "utf8"));
const LI_AT = "AQEDAR-fake-session-value-1234567890";

describe("LinkedIn page rules (same fixture as the server test)", () => {
  for (const c of fixture.cases) {
    it(`${c.url} -> ${c.kind}`, () => {
      const page = classifyLinkedInUrl(c.url);
      if (c.kind === null) return assert.equal(page, null);
      assert.equal(page?.kind, c.kind);
      for (const k of ["publicId", "memberId", "activityId", "listId", "slug"]) if (c[k] !== undefined) assert.equal(page[k], c[k], k);
    });
  }
  it("labels every kind in plain words", () => {
    for (const k of ["profile", "sales_profile", "search_people", "sales_search", "sales_list", "post", "event", "company_people", "other"]) assert.ok(kindLabel(k) && !/_/.test(kindLabel(k)));
  });
});

describe("what the tools show", () => {
  it("the gate: unpaired, off (404), pair again (403), error, ready", () => {
    assert.equal(toolsGate({ device: null }), "unpaired");
    assert.equal(toolsGate({ device: { token: "t" }, error: null }), "ready");
    assert.equal(toolsGate({ device: { token: "t" }, error: { status: 404 } }), "off");
    assert.equal(toolsGate({ device: { token: "t" }, error: { status: 401 } }), "unpaired");
    assert.equal(toolsGate({ device: { token: "t" }, error: { status: 403, code: "tools_not_allowed" } }), "repair");
    assert.equal(toolsGate({ device: { token: "t" }, error: { status: 0, code: "network" } }), "error");
  });
  it("the page part, from the address only", () => {
    assert.equal(pageSection("https://example.com/", { hasPagePermission: true }).area, "not_linkedin");
    assert.equal(pageSection("https://www.linkedin.com/in/x/", { hasPagePermission: false }).area, "needs_permission");
    assert.equal(pageSection("https://www.linkedin.com/in/x/", { hasPagePermission: true }).area, "person");
    assert.equal(pageSection("https://www.linkedin.com/search/results/people/?keywords=a", { hasPagePermission: true }).area, "bulk");
    assert.equal(pageSection("https://www.linkedin.com/feed/", { hasPagePermission: true }).area, "linkedin_other");
    assert.equal(pageSection(undefined, { hasPagePermission: true }).area, "not_linkedin");
  });
  it("plain error words", () => {
    assert.match(describeToolsError({ code: "network" }), /Cannot reach/);
    assert.equal(describeToolsError({ code: "x", message: "That list was not found" }), "That list was not found");
    assert.equal(describeToolsError({ code: "x", message: "Plutomis answered 500" }), "Something went wrong. Try again.");
  });
});

describe("auto-reconnect decisions", () => {
  const now = 1_800_000_000_000;
  const broken = { id: "a1", name: "Max", health: "needs_reconnect", can_reconnect: true, mine: true };
  const ok = { id: "a2", name: "Ok", health: "ok", can_reconnect: true, mine: true };
  const base = { autoReconnect: true, hasCookiePermission: true, signedIn: true, accounts: [ok, broken], attempts: {}, now };
  it("reconnects the SAME broken account only with the person's setting, the permission and a session", () => {
    assert.deepEqual(autoReconnectDecision(base), { action: "reconnect", account: broken });
    assert.equal(autoReconnectDecision({ ...base, autoReconnect: false }).action, "notify");
    assert.equal(autoReconnectDecision({ ...base, hasCookiePermission: false }).reason, "no_permission");
    assert.equal(autoReconnectDecision({ ...base, signedIn: false }).reason, "signed_out");
  });
  it("does not retry the same account within 6 hours", () => {
    assert.equal(autoReconnectDecision({ ...base, attempts: { a1: now - 1000 } }).reason, "recently_tried");
    assert.equal(autoReconnectDecision({ ...base, attempts: { a1: now - AUTO_RETRY_EVERY_MS } }).action, "reconnect");
  });
  it("nothing to do when every account is fine, and never a teammate's account", () => {
    assert.equal(autoReconnectDecision({ ...base, accounts: [ok] }).action, "none");
    assert.equal(autoReconnectDecision({ ...base, accounts: [{ ...broken, mine: false }] }).action, "none");
    assert.deepEqual(accountsNeedingReconnect([broken, { ...broken, id: "b", can_reconnect: false }]).map((a) => a.id), ["a1"]);
  });
  it("checks at most every 30 minutes, only on LinkedIn", () => {
    assert.equal(shouldCheckNow({ now, lastCheckAt: 0, url: "https://example.com/" }), false);
    assert.equal(shouldCheckNow({ now, lastCheckAt: 0, url: "https://www.linkedin.com/feed/" }), true);
    assert.equal(shouldCheckNow({ now, lastCheckAt: now - 60_000, url: "https://www.linkedin.com/feed/" }), false);
    assert.equal(shouldCheckNow({ now, lastCheckAt: now - AUTO_CHECK_EVERY_MS, url: "https://www.linkedin.com/feed/" }), true);
    assert.equal(shouldCheckNow({ now, lastCheckAt: now - 60_000, url: "https://www.linkedin.com/feed/", force: true }), true);
  });
});

describe("the LinkedIn session", () => {
  const jar = (cookies) => ({ calls: [], async get(q) { this.calls.push(q); return cookies[q.name] ? { name: q.name, value: cookies[q.name] } : null; } });
  it("asks for the narrowest permissions: www.linkedin.com, cookies only for Connect", () => {
    assert.deepEqual(PAGE_PERMISSION, { origins: ["https://www.linkedin.com/*"] });
    assert.deepEqual(CONNECT_PERMISSION, { permissions: ["cookies"], origins: ["https://www.linkedin.com/*"] });
  });
  it("hands li_at and li_a to the caller once and keeps nothing", async () => {
    const c = jar({ li_at: LI_AT, li_a: "li-a-value" });
    let seen = null;
    const out = await withLinkedInSession(c, async (s) => ((seen = s), "sent"));
    assert.deepEqual(out, { signedIn: true, result: "sent" });
    assert.deepEqual(seen, { accessToken: LI_AT, premiumToken: "li-a-value" });
    assert.ok(c.calls.every((q) => /^https:\/\/www\.linkedin\.com\//.test(q.url)));
  });
  it("does not call anything when signed out of LinkedIn", async () => {
    let called = false;
    assert.deepEqual(await withLinkedInSession(jar({}), async () => (called = true)), { signedIn: false });
    assert.equal(called, false);
    assert.equal(await isSignedInToLinkedIn(jar({})), false);
    assert.equal(await isSignedInToLinkedIn(jar({ li_at: LI_AT })), true);
  });
  it("a permission refusal or a broken API is a plain false", async () => {
    assert.equal(await requestPermission({ request: async () => false }, CONNECT_PERMISSION), false);
    assert.equal(await requestPermission({ request: async () => { throw new Error("no gesture"); } }, CONNECT_PERMISSION), false);
  });
  it("only a new li_at on linkedin.com counts as a sign-in", () => {
    assert.equal(isNewLinkedInSession({ removed: false, cookie: { name: "li_at", domain: ".www.linkedin.com" } }), true);
    assert.equal(isNewLinkedInSession({ removed: true, cookie: { name: "li_at", domain: ".www.linkedin.com" } }), false);
    assert.equal(isNewLinkedInSession({ removed: false, cookie: { name: "li_at", domain: ".evil-linkedin.com" } }), false);
    assert.equal(isNewLinkedInSession({ removed: false, cookie: { name: "JSESSIONID", domain: ".www.linkedin.com" } }), false);
  });
});

describe("tools API client", () => {
  const fakeFetch = (status, body) => {
    const calls = [];
    const f = async (url, init) => (calls.push({ url, init }), { ok: status < 400, status, json: async () => body });
    f.calls = calls;
    return f;
  };
  it("sends the cookie only in the body of the connect request, with the device token, never cookies or cache", async () => {
    const f = fakeFetch(200, { success: true, result: "connected" });
    const api = createToolsApi({ origin: "https://api.example.com/", getToken: async () => "gpmn_tok", fetchImpl: f });
    await api.connectLinkedIn({ accessToken: LI_AT, premiumToken: null, userAgent: "UA", accountId: "row-1" });
    const c = f.calls[0];
    assert.equal(c.url, "https://api.example.com/api/v1/extension/linkedin/connect");
    assert.equal(c.init.headers.authorization, "Bearer gpmn_tok");
    assert.equal(c.init.credentials, "omit");
    assert.equal(c.init.cache, "no-store");
    assert.deepEqual(JSON.parse(c.init.body), { access_token: LI_AT, user_agent: "UA", linkedin_account_id: "row-1" });
    assert.ok(!c.url.includes(LI_AT));
  });
  it("puts the page address in the query of a lookup and errors into ApiError", async () => {
    const f = fakeFetch(403, { success: false, error: { code: "tools_not_allowed", message: "Pair again" } });
    const api = createToolsApi({ origin: "https://api.example.com", getToken: async () => "t", fetchImpl: f });
    await assert.rejects(api.person({ url: "https://www.linkedin.com/in/a b/" }), (e) => e instanceof ApiError && e.status === 403 && e.code === "tools_not_allowed");
    assert.equal(f.calls[0].url, "https://api.example.com/api/v1/extension/people/lookup?url=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fa+b%2F");
  });
});

describe("pairing", () => {
  it("asks for the tools, and pairs without them when an older server refuses the field", async () => {
    const seen = [];
    const api = { exchange: async (code, label, scopes) => { seen.push(scopes); if (scopes) throw new ApiError(400, "invalid_request", "bad body"); return { device_token: "gpmn_x" }; } };
    assert.deepEqual(await pairWithCode(api, "ABCD-EFGH", "Chrome"), { device_token: "gpmn_x" });
    assert.deepEqual(seen, [["tools"], undefined]);
  });
  it("a wrong code is not retried", async () => {
    let n = 0;
    const api = { exchange: async () => { n++; throw new ApiError(400, "invalid_code", "nope"); } };
    await assert.rejects(pairWithCode(api, "X", "Chrome"), (e) => e.code === "invalid_code");
    assert.equal(n, 1);
  });
});
