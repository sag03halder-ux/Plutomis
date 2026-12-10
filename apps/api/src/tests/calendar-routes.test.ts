/**
 * /api/v1/calendar/*: the OAuth start and callback (state, PKCE, single use, expiry, tampering, browser binding, scope
 * checks), listing, tenant isolation, roles, disconnect, calendar selection and the connection test, all against the fake
 * Google and an in-memory store. The SQL store is covered by calendar-realdb.test.ts.
 */
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import cookie from "@fastify/cookie";

vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (req: any) => {
        req.workspace = { id: req.headers["x-workspace-id"] ?? "ws-1", role: req.headers["x-role"] ?? "member" };
    },
}));
vi.mock("../lib/workspace-role.js", () => ({
    resolveWorkspaceAccess: async (userId: string) => (userId === "u-removed" ? null : { role: "member", source: "table" }),
}));

import calendarRoutes from "../routes/calendar/index.js";
import { FakeGoogle, FAKE_SCOPES_A } from "./helpers/fake-google.js";
import { MemoryCalendarStore } from "./helpers/memory-calendar-store.js";
import { setCalendarStoreForTests, sha256Hex } from "../services/calendar/token-store.js";
import { clearCalendarProviders, registerCalendarProvider } from "../services/calendar/provider.js";
import { GoogleCalendarProvider } from "../services/calendar/providers/google.js";
import { getCalendarConfig, SCOPES_OPTION_B } from "../services/calendar/config.js";
import { BINDER_COOKIE, MAX_OPEN_STATES_PER_USER } from "../services/calendar/connections.service.js";

const EMAIL = "host@example.com";
const REDIRECT = "https://api.test/api/v1/calendar/google/callback";
const CALLBACK = "/api/v1/calendar/google/callback";
const ENV = { ...process.env };

let app: any;
let google: FakeGoogle;
let store: MemoryCalendarStore;
let restoreFetch: () => void;
let logLines: string[] = [];

const hdr = (user = "u1", ws = "ws-1", role = "member") => ({ "x-user": user, "x-workspace-id": ws, "x-role": role });

beforeAll(async () => {
    app = Fastify({ logger: { level: "info", stream: { write: (l: string) => { logLines.push(l); } } } });
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async (request: any, reply: any) => {
        const u = request.headers["x-user"];
        if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "No active session found" } });
        request.auth = { userId: u };
    });
    await app.register(cookie);
    await app.register(calendarRoutes);
    await app.ready();
});
afterAll(async () => { await app.close(); });

function configure(over: Record<string, string | undefined> = {}) {
    process.env = { ...ENV, NODE_ENV: "test", CALENDAR_GOOGLE_ENABLED: "true", GOOGLE_OAUTH_CLIENT_ID: google.clientId, GOOGLE_OAUTH_CLIENT_SECRET: google.clientSecret, GOOGLE_OAUTH_REDIRECT_URI: REDIRECT, APP_URL: "https://app.test", ...over } as any;
    for (const k of Object.keys(over)) if (over[k] === undefined) delete process.env[k];
}

beforeEach(() => {
    google = new FakeGoogle();
    google.addAccount(EMAIL);
    store = new MemoryCalendarStore();
    setCalendarStoreForTests(store);
    restoreFetch = google.install();
    configure();
    clearCalendarProviders();
    logLines = [];
});
afterEach(() => {
    restoreFetch();
    process.env = { ...ENV };
    setCalendarStoreForTests(null);
    clearCalendarProviders();
});

async function start(over: { user?: string; ws?: string; role?: string; body?: any; origin?: string } = {}) {
    const res = await app.inject({ method: "POST", url: "/api/v1/calendar/google/start", headers: { ...hdr(over.user, over.ws, over.role), ...(over.origin ? { origin: over.origin } : {}) }, payload: over.body ?? {} });
    if (res.statusCode !== 200) return { res } as any;
    const url = new URL(res.json().data.url);
    const setCookie = res.cookies.find((c: any) => c.name === BINDER_COOKIE);
    return { res, url, state: url.searchParams.get("state")!, challenge: url.searchParams.get("code_challenge")!, binder: setCookie?.value as string, setCookie };
}

const callback = (q: Record<string, string>, binder?: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: `${CALLBACK}?${new URLSearchParams(q).toString()}`, headers, cookies: binder ? { [BINDER_COOKIE]: binder } : undefined });

const location = (res: any) => new URL(res.headers.location as string);

/** Starts, consents at "Google", and returns the callback response. */
async function connect(over: { user?: string; ws?: string; email?: string; scopes?: string[]; origin?: string } = {}) {
    const s = await start({ user: over.user, ws: over.ws, origin: over.origin });
    const code = google.issueCode(over.email ?? EMAIL, { codeChallenge: s.challenge, redirectUri: REDIRECT, scopes: over.scopes });
    const res = await callback({ code, state: s.state }, s.binder);
    return { s, code, res };
}

describe("disabled and not configured", () => {
    it("answers 503 with a clear code on every route while the connector is off", async () => {
        configure({ CALENDAR_GOOGLE_ENABLED: "false" });
        const calls: [string, string, any?][] = [
            ["GET", "/api/v1/calendar/connections"],
            ["POST", "/api/v1/calendar/google/start", {}],
            ["POST", "/api/v1/calendar/connections/x/disconnect"],
            ["GET", "/api/v1/calendar/connections/x/calendars"],
            ["PATCH", "/api/v1/calendar/calendars/x", { selected_for_availability: true }],
            ["POST", "/api/v1/calendar/connections/x/test"],
        ];
        for (const [method, url, payload] of calls) {
            const res = await app.inject({ method: method as any, url, headers: hdr(), payload });
            expect(res.statusCode, `${method} ${url}`).toBe(503);
            expect(res.json().error.code).toBe("calendar_disabled");
            expect(res.json().error.message).toMatch(/not enabled/);
        }
        const cb = await callback({ code: "x".repeat(10), state: "y".repeat(40) });
        expect(cb.statusCode).toBe(302);
        expect(location(cb).searchParams.get("reason")).toBe("disabled");
    });

    it("answers 503 calendar_not_configured when enabled without the OAuth client", async () => {
        configure({ GOOGLE_OAUTH_CLIENT_SECRET: undefined });
        const res = await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: hdr() });
        expect(res.statusCode).toBe(503);
        expect(res.json().error.code).toBe("calendar_not_configured");
    });

    it("requires a session and a workspace like every other route", async () => {
        const res = await app.inject({ method: "GET", url: "/api/v1/calendar/connections" });
        expect(res.statusCode).toBe(401);
    });
});

describe("POST /google/start", () => {
    it("returns the Google URL with state, PKCE S256, offline access, consent and the option A scopes", async () => {
        const s = await start();
        expect(s.res.statusCode).toBe(200);
        expect(s.url.origin + s.url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
        const p = s.url.searchParams;
        expect(p.get("client_id")).toBe(google.clientId);
        expect(p.get("redirect_uri")).toBe(REDIRECT);
        expect(p.get("response_type")).toBe("code");
        expect(p.get("access_type")).toBe("offline");
        expect(p.get("prompt")).toBe("consent");
        expect(p.get("include_granted_scopes")).toBe("true");
        expect(p.get("code_challenge_method")).toBe("S256");
        expect(p.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(p.get("state")!.length).toBeGreaterThanOrEqual(43);
        expect(p.get("scope")!.split(" ")).toEqual(FAKE_SCOPES_A);
        expect(s.res.json().data.expires_in).toBe(600);
    });

    it("sets scopes from GOOGLE_CALENDAR_SCOPES (option B, short names allowed)", async () => {
        configure({ GOOGLE_CALENDAR_SCOPES: "calendar.events, calendar.freebusy calendar.calendarlist.readonly" });
        const s = await start();
        expect(s.url.searchParams.get("scope")!.split(" ")).toEqual(SCOPES_OPTION_B);
        expect(getCalendarConfig().scopes).toEqual(SCOPES_OPTION_B);
    });

    it("stores only a hash of the state and an encrypted-at-rest verifier slot, bound to the user and workspace", async () => {
        const s = await start({ user: "u7", ws: "ws-9" });
        expect(store.states.size).toBe(1);
        const row = [...store.states.values()][0];
        expect(row.stateHash).toBe(sha256Hex(s.state));
        expect(JSON.stringify([...store.states.values()])).not.toContain(s.state);
        expect(row.userId).toBe("u7");
        expect(row.workspaceId).toBe("ws-9");
        expect(createHash("sha256").update(row.codeVerifier).digest("base64url")).toBe(s.challenge);
        expect(row.expiresAt - Date.now()).toBeLessThanOrEqual(600_000);
    });

    it("sets a browser-binding cookie that is HttpOnly and scoped to the callback path", async () => {
        const s = await start();
        expect(s.setCookie.httpOnly).toBe(true);
        expect(s.setCookie.path).toBe(CALLBACK);
        expect(s.setCookie.secure).toBe(true);
        expect(String(s.setCookie.sameSite).toLowerCase()).toBe("none");
        expect(s.setCookie.maxAge).toBe(600);
        expect([...store.states.values()][0].binderHash).toBe(sha256Hex(s.binder));
    });

    it("keeps return_to a local path and the return origin on the allow-list", async () => {
        for (const bad of ["https://evil.test/x", "//evil.test", "/\\evil.test", "javascript:alert(1)", "/a\nb", "x".repeat(300)]) {
            const s = await start({ body: bad.length > 200 ? {} : { return_to: bad } });
            if (s.res.statusCode === 200) expect([...store.states.values()].pop()!.redirectPath).toBe("/settings?tab=calendar");
            else expect(s.res.statusCode).toBe(400);
        }
        await start({ body: { return_to: "/settings?tab=calendar&x=1" } });
        expect([...store.states.values()].pop()!.redirectPath).toBe("/settings?tab=calendar&x=1");
        await start({ origin: "https://evil.test" });
        expect([...store.states.values()].pop()!.redirectOrigin).toBeNull();
        await start({ origin: "https://app.test" });
        expect([...store.states.values()].pop()!.redirectOrigin).toBe("https://app.test");
    });

    it("rejects unknown body fields with violations, viewers with 403, and too many open attempts with 429", async () => {
        const bad = await start({ body: { redirect: "x" } });
        expect(bad.res.statusCode).toBe(400);
        expect(bad.res.json().violations.length).toBeGreaterThan(0);
        const viewer = await start({ role: "viewer" });
        expect(viewer.res.statusCode).toBe(403);
        expect(viewer.res.json().error.code).toBe("read_only");
        for (let i = 0; i < MAX_OPEN_STATES_PER_USER; i++) expect((await start()).res.statusCode).toBe(200);
        const limited = await start();
        expect(limited.res.statusCode).toBe(429);
        expect((await start({ user: "someone-else" })).res.statusCode).toBe(200);
    });
});

describe("GET /google/callback", () => {
    it("connects: exchanges the code with the PKCE verifier, stores tokens, lists calendars, redirects with the flag", async () => {
        const { s, res } = await connect();
        expect(res.statusCode).toBe(302);
        const loc = location(res);
        expect(loc.origin + loc.pathname).toBe("https://app.test/settings");
        expect(loc.searchParams.get("tab")).toBe("calendar");
        expect(loc.searchParams.get("calendar")).toBe("connected");
        expect(res.headers["cache-control"]).toBe("no-store");
        const exchange = google.requests.find((r) => r.path === "/token")!;
        expect(exchange.body.grant_type).toBe("authorization_code");
        expect(createHash("sha256").update(exchange.body.code_verifier).digest("base64url")).toBe(s.challenge);
        expect(exchange.body.redirect_uri).toBe(REDIRECT);
        const [row] = [...store.rows.values()];
        expect(row).toMatchObject({ workspaceId: "ws-1", userId: "u1", provider: "google", accountEmail: EMAIL, status: "active" });
        expect(row.refreshToken).toBe(google.refreshTokenOf(EMAIL));
        expect(row.scopes).toEqual(FAKE_SCOPES_A);
        const cals = await store.listCalendars("ws-1", row.id);
        expect(cals.length).toBe(1);
        expect(cals[0]).toMatchObject({ externalId: EMAIL, isPrimary: true, selectedForAvailability: true, selectedForBooking: true });
        // the cookie is cleared
        expect(res.cookies.some((c: any) => c.name === BINDER_COOKIE && (c.value === "" || c.expires))).toBe(true);
    });

    it("needs no session: the connection belongs to the user and workspace of the state, whatever the request claims", async () => {
        const s = await start({ user: "u1", ws: "ws-1" });
        const code = google.issueCode(EMAIL, { codeChallenge: s.challenge, redirectUri: REDIRECT });
        const res = await callback({ code, state: s.state, workspace_id: "ws-evil" }, s.binder, { "x-workspace-id": "ws-evil", "x-user": "attacker" });
        expect(location(res).searchParams.get("calendar")).toBe("connected");
        const [row] = [...store.rows.values()];
        expect(row.workspaceId).toBe("ws-1");
        expect(row.userId).toBe("u1");
    });

    it("state is single use: a replay is refused and no second code exchange happens", async () => {
        const s = await start();
        const code = google.issueCode(EMAIL, { codeChallenge: s.challenge, redirectUri: REDIRECT });
        expect(location(await callback({ code, state: s.state }, s.binder)).searchParams.get("calendar")).toBe("connected");
        const exchanges = google.count("POST oauth2/token");
        const again = location(await callback({ code, state: s.state }, s.binder));
        expect(again.searchParams.get("calendar")).toBe("error");
        expect(again.searchParams.get("reason")).toBe("state_used");
        expect(google.count("POST oauth2/token")).toBe(exchanges);
        expect(store.rows.size).toBe(1);
    });

    it("two concurrent callbacks with the same state: exactly one wins", async () => {
        const s = await start();
        const code = google.issueCode(EMAIL, { codeChallenge: s.challenge, redirectUri: REDIRECT });
        const results = await Promise.all([callback({ code, state: s.state }, s.binder), callback({ code, state: s.state }, s.binder)]);
        const reasons = results.map((r) => location(r).searchParams.get("calendar") + ":" + (location(r).searchParams.get("reason") ?? ""));
        expect(reasons.sort()).toEqual(["connected:", "error:state_used"]);
        expect(google.count("POST oauth2/token")).toBe(1);
    });

    it("an expired state is refused", async () => {
        const s = await start();
        const code = google.issueCode(EMAIL, { codeChallenge: s.challenge, redirectUri: REDIRECT });
        store.now = () => Date.now() + 11 * 60_000;
        const loc = location(await callback({ code, state: s.state }, s.binder));
        expect(loc.searchParams.get("reason")).toBe("state_expired");
        expect(google.count("POST oauth2/token")).toBe(0);
        expect(store.rows.size).toBe(0);
    });

    it("a tampered, truncated, missing or invented state is refused before Google is contacted", async () => {
        const s = await start();
        const code = google.issueCode(EMAIL, { codeChallenge: s.challenge, redirectUri: REDIRECT });
        const flipped = s.state.slice(0, -1) + (s.state.endsWith("A") ? "B" : "A");
        for (const state of [flipped, s.state.slice(0, 10), "", "z".repeat(43), `${s.state}x`]) {
            const loc = location(await callback(state ? { code, state } : { code }, s.binder));
            expect(loc.searchParams.get("calendar")).toBe("error");
            expect(loc.searchParams.get("reason")).toBe("invalid_state");
        }
        expect(google.requests.length).toBe(0);
        // the real state still works afterwards (a failed guess does not burn it)
        expect(location(await callback({ code, state: s.state }, s.binder)).searchParams.get("calendar")).toBe("connected");
    });

    it("PKCE: a code bound to a different challenge cannot be exchanged", async () => {
        const s = await start();
        const wrong = createHash("sha256").update("someone-elses-verifier").digest("base64url");
        const code = google.issueCode(EMAIL, { codeChallenge: wrong, redirectUri: REDIRECT });
        const loc = location(await callback({ code, state: s.state }, s.binder));
        expect(loc.searchParams.get("reason")).toBe("exchange_failed");
        expect(store.rows.size).toBe(0);
    });

    it("browser binding: no cookie or someone else's cookie is refused, and the state is burned without a code exchange", async () => {
        const a = await start();
        const codeA = google.issueCode(EMAIL, { codeChallenge: a.challenge, redirectUri: REDIRECT });
        expect(location(await callback({ code: codeA, state: a.state })).searchParams.get("reason")).toBe("browser_mismatch");
        const b = await start();
        const codeB = google.issueCode(EMAIL, { codeChallenge: b.challenge, redirectUri: REDIRECT });
        expect(location(await callback({ code: codeB, state: b.state }, a.binder)).searchParams.get("reason")).toBe("browser_mismatch");
        expect(google.count("POST oauth2/token")).toBe(0);
        expect(store.rows.size).toBe(0);
        // the attacker cannot retry with the right cookie later: the state was consumed
        expect(location(await callback({ code: codeB, state: b.state }, b.binder)).searchParams.get("reason")).toBe("state_used");
    });

    it("access_denied from Google and a user who lost workspace access are reported without storing anything", async () => {
        const s = await start();
        const loc = location(await callback({ error: "access_denied", state: s.state }, s.binder));
        expect(loc.searchParams.get("reason")).toBe("access_denied");
        const r = await start({ user: "u-removed" });
        const code = google.issueCode(EMAIL, { codeChallenge: r.challenge, redirectUri: REDIRECT });
        expect(location(await callback({ code, state: r.state }, r.binder)).searchParams.get("reason")).toBe("no_access");
        expect(store.rows.size).toBe(0);
        expect(google.count("POST oauth2/token")).toBe(0);
    });

    it("a grant missing a needed scope is revoked at Google and not kept", async () => {
        const { res } = await connect({ scopes: [FAKE_SCOPES_A[0], FAKE_SCOPES_A[2]] }); // free/busy unticked
        expect(location(res).searchParams.get("reason")).toBe("missing_scopes");
        expect(google.count("POST oauth2/revoke")).toBe(1);
        expect(store.rows.size).toBe(0);
        expect(google.refreshTokenOf(EMAIL)).toBeNull();
    });

    it("reconnecting the same account updates the one connection and keeps the calendar choices", async () => {
        await connect();
        const [first] = [...store.rows.values()];
        const cal = (await store.listCalendars("ws-1", first.id))[0];
        await store.updateCalendarSelection("ws-1", cal.id, { selectedForAvailability: false });
        await store.markRevoked("ws-1", first.id, "auth_revoked");
        await connect();
        expect(store.rows.size).toBe(1);
        const row = store.rows.get(first.id)!;
        expect(row.status).toBe("active");
        expect(row.refreshToken).toBeTruthy();
        expect((await store.listCalendars("ws-1", first.id))[0].selectedForAvailability).toBe(false);
    });

    it("returns to an allow-listed origin, never to one taken from the request", async () => {
        configure({ CALENDAR_ALLOWED_RETURN_ORIGINS: "https://acme.example.com" });
        expect(location((await connect({ origin: "https://acme.example.com" })).res).origin).toBe("https://acme.example.com");
        expect(location((await connect({ origin: "https://evil.test" })).res).origin).toBe("https://app.test");
    });

    it("does not log the code, the state or any token", async () => {
        const { s, code } = await connect();
        await callback({ code: "4/0Abad-code-value", state: s.state }, s.binder); // replay with another code, as an error path
        const dump = logLines.join("\n");
        expect(logLines.length).toBeGreaterThan(0); // the start requests were logged, so the check below is not vacuous
        expect(dump).not.toContain("/google/callback");
        expect(dump).not.toContain(code);
        expect(dump).not.toContain(s.state);
        expect(dump).not.toContain("4/0Abad-code-value");
        expect(dump).not.toContain("ya29");
        expect(dump).not.toContain(google.refreshTokenOf(EMAIL)!);
        expect(dump).not.toContain(google.clientSecret);
    });
});

describe("connections, tenant isolation and roles", () => {
    async function seed() {
        await connect({ user: "u1", ws: "ws-1", email: EMAIL });
        google.addAccount("other@example.com");
        await connect({ user: "u2", ws: "ws-1", email: "other@example.com" });
        google.addAccount("foreign@example.com");
        await connect({ user: "u9", ws: "ws-2", email: "foreign@example.com" });
        const byUser = (u: string) => [...store.rows.values()].find((r) => r.userId === u)!;
        return { mine: byUser("u1"), teammate: byUser("u2"), foreign: byUser("u9") };
    }

    it("lists my connections only; owners and admins see the workspace; never a token", async () => {
        const { mine, teammate } = await seed();
        const own = (await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: hdr("u1") })).json().data.connections;
        expect(own.map((c: any) => c.id)).toEqual([mine.id]);
        expect(own[0]).toMatchObject({ account_email: EMAIL, status: "active", needs_reconnect: false, is_mine: true, calendar_count: 1, provider: "google" });
        const admin = (await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: hdr("u1", "ws-1", "admin") })).json().data.connections;
        expect(admin.map((c: any) => c.id).sort()).toEqual([mine.id, teammate.id].sort());
        expect(admin.find((c: any) => c.id === teammate.id).is_mine).toBe(false);
        const raw = JSON.stringify([own, admin]);
        expect(raw).not.toContain("ya29");
        expect(raw).not.toContain(google.refreshTokenOf(EMAIL)!);
        expect(raw).not.toMatch(/token/i);
    });

    it("shows a connection Google revoked as needing a reconnect, and hides one the user disconnected", async () => {
        const { mine, teammate } = await seed();
        await store.markRevoked("ws-1", mine.id, "auth_revoked");
        const own = (await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: hdr("u1") })).json().data.connections;
        expect(own[0]).toMatchObject({ id: mine.id, status: "revoked", needs_reconnect: true, last_error: "auth_revoked" });
        await store.markRevoked("ws-1", teammate.id, "user_disconnect");
        const t = (await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: hdr("u2") })).json().data.connections;
        expect(t).toEqual([]);
    });

    it("a connection or calendar from another workspace, and a missing one, answer the same 404", async () => {
        const { foreign } = await seed();
        const foreignCal = (await store.listCalendars("ws-2", foreign.id))[0];
        const missing = "00000000-0000-4000-8000-000000000000";
        const attempts = (connId: string, calId: string): [string, string, any][] => [
            ["GET", `/api/v1/calendar/connections/${connId}/calendars`, undefined],
            ["POST", `/api/v1/calendar/connections/${connId}/disconnect`, undefined],
            ["POST", `/api/v1/calendar/connections/${connId}/test`, undefined],
            ["PATCH", `/api/v1/calendar/calendars/${calId}`, { selected_for_availability: false }],
        ];
        const foreignRes: any[] = [];
        const missingRes: any[] = [];
        for (const [method, url, payload] of attempts(foreign.id, foreignCal.id)) foreignRes.push(await app.inject({ method: method as any, url, headers: hdr("u1", "ws-1", "admin"), payload }));
        for (const [method, url, payload] of attempts(missing, missing)) missingRes.push(await app.inject({ method: method as any, url, headers: hdr("u1", "ws-1", "admin"), payload }));
        expect(foreignRes.map((r) => r.statusCode)).toEqual([404, 404, 404, 404]);
        expect(foreignRes.map((r) => r.json())).toEqual(missingRes.map((r) => r.json()));
        // nothing happened to the foreign connection
        expect(store.rows.get(foreign.id)!.status).toBe("active");
        expect(store.rows.get(foreign.id)!.refreshToken).toBeTruthy();
        expect(google.count("POST oauth2/revoke")).toBe(0);
    });

    it("a member cannot see or touch a teammate's connection; an admin may read and disconnect it but not change or test it", async () => {
        const { teammate } = await seed();
        const tCal = (await store.listCalendars("ws-1", teammate.id))[0];
        for (const [method, url, payload] of [
            ["GET", `/api/v1/calendar/connections/${teammate.id}/calendars`, undefined],
            ["POST", `/api/v1/calendar/connections/${teammate.id}/test`, undefined],
            ["POST", `/api/v1/calendar/connections/${teammate.id}/disconnect`, undefined],
            ["PATCH", `/api/v1/calendar/calendars/${tCal.id}`, { selected_for_availability: false }],
        ] as const) {
            expect((await app.inject({ method: method as any, url, headers: hdr("u1"), payload })).statusCode, `member ${method} ${url}`).toBe(404);
        }
        const adminHdr = hdr("u1", "ws-1", "admin");
        expect((await app.inject({ method: "GET", url: `/api/v1/calendar/connections/${teammate.id}/calendars`, headers: adminHdr })).statusCode).toBe(200);
        expect((await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${teammate.id}/test`, headers: adminHdr })).statusCode).toBe(404);
        expect((await app.inject({ method: "PATCH", url: `/api/v1/calendar/calendars/${tCal.id}`, headers: adminHdr, payload: { selected_for_availability: false } })).statusCode).toBe(404);
        expect((await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${teammate.id}/disconnect`, headers: adminHdr })).statusCode).toBe(200);
    });

    it("viewers can read their calendars but cannot connect, disconnect, test or change anything", async () => {
        const { mine } = await seed();
        const cal = (await store.listCalendars("ws-1", mine.id))[0];
        const v = hdr("u1", "ws-1", "viewer");
        expect((await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: v })).statusCode).toBe(200);
        expect((await app.inject({ method: "GET", url: `/api/v1/calendar/connections/${mine.id}/calendars`, headers: v })).statusCode).toBe(200);
        for (const [method, url, payload] of [
            ["POST", "/api/v1/calendar/google/start", {}],
            ["POST", `/api/v1/calendar/connections/${mine.id}/disconnect`, undefined],
            ["POST", `/api/v1/calendar/connections/${mine.id}/test`, undefined],
            ["PATCH", `/api/v1/calendar/calendars/${cal.id}`, { selected_for_availability: false }],
        ] as const) {
            const res = await app.inject({ method: method as any, url, headers: v, payload });
            expect(res.statusCode, `${method} ${url}`).toBe(403);
            expect(res.json().error.code).toBe("read_only");
        }
        expect(store.rows.get(mine.id)!.status).toBe("active");
    });
});

describe("calendars", () => {
    it("lists a connection's calendars and toggles the two selections", async () => {
        google.accounts.get(EMAIL)!.calendars.push(
            { id: "team@group.calendar.google.com", summary: "Team", accessRole: "reader", timeZone: "UTC" },
            { id: "shared@example.com", summary: "Shared", accessRole: "writer", timeZone: "UTC" },
        );
        await connect();
        const [conn] = [...store.rows.values()];
        const list = (await app.inject({ method: "GET", url: `/api/v1/calendar/connections/${conn.id}/calendars`, headers: hdr() })).json().data.calendars;
        expect(list.map((c: any) => c.summary)).toEqual([EMAIL, "Shared", "Team"]);
        expect(list[0]).toMatchObject({ is_primary: true, selected_for_availability: true, selected_for_booking: true, can_create_events: true });
        const team = list.find((c: any) => c.summary === "Team");
        expect(team).toMatchObject({ selected_for_availability: false, selected_for_booking: false, can_create_events: false });
        const on = await app.inject({ method: "PATCH", url: `/api/v1/calendar/calendars/${team.id}`, headers: hdr(), payload: { selected_for_availability: true } });
        expect(on.statusCode).toBe(200);
        expect(on.json().data.calendar.selected_for_availability).toBe(true);
        const off = await app.inject({ method: "PATCH", url: `/api/v1/calendar/calendars/${list[0].id}`, headers: hdr(), payload: { selected_for_booking: false } });
        expect(off.json().data.calendar).toMatchObject({ selected_for_booking: false, selected_for_availability: true });
        const shared = list.find((c: any) => c.summary === "Shared");
        const sharedOn = await app.inject({ method: "PATCH", url: `/api/v1/calendar/calendars/${shared.id}`, headers: hdr(), payload: { selected_for_booking: true } });
        expect(sharedOn.json().data.calendar.selected_for_booking).toBe(true);
    });

    it("refuses meetings on a read-only calendar and bad bodies, with violations", async () => {
        google.accounts.get(EMAIL)!.calendars.push({ id: "ro@example.com", summary: "RO", accessRole: "freeBusyReader", timeZone: "UTC" });
        await connect();
        const [conn] = [...store.rows.values()];
        const ro = (await store.listCalendars("ws-1", conn.id)).find((c) => c.summary === "RO")!;
        const res = await app.inject({ method: "PATCH", url: `/api/v1/calendar/calendars/${ro.id}`, headers: hdr(), payload: { selected_for_booking: true } });
        expect(res.statusCode).toBe(400);
        expect(res.json().violations[0].field).toBe("selected_for_booking");
        for (const payload of [{}, { selected_for_availability: "yes" }, { summary: "renamed" }]) {
            const bad = await app.inject({ method: "PATCH", url: `/api/v1/calendar/calendars/${ro.id}`, headers: hdr(), payload });
            expect(bad.statusCode).toBe(400);
        }
    });
});

describe("disconnect", () => {
    it("revokes at Google, deletes every token and the calendar list, marks the row revoked, and later calls fail", async () => {
        await connect();
        const [conn] = [...store.rows.values()];
        const refresh = google.refreshTokenOf(EMAIL)!;
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/disconnect`, headers: hdr() });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toEqual({ id: conn.id, status: "revoked", google_revoked: true });
        const revoke = google.requests.find((r) => r.path === "/revoke")!;
        expect(revoke.body.token).toBe(refresh);
        const row = store.rows.get(conn.id)!;
        expect(row).toMatchObject({ status: "revoked", refreshToken: null, accessToken: null, accessTokenExpiresAt: null, lastError: "user_disconnect" });
        expect(row.revokedAt).toBeInstanceOf(Date);
        expect(await store.listCalendars("ws-1", conn.id)).toEqual([]);
        expect(google.refreshTokenOf(EMAIL)).toBeNull(); // Google no longer honours it
        expect(JSON.stringify(row)).not.toContain(refresh);
        const list = (await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: hdr() })).json().data.connections;
        expect(list).toEqual([]);
        // and the provider refuses the connection
        const provider = new GoogleCalendarProvider({ store, fetchImpl: google.fetch as any });
        await expect(provider.listCalendars({ id: conn.id, workspaceId: "ws-1", userId: "u1", provider: "google", accountEmail: EMAIL })).rejects.toMatchObject({ code: "auth_revoked" });
    });

    it("retries the revoke once, so one failed call does not leave the grant at Google", async () => {
        await connect();
        const [conn] = [...store.rows.values()];
        google.failNext("POST oauth2/revoke", { status: 500 }, 1); // the first try fails, the second succeeds
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/disconnect`, headers: hdr() });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.google_revoked).toBe(true);
        expect(google.refreshTokenOf(EMAIL)).toBeNull();
    });

    it("still disconnects and wipes tokens when Google cannot be reached", async () => {
        await connect();
        const [conn] = [...store.rows.values()];
        google.failNext("POST oauth2/revoke", { status: 500 }, 2); // both tries fail
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/disconnect`, headers: hdr() });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.google_revoked).toBe(false);
        expect(store.rows.get(conn.id)).toMatchObject({ status: "revoked", refreshToken: null, accessToken: null });
        // a second disconnect is harmless
        expect((await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/disconnect`, headers: hdr() })).statusCode).toBe(200);
    });
});

describe("POST /connections/:id/test", () => {
    function register() {
        registerCalendarProvider(new GoogleCalendarProvider({ store, fetchImpl: google.fetch as any, sleep: async () => {}, random: () => 0 }));
    }

    it("reads free/busy for the next 24 hours on the selected calendars", async () => {
        register();
        await connect();
        const [conn] = [...store.rows.values()];
        const soon = new Date(Date.now() + 3 * 3600_000);
        google.seedEvent(EMAIL, { start: soon.toISOString(), end: new Date(soon.getTime() + 3600_000).toISOString(), summary: "Private thing" });
        google.seedEvent(EMAIL, { start: new Date(Date.now() + 48 * 3600_000).toISOString(), end: new Date(Date.now() + 49 * 3600_000).toISOString() });
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/test`, headers: hdr() });
        expect(res.statusCode).toBe(200);
        const data = res.json().data;
        expect(data).toMatchObject({ ok: true, calendars_checked: 1, busy_blocks: 1 });
        expect(Date.parse(data.window.to) - Date.parse(data.window.from)).toBe(24 * 3600_000);
        expect(JSON.stringify(data)).not.toContain("Private thing"); // counts only, no event text
        const sent = google.requests.find((r) => r.path === "/freeBusy")!.body;
        expect(sent.items).toEqual([{ id: EMAIL }]);
        expect(sent.timeZone).toBe("UTC");
    });

    it("reports a revoked grant as needing a reconnect and marks the connection", async () => {
        register();
        await connect();
        const [conn] = [...store.rows.values()];
        google.revokeGrant(EMAIL);
        await store.saveAccessToken("ws-1", conn.id, { accessToken: "stale", expiresAt: new Date(Date.now() - 1000) });
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/test`, headers: hdr() });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toMatchObject({ ok: false, needs_reconnect: true, error: { code: "auth_revoked" } });
        expect(store.rows.get(conn.id)!.status).toBe("revoked");
        const again = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/test`, headers: hdr() });
        expect(again.json().data).toMatchObject({ ok: false, needs_reconnect: true });
    });

    it("reports a Google outage as a failed test with the error code, not as a server error", async () => {
        register();
        await connect();
        const [conn] = [...store.rows.values()];
        google.failNext("POST /freeBusy", { status: 429, reason: "rateLimitExceeded" }, 99);
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/test`, headers: hdr() });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toMatchObject({ ok: false, error: { code: "rate_limited" } });
        expect(res.json().data.needs_reconnect).toBe(false);
    });

    it("explains when no provider is registered", async () => {
        await connect();
        const [conn] = [...store.rows.values()];
        const res = await app.inject({ method: "POST", url: `/api/v1/calendar/connections/${conn.id}/test`, headers: hdr() });
        expect(res.json().data).toMatchObject({ ok: false, error: { code: "invalid" } });
    });
});
