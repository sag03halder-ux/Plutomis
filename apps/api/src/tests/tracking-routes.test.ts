/**
 * /api/v1/t/* (public ingest) and /api/v1/tracking/* (sites, snippet, attribution reads), with the database stood in for.
 * Proves: ingest is off by default; the key, the registered-domain (Origin) check, DNT/GPC, bots, the body size cap and the rate limits;
 * nothing is written for a rejected request; the stored URL and IP are minimised; identify and form events reach the CRM and activity_events;
 * CORS lets customer websites call the public routes without credentials; site management is owner/admin only and tenant scoped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), resolvePerson: vi.fn(), findPersonIdentifiers: vi.fn(), recordActivity: vi.fn(), notify: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../auth/better-auth.js", () => ({ auth: { handler: vi.fn(), api: { getSession: vi.fn() } } }));
vi.mock("better-auth/node", () => ({ fromNodeHeaders: (h: Record<string, string>) => new Headers(h as any) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "admin" };
    },
}));
vi.mock("../services/crm/identity.service.js", () => ({ resolvePerson: mocks.resolvePerson, findPersonIdentifiers: mocks.findPersonIdentifiers, currentPersonId: async (_w: string, id: string) => id }));
vi.mock("../services/notify.service.js", () => ({ notify: mocks.notify }));
vi.mock("../services/activity.service.js", () => ({ recordActivity: mocks.recordActivity }));
vi.mock("../services/search-sources.service.js", () => ({ indexPerson: vi.fn(async () => undefined) }));

import { clearSiteCache, findSiteByKey } from "../services/tracking/sites.service.js";
import { ingestIdentify, resetIngestCounters } from "../services/tracking/ingest.service.js";

const KEY = "pk_" + "a".repeat(32);
const PERSON = "11111111-1111-4111-8111-111111111111";
const VID = "v".repeat(24);
const SID = "s".repeat(24);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const SITE = {
    id: "site-1", workspace_id: "ws-1", name: "Main", public_key: KEY, allowed_domains_json: JSON.stringify(["shop.test", "*.docs.test"]),
    is_enabled: 1, auto_capture_forms: 1, respect_dnt: 1, emit_page_events: 1, created_at: new Date("2026-01-01"), updated_at: new Date("2026-01-01"),
};
let siteRow: any = SITE;
const OTHER = "33333333-3333-4333-8333-333333333333";
let visitorRow: any = null;
const aged = (over: any = {}) => ({ id: "visitor-1", person_id: null, first_seen_at: new Date(Date.now() - 60_000), first_touch_json: null, last_touch_json: null, ...over });
const ENV = ["TRACKING_IP_RATE_PER_MIN", "TRACKING_MAX_NEW_PEOPLE_PER_DAY", "TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY", "TRACKING_MAX_SPILLED_PEOPLE_PER_DAY", "TRACKING_HIT_RETENTION_DAYS", "TRACKING_SITE_IDENTIFY_PER_MIN", "TRACKING_INGEST_ENABLED", "TRACKING_PUBLIC_URL", "TRACKING_HIT_RATE_PER_MIN", "TRACKING_IDENTIFY_RATE_PER_MIN", "TRACKING_SITE_RATE_PER_MIN"] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const k of ENV) { savedEnv[k] = process.env[k]; delete process.env[k]; }
    process.env.TRACKING_INGEST_ENABLED = "true";
    clearSiteCache();
    resetIngestCounters();
    siteRow = SITE;
    visitorRow = aged();
    mocks.findPersonIdentifiers.mockReset().mockResolvedValue([]);
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.queryOne.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM tracking_sites WHERE public_key")) return params[0] === KEY ? siteRow : null;
        if (sql.includes("FROM tracking_sites WHERE id = ?")) return params[0] === "site-1" && params[1] === "ws-1" ? siteRow : null;
        if (sql.includes("FROM tracking_visitors")) return visitorRow;
        if (sql.includes("FROM tracking_sessions")) return { id: "session-1", activity_emitted: 0 };
        if (sql.includes("FROM people WHERE id = ?")) return params[0] === PERSON && params[1] === "ws-1" ? { id: PERSON, workspace_id: "ws-1", merged_into: null, hidden: 0 } : null;
        return null;
    });
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    mocks.resolvePerson.mockReset().mockResolvedValue({ person_id: PERSON, created: true, conflict_person_ids: [], identifiers_attached: 1 });
    mocks.recordActivity.mockReset().mockResolvedValue({ id: "e1", created: true });
    mocks.notify.mockReset().mockResolvedValue({ success: true });
});
afterEach(() => {
    for (const k of ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});

async function app(opts: { cors?: boolean } = {}) {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
    fastify.decorate("posthog", { capture: vi.fn() });
    await fastify.register(rateLimit, { global: false });
    if (opts.cors) await fastify.register((await import("../plugins/cors.js")).default);
    await fastify.register((await import("../routes/tracking/index.js")).default);
    await fastify.ready();
    return fastify;
}

const hitBody = (over: any = {}) => ({ vid: VID, sid: SID, url: "https://shop.test/pricing?utm_source=news&utm_medium=email&email=a%40b.co#x", ref: "https://news.test/post?q=1", title: "Pricing", ...over });
const idBody = (over: any = {}) => ({ type: "form", vid: VID, sid: SID, email: "Lee@Acme.io", traits: { first_name: "Lee", company: "Acme" }, url: "https://shop.test/contact", eid: "evt12345678", form: { id: "contact", action: "/thanks" }, ...over });
const post = (a: any, path: string, body: unknown, headers: Record<string, string> = {}, ip = "203.0.113.9") =>
    a.inject({
        method: "POST", url: path, remoteAddress: ip,
        headers: { "content-type": "text/plain;charset=UTF-8", origin: "https://shop.test", "user-agent": UA, ...headers },
        payload: typeof body === "string" ? body : JSON.stringify(body),
    });
const writes = (re: RegExp) => mocks.execute.mock.calls.filter((c) => re.test(String(c[0])));

describe("ingest switch", () => {
    it("answers 404 for the script and every collect route unless TRACKING_INGEST_ENABLED=true, and writes nothing", async () => {
        const a = await app();
        for (const v of [undefined, "false", "1"]) {
            if (v === undefined) delete process.env.TRACKING_INGEST_ENABLED; else process.env.TRACKING_INGEST_ENABLED = v;
            expect((await a.inject({ method: "GET", url: "/api/v1/t/script.js" })).statusCode).toBe(404);
            expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody())).statusCode).toBe(404);
            expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(404);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
        await a.close();
    });
});

describe("script route", () => {
    it("serves the minified script with cache headers, an etag and a 304", async () => {
        const a = await app();
        const res = await a.inject({ method: "GET", url: "/api/v1/t/script.js" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("application/javascript");
        expect(res.headers["cache-control"]).toBe("public, max-age=3600");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
        expect(Buffer.byteLength(res.body)).toBeLessThan(5 * 1024);
        const again = await a.inject({ method: "GET", url: "/api/v1/t/script.js", headers: { "if-none-match": String(res.headers.etag) } });
        expect(again.statusCode).toBe(304);
        await a.close();
    });
});

describe("page hits", () => {
    it("stores a hit for a registered origin: 204, minimised URL and referrer, truncated IP, server time", async () => {
        const a = await app();
        const res = await post(a, `/api/v1/t/${KEY}/hit`, hitBody());
        expect(res.statusCode).toBe(204);
        expect(res.body).toBe("");
        const hit = writes(/INSERT INTO tracking_hits/)[0]!;
        const [ws, site, visitor, session, occurredAt, url, referrer, title] = hit[1] as any[];
        expect([ws, site, visitor, session, title]).toEqual(["ws-1", "site-1", "visitor-1", "session-1", "Pricing"]);
        expect(url).toBe("https://shop.test/pricing?utm_source=news&utm_medium=email");
        expect(url).not.toMatch(/email=|#x/);
        expect(referrer).toBe("https://news.test/post");
        expect(occurredAt).toBeInstanceOf(Date);
        const sessionInsert = writes(/INSERT INTO tracking_sessions/)[0]!;
        const sessionParams = sessionInsert[1] as any[];
        expect(sessionParams).toContain("203.0.113.0");
        expect(JSON.stringify(sessionParams)).not.toContain("203.0.113.9");
        expect(sessionParams).toContain("news");
        expect(sessionParams).toContain("desktop");
        await a.close();
    });
    it("accepts application/json as well as text/plain", async () => {
        const a = await app();
        const res = await a.inject({ method: "POST", url: `/api/v1/t/${KEY}/hit`, headers: { "content-type": "application/json", origin: "https://shop.test", "user-agent": UA }, payload: hitBody() });
        expect(res.statusCode).toBe(204);
        await a.close();
    });
    it("rejects an unknown key, a disabled site and a malformed key with the same 404 and writes nothing", async () => {
        const a = await app();
        expect((await post(a, `/api/v1/t/pk_${"b".repeat(32)}/hit`, hitBody())).statusCode).toBe(404);
        expect((await post(a, "/api/v1/t/not-a-key/hit", hitBody())).statusCode).toBe(404);
        siteRow = { ...SITE, is_enabled: 0 };
        clearSiteCache();
        const off = await post(a, `/api/v1/t/${KEY}/hit`, hitBody());
        expect(off.statusCode).toBe(404);
        expect(JSON.parse(off.body).error.code).toBe("not_found");
        expect(mocks.execute).not.toHaveBeenCalled();
        await a.close();
    });
    it("rejects an origin that is not a registered domain, a missing Origin and a look-alike host (403, nothing written)", async () => {
        const a = await app();
        for (const origin of ["https://evil.example", "https://shop.test.evil.example", "https://notshop.test", "null"]) {
            expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), { origin })).statusCode, origin).toBe(403);
        }
        const none = await a.inject({ method: "POST", url: `/api/v1/t/${KEY}/hit`, headers: { "content-type": "text/plain", "user-agent": UA }, payload: JSON.stringify(hitBody()) });
        expect(none.statusCode).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
        // Referer stands in for a missing Origin; wildcard subdomains match
        expect((await a.inject({ method: "POST", url: `/api/v1/t/${KEY}/hit`, headers: { "content-type": "text/plain", "user-agent": UA, referer: "https://www.shop.test/x" }, payload: JSON.stringify(hitBody()) })).statusCode).toBe(204);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody({ url: "https://a.docs.test/p" }), { origin: "https://a.docs.test" })).statusCode).toBe(204);
        await a.close();
    });
    it("rejects a page URL that is not on a registered domain even from an allowed origin", async () => {
        const a = await app();
        const res = await post(a, `/api/v1/t/${KEY}/hit`, hitBody({ url: "https://other.example/p" }));
        expect(res.statusCode).toBe(403);
        expect(writes(/INSERT INTO tracking_hits/)).toHaveLength(0);
        await a.close();
    });
    it("drops Do-Not-Track and Sec-GPC requests (204, nothing stored) unless the site opted out of respecting them", async () => {
        const a = await app();
        for (const h of [{ dnt: "1" }, { "sec-gpc": "1" }]) {
            expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), h)).statusCode).toBe(204);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        siteRow = { ...SITE, respect_dnt: 0 };
        clearSiteCache();
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), { dnt: "1" })).statusCode).toBe(204);
        expect(writes(/INSERT INTO tracking_hits/)).toHaveLength(1);
        await a.close();
    });
    it("drops bots and requests without a user agent", async () => {
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" })).statusCode).toBe(204);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), { "user-agent": "curl/8.4" })).statusCode).toBe(204);
        expect(mocks.execute).not.toHaveBeenCalled();
        await a.close();
    });
    it("caps the body size (413) and rejects bad bodies (400) without writing", async () => {
        const a = await app();
        const big = await post(a, `/api/v1/t/${KEY}/hit`, hitBody({ title: "x".repeat(200), pad: "y".repeat(9000) }));
        expect(big.statusCode).toBe(413);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, "{not json")).statusCode).toBe(400);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, { vid: "short", sid: SID, url: "https://shop.test/" })).statusCode).toBe(400);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody({ url: "javascript:alert(1)" }))).statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
        await a.close();
    });
    it("limits requests per IP and site key, and one visitor does not use up another's allowance", async () => {
        process.env.TRACKING_HIT_RATE_PER_MIN = "3";
        const a = await app();
        const codes: number[] = [];
        for (let i = 0; i < 5; i++) codes.push((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, "198.51.100.7")).statusCode);
        expect(codes).toEqual([204, 204, 204, 429, 429]);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, "198.51.100.8")).statusCode).toBe(204);
        await a.close();
    });
    it("limits identify tighter than hits", async () => {
        process.env.TRACKING_IDENTIFY_RATE_PER_MIN = "2";
        const a = await app();
        const codes: number[] = [];
        for (let i = 0; i < 3; i++) codes.push((await post(a, `/api/v1/t/${KEY}/identify`, idBody(), {}, "198.51.100.20")).statusCode);
        expect(codes).toEqual([204, 204, 429]);
        await a.close();
    });
    it("stops one site from taking more than its per-minute ceiling from all addresses together", async () => {
        process.env.TRACKING_SITE_RATE_PER_MIN = "10";
        const a = await app();
        const codes: number[] = [];
        for (let i = 0; i < 12; i++) codes.push((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, `198.51.100.${30 + i}`)).statusCode);
        expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(2);
        await a.close();
    });
});

describe("identify and forms", () => {
    it("caps identify per site from all addresses together, far below the hit ceiling", async () => {
        process.env.TRACKING_SITE_IDENTIFY_PER_MIN = "3";
        const a = await app();
        const codes: number[] = [];
        for (let i = 0; i < 5; i++) codes.push((await post(a, `/api/v1/t/${KEY}/identify`, idBody({ eid: `evt0000000${i}` }), {}, `198.51.101.${i + 1}`)).statusCode);
        expect(codes).toEqual([204, 204, 204, 429, 429]);
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, "198.51.101.50")).statusCode).toBe(204);
        await a.close();
    });
    it("upserts the person by email, links the visitor, copies attribution and writes visitor.identified, form.submitted and page.viewed", async () => {
        const a = await app();
        const res = await post(a, `/api/v1/t/${KEY}/identify`, idBody({ url: "https://shop.test/contact?utm_source=li&utm_campaign=spring&utm_medium=social" }));
        expect(res.statusCode).toBe(204);

        const [ws, ids, opts] = mocks.resolvePerson.mock.calls[0]!;
        expect(ws).toBe("ws-1");
        expect(ids).toEqual([{ kind: "email", value_norm: "lee@acme.io" }]);
        expect(opts.source).toBe("tracking");
        expect(opts.profile).toMatchObject({ first_name: "Lee", full_name: "Lee", company_name: "Acme", primary_email: "lee@acme.io" });

        expect(writes(/UPDATE tracking_visitors SET person_id/)[0]![1]).toContain(PERSON);
        const attr = writes(/INSERT INTO person_attribution/)[0]!;
        expect(attr[1]).toEqual(expect.arrayContaining(["ws-1", PERSON, "site-1", "form", "li", "social", "spring"]));

        const actions = mocks.recordActivity.mock.calls.map((c) => c[1]);
        expect(actions.map((e: any) => e.action)).toEqual(["visitor.identified", "form.submitted", "page.viewed"]);
        for (const e of actions as any[]) {
            expect(e).toMatchObject({ workspace_id: "ws-1", actor_type: "contact", source: "tracking", entity: { type: "person", id: PERSON } });
        }
        expect((actions[0] as any).source_ref).toBe(`identify:visitor-1:${PERSON}`);
        expect((actions[1] as any).source_ref).toBe("form:evt12345678");
        expect((actions[1] as any).payload).toMatchObject({ page_url: "https://shop.test/contact?utm_source=li&utm_medium=social&utm_campaign=spring", form: { id: "contact", action: "/thanks" }, source: "li" });
        expect((actions[2] as any).source_ref).toBe("session:session-1");
        await a.close();
    });
    it("identify() writes visitor.identified but no form.submitted", async () => {
        const a = await app();
        const res = await post(a, `/api/v1/t/${KEY}/identify`, idBody({ type: "identify", form: undefined, eid: undefined }));
        expect(res.statusCode).toBe(204);
        expect(mocks.recordActivity.mock.calls.map((c) => (c[1] as any).action)).toEqual(["visitor.identified", "page.viewed"]);
        expect(writes(/INSERT INTO person_attribution/)[0]![1]).toContain("identify");
        await a.close();
    });
    it("does not write page.viewed when the site turned it off, and never twice for one session", async () => {
        siteRow = { ...SITE, emit_page_events: 0 };
        const a = await app();
        await post(a, `/api/v1/t/${KEY}/identify`, idBody({ type: "identify" }));
        expect(mocks.recordActivity.mock.calls.map((c) => (c[1] as any).action)).toEqual(["visitor.identified"]);
        await a.close();
        siteRow = SITE;
        clearSiteCache();
        mocks.recordActivity.mockClear();
        mocks.execute.mockImplementation(async (sql: string) => ({ affectedRows: /SET activity_emitted = 1/.test(String(sql)) ? 0 : 1 }));
        const b = await app();
        await post(b, `/api/v1/t/${KEY}/identify`, idBody({ type: "identify" }));
        expect(mocks.recordActivity.mock.calls.map((c) => (c[1] as any).action)).toEqual(["visitor.identified"]);
        await b.close();
    });
    it("form events are dropped when the site turned auto-capture off; identify() still works", async () => {
        siteRow = { ...SITE, auto_capture_forms: 0 };
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(mocks.resolvePerson).not.toHaveBeenCalled();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody({ type: "identify" }))).statusCode).toBe(204);
        expect(mocks.resolvePerson).toHaveBeenCalledTimes(1);
        await a.close();
    });
    it("rejects an invalid email, a foreign origin and DNT without touching the CRM", async () => {
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody({ email: "nope" }))).statusCode).toBe(400);
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody(), { origin: "https://evil.example" })).statusCode).toBe(403);
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody(), { dnt: "1" })).statusCode).toBe(204);
        expect(mocks.resolvePerson).not.toHaveBeenCalled();
        expect(mocks.recordActivity).not.toHaveBeenCalled();
        await a.close();
    });
    it("a failed timeline write does not fail the request", async () => {
        mocks.recordActivity.mockRejectedValue(new Error("boom"));
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(writes(/INSERT INTO person_attribution/)).toHaveLength(1);
        await a.close();
    });
    it("stores no form field other than the whitelisted traits", async () => {
        const a = await app();
        await post(a, `/api/v1/t/${KEY}/identify`, idBody({ traits: { first_name: "Lee", password: "hunter2", card: "4111111111111111", message: "private" } }));
        const everything = JSON.stringify([mocks.resolvePerson.mock.calls, mocks.execute.mock.calls, mocks.recordActivity.mock.calls]);
        expect(everything).not.toMatch(/hunter2|4111111111111111|private/);
        await a.close();
    });
});

describe("hardening of identify against forged requests", () => {
    const countRow = (row: any) => {
        const base = mocks.queryOne.getMockImplementation()!;
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => (sql.includes("FROM person_attribution WHERE workspace_id = ? AND site_id = ?") ? row : base(sql, params)));
    };
    // a spilled person is INSERTED hidden: resolvePerson is asked to create them with hidden: true (no follow-up UPDATE that could fail or leave a window)
    const hidden = () => mocks.resolvePerson.mock.calls.filter((c) => (c[2] as any)?.hidden === true);
    const attrParams = () => writes(/INSERT INTO person_attribution/)[0]![1] as any[];

    it("an identify for a visitor the site has not seen yet creates the visitor on the fly and the person: nothing is lost", async () => {
        visitorRow = null;
        mocks.execute.mockImplementation(async (sql: string) => {
            if (/INSERT IGNORE INTO tracking_visitors/.test(String(sql))) visitorRow = aged();
            return { affectedRows: 1 };
        });
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(writes(/INSERT IGNORE INTO tracking_visitors/)).toHaveLength(1);
        expect(mocks.resolvePerson).toHaveBeenCalledTimes(1);
        expect(hidden()).toHaveLength(0);
        expect(mocks.recordActivity.mock.calls.map((c) => (c[1] as any).action)).toEqual(["visitor.identified", "form.submitted", "page.viewed"]);
        await a.close();
    });
    it("a new person under the allowances is created visible and counted (created_person = 1, spilled = 0)", async () => {
        countRow({ visible: 3, spilled: 0, from_ip: 1 });
        const a = await app();
        await post(a, `/api/v1/t/${KEY}/identify`, idBody());
        expect(String(writes(/INSERT INTO person_attribution/)[0]![0])).toContain("created_person");
        const p = attrParams();
        expect(p.slice(6, 9)).toEqual([1, 0, "203.0.113.0"]);
        expect(hidden()).toHaveLength(0);
        await a.close();
    });
    it("past the site's daily allowance a NEW email still creates the person, but hidden and flagged spilled; the events are still written", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "2";
        countRow({ visible: 2, spilled: 0, from_ip: 0 });
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(mocks.resolvePerson).toHaveBeenCalledTimes(1);
        expect(hidden()).toHaveLength(1);
        expect(writes(/UPDATE people SET hidden/)).toHaveLength(0);
        expect(attrParams().slice(6, 9)).toEqual([1, 1, "203.0.113.0"]);
        const events = mocks.recordActivity.mock.calls.map((c) => c[1] as any);
        expect(events.map((e) => e.action)).toEqual(["visitor.identified", "form.submitted", "page.viewed"]);
        expect(events[0].payload.spilled).toBe("site_cap");
        const count = mocks.queryOne.mock.calls.find((c) => String(c[0]).includes("created_person = 1"))!;
        expect(count[1].slice(1, 3)).toEqual(["ws-1", "site-1"]);
        expect(count[1][3]).toBeInstanceOf(Date);
        await a.close();
    });
    it("one source address over its own per-IP allowance spills the same way, while other addresses are unaffected", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY = "3";
        countRow({ visible: 3, spilled: 0, from_ip: 3 });
        const a = await app();
        await post(a, `/api/v1/t/${KEY}/identify`, idBody());
        expect(hidden()).toHaveLength(1);
        expect((mocks.recordActivity.mock.calls[0]![1] as any).payload.spilled).toBe("ip_cap");
        mocks.resolvePerson.mockClear();
        countRow({ visible: 3, spilled: 1, from_ip: 0 });
        await post(a, `/api/v1/t/${KEY}/identify`, idBody(), {}, "198.51.100.5");
        expect(hidden()).toHaveLength(0);
        await a.close();
    });
    it("a person under the allowances is created visible: resolvePerson is not asked to hide anyone", async () => {
        countRow({ visible: 1, spilled: 0, from_ip: 1 });
        const a = await app();
        await post(a, `/api/v1/t/${KEY}/identify`, idBody());
        expect(mocks.resolvePerson).toHaveBeenCalledTimes(1);
        expect((mocks.resolvePerson.mock.calls[0]![2] as any).hidden).toBe(false);
        expect(mocks.notify).not.toHaveBeenCalled();
        await a.close();
    });
    it("the per-IP allowance defaults to 50 a day: 49 earlier people from the address do not spill, 50 do", async () => {
        const a = await app();
        countRow({ visible: 49, spilled: 0, from_ip: 49 });
        await post(a, `/api/v1/t/${KEY}/identify`, idBody());
        expect(hidden()).toHaveLength(0);
        countRow({ visible: 50, spilled: 0, from_ip: 50 });
        await post(a, `/api/v1/t/${KEY}/identify`, idBody());
        expect(hidden()).toHaveLength(1);
        await a.close();
    });
    it("when spilling starts the workspace owners and admins get one in-app notification, and not again for later spills the same day", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "2";
        mocks.query.mockImplementation(async (sql: string) => (/FROM workspace_members/.test(String(sql)) ? [{ user_id: "owner-1" }, { user_id: "admin-1" }] : []));
        const log = { warn: vi.fn(), info: vi.fn() };
        const body = JSON.stringify(idBody());
        const ctx = { siteKey: KEY, headers: { origin: "https://shop.test", "user-agent": UA, "sec-fetch-site": "cross-site" }, ip: "203.0.113.9", log };
        countRow({ visible: 2, spilled: 0, from_ip: 0 });
        await ingestIdentify(ctx, body);
        expect(mocks.notify).toHaveBeenCalledTimes(2);
        expect(mocks.notify.mock.calls.map((c) => (c[1] as any).user_id)).toEqual(["owner-1", "admin-1"]);
        expect(mocks.notify.mock.calls[0]![1]).toMatchObject({ workspace_id: "ws-1", type: "tracking_spill" });
        const adminQuery = mocks.query.mock.calls.find((c) => /FROM workspace_members/.test(String(c[0])))!;
        expect(adminQuery[1]).toEqual(["ws-1"]);
        expect(String(adminQuery[0])).toContain("role IN ('owner', 'admin')");
        countRow({ visible: 2, spilled: 1, from_ip: 0 });
        await ingestIdentify(ctx, body);
        expect(mocks.notify).toHaveBeenCalledTimes(2);
    });
    it("a failing notification never fails the identify", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "2";
        mocks.query.mockImplementation(async (sql: string) => (/FROM workspace_members/.test(String(sql)) ? [{ user_id: "owner-1" }] : []));
        mocks.notify.mockRejectedValue(new Error("boom"));
        countRow({ visible: 2, spilled: 0, from_ip: 0 });
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(hidden()).toHaveLength(1);
        expect(writes(/INSERT INTO person_attribution/)).toHaveLength(1);
        await a.close();
    });
    it("matching an existing person is never capped or hidden, even at the cap", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "1";
        countRow({ visible: 5, spilled: 5, from_ip: 5 });
        mocks.findPersonIdentifiers.mockResolvedValue([{ person_id: PERSON, kind: "email", value_norm: "lee@acme.io" }]);
        mocks.resolvePerson.mockResolvedValue({ person_id: PERSON, created: false, conflict_person_ids: [], identifiers_attached: 0 });
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(mocks.resolvePerson).toHaveBeenCalledTimes(1);
        expect(hidden()).toHaveLength(0);
        expect(mocks.queryOne.mock.calls.some((c) => String(c[0]).includes("created_person = 1"))).toBe(false);
        await a.close();
    });
    it("hidden people are bounded too: past TRACKING_MAX_SPILLED_PEOPLE_PER_DAY the identify is dropped with nothing created", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "1";
        process.env.TRACKING_MAX_SPILLED_PEOPLE_PER_DAY = "4";
        countRow({ visible: 1, spilled: 4, from_ip: 0 });
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/identify`, idBody())).statusCode).toBe(204);
        expect(mocks.resolvePerson).not.toHaveBeenCalled();
        expect(writes(/INSERT INTO person_attribution|UPDATE people/)).toHaveLength(0);
        expect(hidden()).toHaveLength(0);
        await a.close();
    });
    it("says so once per site per day when spilling starts (the first spill only), and logs the Sec-Fetch-Site tripwire without refusing anything", async () => {
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "2";
        const log = { warn: vi.fn(), info: vi.fn() };
        const ctx = (headers: Record<string, string>) => ({ siteKey: KEY, headers: { origin: "https://shop.test", "user-agent": UA, ...headers }, ip: "203.0.113.9", log });
        const body = JSON.stringify(idBody());
        countRow({ visible: 2, spilled: 0, from_ip: 0 });
        await ingestIdentify(ctx({}), body); // first spill: warns; no Sec-Fetch-Site on a Chrome user agent: tripwire
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.info).toHaveBeenCalledTimes(1);
        expect(mocks.resolvePerson).toHaveBeenCalledTimes(1); // the tripwire does not reject
        countRow({ visible: 2, spilled: 1, from_ip: 0 });
        await ingestIdentify(ctx({ "sec-fetch-site": "cross-site" }), body); // later spills: silent; with the header: no tripwire
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.info).toHaveBeenCalledTimes(1);
        await ingestIdentify({ ...ctx({}), headers: { origin: "https://shop.test", "user-agent": "curl/8.0" } }, body); // not browser-like: no tripwire
        expect(log.info).toHaveBeenCalledTimes(1);
    });
    it("never overwrites a visitor's link: the second person gets only this event, from this session's touch; page.viewed is not repeated", async () => {
        visitorRow = aged({ person_id: OTHER, first_touch_json: JSON.stringify({ source: "old", medium: "m", campaign: null, at: "2026-01-01T00:00:00.000Z" }), last_touch_json: JSON.stringify({ source: "old", medium: "m", campaign: null, at: "2026-01-02T00:00:00.000Z" }) });
        const a = await app();
        const res = await post(a, `/api/v1/t/${KEY}/identify`, idBody({ url: "https://shop.test/contact?utm_source=fresh&utm_medium=social&utm_campaign=c9" }));
        expect(res.statusCode).toBe(204);
        expect(writes(/UPDATE tracking_visitors SET person_id/)).toHaveLength(0);
        const attr = writes(/INSERT INTO person_attribution/)[0]![1] as any[];
        expect(attr).toContain(PERSON);
        expect(attr).toContain("fresh"); // first and last touch of the new person come from this session, not the visitor's old history
        expect(attr).not.toContain("old");
        const events = mocks.recordActivity.mock.calls.map((c) => c[1] as any);
        expect(events.map((e) => e.action)).toEqual(["visitor.identified", "form.submitted"]);
        for (const e of events) expect(e.entity).toEqual({ type: "person", id: PERSON });
        expect(events[0].payload.relinked).toBe(true);
        await a.close();
    });
    it("links a visitor that has no person yet, and keeps an existing link when it is the same person", async () => {
        const a = await app();
        await post(a, `/api/v1/t/${KEY}/identify`, idBody());
        const link = writes(/UPDATE tracking_visitors SET person_id/)[0]!;
        expect(String(link[0])).toContain("COALESCE(person_id, ?)");
        mocks.execute.mockClear();
        visitorRow = aged({ person_id: PERSON });
        await post(a, `/api/v1/t/${KEY}/identify`, idBody({ type: "identify", form: undefined }));
        expect(mocks.recordActivity.mock.calls.at(-1)![1]).toMatchObject({ action: "page.viewed" });
        await a.close();
    });
    it("stores utm values and titles sanitised: no markup characters, control characters or overlong values", async () => {
        const a = await app();
        const res = await post(a, `/api/v1/t/${KEY}/hit`, hitBody({
            url: `https://shop.test/p?utm_source=<script>x</script>&utm_campaign=%22q%27r&utm_term=a%00b&gclid=${"g".repeat(400)}`,
            title: `<img src=x onerror="a()"> Hi\u0000 there`,
        }));
        expect(res.statusCode).toBe(204);
        const stored = JSON.stringify([writes(/INSERT INTO tracking_hits/), writes(/INSERT INTO tracking_sessions/), writes(/UPDATE tracking_visitors/)]);
        expect(stored).not.toMatch(/<|>|%22|%27/);
        const hit = writes(/INSERT INTO tracking_hits/)[0]![1] as any[];
        expect(hit[7]).toBe('img src=x onerror="a()" Hi there'); // angle brackets and the control character are gone, the prose quotes stay
        expect(String(hit[5])).not.toContain("g".repeat(201));
        await a.close();
    });
});

describe("abuse of the key space", () => {
    const randomKey = () => `pk_${[...Array(32)].map(() => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("")}`;
    it("700 random keys from one IP hit the per-IP limit (600 a minute) across the prefix (429), however the keys change; the script is exempt", async () => {
        const a = await app();
        const codes: number[] = [];
        for (let i = 0; i < 700; i++) codes.push((await post(a, `/api/v1/t/${randomKey()}/hit`, hitBody(), {}, "198.51.100.77")).statusCode);
        expect(codes.filter((c) => c === 404)).toHaveLength(600);
        expect(codes.filter((c) => c === 429)).toHaveLength(100);
        expect(codes.slice(0, 600).every((c) => c === 404)).toBe(true);
        // another address is not affected, and a shared-NAT office keeps loading the script (GET script.js does not use the bucket)
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, "198.51.100.78")).statusCode).toBe(204);
        expect((await a.inject({ method: "GET", url: "/api/v1/t/script.js", remoteAddress: "198.51.100.77" })).statusCode).toBe(200);
        await a.close();
    });
    it("the per-IP limit is configurable and does not apply while ingest is off", async () => {
        process.env.TRACKING_IP_RATE_PER_MIN = "2";
        const a = await app();
        const codes: number[] = [];
        for (let i = 0; i < 4; i++) codes.push((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, "198.51.100.90")).statusCode);
        expect(codes).toEqual([204, 204, 429, 429]);
        process.env.TRACKING_INGEST_ENABLED = "false";
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), {}, "198.51.100.91")).statusCode).toBe(404);
        await a.close();
    });
    it("a key that is not shaped like a key is answered 404 with no database lookup at all", async () => {
        const a = await app();
        for (const k of ["x", "pk_short", "PK_" + "a".repeat(32), `pk_${"g".repeat(32)}`, "a".repeat(200)]) {
            expect((await post(a, `/api/v1/t/${encodeURIComponent(k)}/hit`, hitBody())).statusCode, k).toBe(404);
            expect((await post(a, `/api/v1/t/${encodeURIComponent(k)}/identify`, idBody())).statusCode, k).toBe(404);
        }
        expect(mocks.queryOne).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
        await a.close();
    });
    it("random keys cannot flush the cache of a real site (bounded LRU, separate maps)", async () => {
        clearSiteCache();
        expect((await findSiteByKey(KEY))?.id).toBe("site-1");
        const calls = () => mocks.queryOne.mock.calls.filter((c) => String(c[0]).includes("FROM tracking_sites WHERE public_key")).length;
        const afterFirst = calls();
        for (let i = 0; i < 5000; i++) await findSiteByKey(randomKey());
        const afterFlood = calls();
        expect(afterFlood).toBeGreaterThan(afterFirst);
        expect((await findSiteByKey(KEY))?.id).toBe("site-1");
        expect(calls()).toBe(afterFlood); // served from the cache: no new lookup for the real key
        // the oldest misses were evicted, so memory is bounded: the first random key would be looked up again
        const before = calls();
        await findSiteByKey(randomKey());
        expect(calls()).toBe(before + 1);
    });
});

describe("migration 222 missing", () => {
    it("public ingest answers a clean 503 instead of a 500", async () => {
        mocks.queryOne.mockRejectedValue(Object.assign(new Error("Table 'db.tracking_sites' doesn't exist"), { code: "ER_NO_SUCH_TABLE" }));
        const a = await app();
        for (const path of ["hit", "identify"]) {
            const res = await post(a, `/api/v1/t/${KEY}/${path}`, path === "hit" ? hitBody() : idBody());
            expect(res.statusCode).toBe(503);
            expect(JSON.parse(res.body).error.code).toBe("migration_missing");
        }
        await a.close();
    });
});

describe("hit retention timer", () => {
    afterEach(() => { vi.useRealTimers(); });
    it("runs the prune once a day from the plugin's own timer, only when ingest is enabled, and stops when the server closes", async () => {
        vi.useFakeTimers();
        process.env.TRACKING_HIT_RETENTION_DAYS = "30";
        const a = await app();
        const prunes = () => mocks.execute.mock.calls.filter((c) => String(c[0]).startsWith("DELETE FROM tracking_hits WHERE occurred_at <"));
        expect(prunes()).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(60_000 + 10);
        expect(prunes()).toHaveLength(1);
        const cutoff = prunes()[0]![1][0] as Date;
        expect(Date.now() - cutoff.getTime()).toBeGreaterThan(29.9 * 86_400_000);
        expect(Date.now() - cutoff.getTime()).toBeLessThan(30.1 * 86_400_000);
        await vi.advanceTimersByTimeAsync(23 * 3_600_000);
        expect(prunes()).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2 * 3_600_000);
        expect(prunes()).toHaveLength(2);
        await a.close();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(3 * 86_400_000);
        expect(prunes()).toHaveLength(2);
    });
    it("starts no timer while ingest is off", async () => {
        vi.useFakeTimers();
        delete process.env.TRACKING_INGEST_ENABLED;
        const a = await app();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(2 * 86_400_000);
        expect(mocks.execute).not.toHaveBeenCalled();
        await a.close();
    });
});

describe("CORS for customer websites", () => {
    it("answers a preflight and a POST from any origin on /api/v1/t/*, never with credentials, and does not look the origin up as a white-label domain", async () => {
        const a = await app({ cors: true });
        const pre = await a.inject({ method: "OPTIONS", url: `/api/v1/t/${KEY}/hit`, headers: { origin: "https://customer.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
        expect(pre.statusCode).toBe(204);
        expect(pre.headers["access-control-allow-origin"]).toBe("*");
        expect(pre.headers["access-control-allow-credentials"]).toBeUndefined();
        const res = await post(a, `/api/v1/t/${KEY}/hit`, hitBody(), { origin: "https://shop.test" });
        expect(res.statusCode).toBe(204);
        expect(res.headers["access-control-allow-origin"]).toBe("*");
        expect(mocks.queryOne.mock.calls.some((c) => String(c[0]).includes("organizations"))).toBe(false);
        const script = await a.inject({ method: "GET", url: "/api/v1/t/script.js", headers: { origin: "https://customer.example" } });
        expect(script.headers["access-control-allow-origin"]).toBe("*");
        await a.close();
    });
    it("the authenticated tracking routes get no such treatment", async () => {
        const a = await app({ cors: true });
        const res = await a.inject({ method: "GET", url: "/api/v1/tracking/sites", headers: { origin: "https://customer.example", "x-workspace-id": "ws-1" } });
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
        await a.close();
    });
});

describe("sites (authenticated)", () => {
    const call = (a: any, method: string, url: string, role = "admin", body?: unknown) =>
        a.inject({ method, url, headers: { "x-test-role": role, "x-workspace-id": "ws-1", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });

    it("owner and admin create a site with normalised domains and a generated public key; members and viewers cannot", async () => {
        const a = await app();
        for (const role of ["member", "viewer"]) expect((await call(a, "POST", "/api/v1/tracking/sites", role, { name: "S", allowed_domains: ["shop.test"] })).statusCode, role).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
        mocks.query.mockResolvedValueOnce([{ n: 0 }]);
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM tracking_sites WHERE id = ?") ? SITE : null)); // the row just inserted
        const res = await call(a, "POST", "/api/v1/tracking/sites", "owner", { name: "Main", allowed_domains: ["https://WWW.Shop.test/path", "*.Docs.test", "www.shop.test"] });
        expect(res.statusCode).toBe(201);
        const insert = writes(/INSERT INTO tracking_sites/)[0]!;
        const p = insert[1] as any[];
        expect(p[1]).toBe("ws-1");
        expect(p[3]).toMatch(/^pk_[a-f0-9]{32}$/);
        expect(JSON.parse(p[4])).toEqual(["www.shop.test", "*.docs.test"]);
        await a.close();
    });
    it("rejects bad domains, an empty list, unknown fields and the per-workspace limit", async () => {
        const a = await app();
        expect((await call(a, "POST", "/api/v1/tracking/sites", "admin", { name: "S", allowed_domains: ["not a domain"] })).statusCode).toBe(400);
        expect((await call(a, "POST", "/api/v1/tracking/sites", "admin", { name: "S", allowed_domains: [] })).statusCode).toBe(400);
        expect((await call(a, "POST", "/api/v1/tracking/sites", "admin", { name: "S", allowed_domains: ["a.test"], public_key: "x" })).statusCode).toBe(400);
        mocks.query.mockResolvedValueOnce([{ n: 10 }]);
        const limit = await call(a, "POST", "/api/v1/tracking/sites", "admin", { name: "S", allowed_domains: ["a.test"] });
        expect(limit.statusCode).toBe(409);
        expect(writes(/INSERT INTO tracking_sites/)).toHaveLength(0);
        await a.close();
    });
    it("any member reads; a foreign or missing site is the same 404", async () => {
        const a = await app();
        mocks.query.mockResolvedValueOnce([SITE]);
        const list = await call(a, "GET", "/api/v1/tracking/sites", "viewer");
        expect(list.statusCode).toBe(200);
        expect(JSON.parse(list.body).data[0]).toMatchObject({ id: "site-1", public_key: KEY, allowed_domains: ["shop.test", "*.docs.test"] });
        expect(mocks.query.mock.calls[0]![1]).toEqual(["ws-1"]);
        expect(JSON.parse(list.body).data[0]).toMatchObject({ spilled_today: 0, spilled_hidden_total: 0 });
        expect((await call(a, "GET", "/api/v1/tracking/sites/site-1", "viewer")).statusCode).toBe(200);
        expect((await call(a, "GET", "/api/v1/tracking/sites/other-ws-site", "viewer")).statusCode).toBe(404);
        expect((await call(a, "PATCH", "/api/v1/tracking/sites/other-ws-site", "admin", { name: "x" })).statusCode).toBe(404);
        expect((await call(a, "DELETE", "/api/v1/tracking/sites/other-ws-site", "admin")).statusCode).toBe(404);
        expect(writes(/UPDATE tracking_sites|DELETE FROM/)).toHaveLength(0);
        await a.close();
    });
    it("the sites list carries spilled_today and spilled_hidden_total per site, counted for this workspace only", async () => {
        const a = await app();
        mocks.query.mockResolvedValueOnce([SITE]).mockResolvedValueOnce([{ site_id: "site-1", today: "3", hidden_total: "2" }]);
        const list = JSON.parse((await call(a, "GET", "/api/v1/tracking/sites", "member")).body).data;
        expect(list[0]).toMatchObject({ id: "site-1", spilled_today: 3, spilled_hidden_total: 2 });
        const counts = mocks.query.mock.calls[1]!;
        expect(String(counts[0])).toMatch(/pa\.workspace_id = \?/);
        expect(String(counts[0])).toContain("pa.spilled = 1");
        expect(counts[1][0]).toBeInstanceOf(Date);
        expect(counts[1][1]).toBe("ws-1");
        await a.close();
    });
    it("update, rotate-key and delete are owner/admin only and scoped by workspace", async () => {
        const a = await app();
        for (const [m, u, b] of [["PATCH", "/api/v1/tracking/sites/site-1", { name: "x" }], ["POST", "/api/v1/tracking/sites/site-1/rotate-key", undefined], ["DELETE", "/api/v1/tracking/sites/site-1", undefined]] as const) {
            expect((await call(a, m, u, "member", b)).statusCode, m).toBe(403);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        expect((await call(a, "PATCH", "/api/v1/tracking/sites/site-1", "admin", { allowed_domains: ["new.test"], respect_dnt: false })).statusCode).toBe(200);
        const upd = writes(/UPDATE tracking_sites SET/)[0]!;
        expect(String(upd[0])).toContain("allowed_domains_json = ?");
        expect(upd[1]).toEqual([JSON.stringify(["new.test"]), 0, "site-1", "ws-1"]);
        expect((await call(a, "POST", "/api/v1/tracking/sites/site-1/rotate-key", "owner")).statusCode).toBe(200);
        expect(writes(/UPDATE tracking_sites SET public_key/)[0]![1][0]).toMatch(/^pk_[a-f0-9]{32}$/);
        expect((await call(a, "DELETE", "/api/v1/tracking/sites/site-1", "admin")).statusCode).toBe(200);
        expect(writes(/DELETE FROM tracking_sites/)).toHaveLength(1);
        for (const t of ["tracking_hits", "tracking_sessions", "tracking_visitors"]) expect(writes(new RegExp(`DELETE FROM ${t}`))[0]![1]).toEqual(["ws-1", "site-1"]);
        await a.close();
    });
    it("a settings change takes effect at once: a disabled site stops accepting hits", async () => {
        const a = await app();
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody())).statusCode).toBe(204);
        siteRow = { ...SITE, is_enabled: 0 };
        await call(a, "PATCH", "/api/v1/tracking/sites/site-1", "admin", { is_enabled: false });
        expect((await post(a, `/api/v1/t/${KEY}/hit`, hitBody())).statusCode).toBe(404);
        await a.close();
    });
    it("builds the snippet from TRACKING_PUBLIC_URL, with form and DNT attributes following the settings", async () => {
        process.env.TRACKING_PUBLIC_URL = "https://t.example.test/";
        const a = await app();
        const res = JSON.parse((await call(a, "GET", "/api/v1/tracking/sites/site-1/snippet", "viewer")).body).data;
        expect(res.snippet).toBe(`<script async src="https://t.example.test/api/v1/t/script.js" data-site-key="${KEY}"></script>`);
        expect(res).toMatchObject({ public_key: KEY, ingest_enabled: true, base_url_from_env: true });
        siteRow = { ...SITE, auto_capture_forms: 0, respect_dnt: 0 };
        const off = JSON.parse((await call(a, "GET", "/api/v1/tracking/sites/site-1/snippet", "viewer")).body).data;
        expect(off.snippet).toContain('data-forms="off"');
        expect(off.snippet).toContain("data-ignore-dnt");
        await a.close();
    });
    it("falls back to the request host without TRACKING_PUBLIC_URL", async () => {
        const a = await app();
        const res = await a.inject({ method: "GET", url: "/api/v1/tracking/sites/site-1/snippet", headers: { "x-workspace-id": "ws-1", host: "api.example.test", "x-forwarded-proto": "https" } });
        expect(JSON.parse(res.body).data).toMatchObject({ script_url: "https://api.example.test/api/v1/t/script.js", base_url_from_env: false });
        await a.close();
    });
});

describe("attribution reads (authenticated)", () => {
    const get = (a: any, url: string, role = "member") => a.inject({ method: "GET", url, headers: { "x-test-role": role, "x-workspace-id": "ws-1" } });

    it("returns first and last touch, sessions and pages for a person; a foreign person is 404", async () => {
        const first = { source: "google", medium: "cpc", campaign: "c1", term: null, content: null, gclid: "g", fbclid: null, li_fat_id: null, referrer_host: null, landing_url: "https://shop.test/?gclid=g", at: "2026-01-01T00:00:00.000Z" };
        const last = { ...first, source: "linkedin", medium: "social", at: "2026-02-01T00:00:00.000Z" };
        mocks.query.mockImplementation(async (sql: string) => {
            if (/FROM people WHERE workspace_id = \? AND merged_into/.test(sql)) return [];
            if (/FROM person_attribution/.test(sql)) return [{ person_id: PERSON, identified_at: new Date("2026-02-02"), identified_via: "form", first_touch_json: JSON.stringify(first), last_touch_json: JSON.stringify(last) }];
            if (/FROM tracking_visitors/.test(sql)) return [{ id: "visitor-1", site_id: "site-1", first_seen_at: new Date("2026-01-01"), last_seen_at: new Date("2026-02-01"), identified_at: new Date("2026-02-02") }];
            if (/FROM tracking_sessions/.test(sql)) return [{ id: "s1", visitor_id: "visitor-1", site_id: "site-1", started_at: new Date("2026-02-01"), last_activity_at: new Date("2026-02-01"), page_count: 2, landing_url: "https://shop.test/", referrer: null, utm_source: "linkedin", utm_medium: "social", utm_campaign: "c1", click_ids_json: '{"gclid":"g"}', device: "desktop", browser: "chrome" }];
            if (/FROM tracking_hits/.test(sql)) return [{ id: 7, session_id: "s1", occurred_at: new Date("2026-02-01"), url: "https://shop.test/", referrer: null, title: "Home" }];
            return [];
        });
        const a = await app();
        const res = await get(a, `/api/v1/tracking/people/${PERSON}/attribution`, "viewer");
        expect(res.statusCode).toBe(200);
        const data = JSON.parse(res.body).data;
        expect(data).toMatchObject({ person_id: PERSON, identified_via: "form", first_touch: { source: "google" }, last_touch: { source: "linkedin" } });
        expect(data.sessions[0]).toMatchObject({ id: "s1", source: "linkedin", campaign: "c1", click_ids: { gclid: "g" }, page_count: 2 });
        expect(data.pages[0]).toMatchObject({ id: "7", url: "https://shop.test/", title: "Home" });
        for (const c of mocks.query.mock.calls) expect(String(c[0])).toMatch(/workspace_id = \?/);
        expect((await get(a, "/api/v1/tracking/people/22222222-2222-4222-8222-222222222222/attribution")).statusCode).toBe(404);
        expect((await get(a, `/api/v1/tracking/people/${PERSON}/attribution?before=not-a-date`)).statusCode).toBe(400);
        await a.close();
    });
    it("the attribution read says whether the person was spilled (created over an allowance)", async () => {
        const rows = (spilled: number) => async (sql: string) => (/FROM person_attribution/.test(sql) ? [{ person_id: PERSON, identified_at: new Date("2026-02-02"), identified_via: "form", spilled, first_touch_json: null, last_touch_json: null }] : []);
        const a = await app();
        mocks.query.mockImplementation(rows(1));
        expect(JSON.parse((await get(a, `/api/v1/tracking/people/${PERSON}/attribution`, "admin")).body).data.spilled).toBe(true);
        mocks.query.mockImplementation(rows(0));
        expect(JSON.parse((await get(a, `/api/v1/tracking/people/${PERSON}/attribution`, "admin")).body).data.spilled).toBe(false);
        await a.close();
    });
    it("GET /tracking/spilled lists hidden spilled people for owners and admins only, scoped by workspace and optionally by site", async () => {
        mocks.query.mockResolvedValue([{ id: PERSON, primary_email: "lee@acme.io", full_name: "Lee", created_at: new Date("2026-02-02T10:00:00Z"), site_id: "site-1", site_name: "Main" }]);
        const a = await app();
        for (const role of ["member", "viewer"]) expect((await get(a, "/api/v1/tracking/spilled", role)).statusCode, role).toBe(403);
        expect(mocks.query).not.toHaveBeenCalled();
        const res = await get(a, "/api/v1/tracking/spilled?site_id=site-1&limit=20", "admin");
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).data.people).toEqual([{ id: PERSON, email: "lee@acme.io", name: "Lee", created_at: "2026-02-02T10:00:00.000Z", site: { id: "site-1", name: "Main" } }]);
        const [sql, params] = mocks.query.mock.calls[0]!;
        expect(String(sql)).toContain("pa.workspace_id = ?");
        expect(String(sql)).toContain("p.hidden = 1");
        expect(String(sql)).toContain("pa.spilled = 1");
        expect(params).toEqual(["ws-1", "site-1", 20]);
        await get(a, "/api/v1/tracking/spilled", "owner");
        expect(mocks.query.mock.calls[1]![1]).toEqual(["ws-1", 100]);
        await a.close();
    });
    it("a hidden person is missing for members and visible to admins", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM people WHERE id = ?") ? { id: PERSON, workspace_id: "ws-1", merged_into: null, hidden: 1 } : null));
        const a = await app();
        expect((await get(a, `/api/v1/tracking/people/${PERSON}/attribution`, "member")).statusCode).toBe(404);
        expect((await get(a, `/api/v1/tracking/people/${PERSON}/attribution`, "admin")).statusCode).toBe(200);
        await a.close();
    });
    it("leads report: groups by source, medium and campaign of the first touch over a date range", async () => {
        mocks.query.mockResolvedValueOnce([{ source: "google", medium: "cpc", campaign: "c1", leads: 4, via_form: 3, via_identify: 1 }, { source: "(direct)", medium: "(none)", campaign: "(not set)", leads: 2, via_form: 2, via_identify: 0 }]);
        const a = await app();
        const res = await get(a, "/api/v1/tracking/reports/leads?from=2026-01-01&to=2026-01-31");
        expect(res.statusCode).toBe(200);
        const data = JSON.parse(res.body).data;
        expect(data).toMatchObject({ model: "first", group_by: ["source", "medium", "campaign"], total_leads: 6, from: "2026-01-01T00:00:00.000Z", to: "2026-01-31T23:59:59.999Z" });
        expect(data.rows[0]).toEqual({ source: "google", medium: "cpc", campaign: "c1", leads: 4, via_form: 3, via_identify: 1 });
        const [sql, params] = mocks.query.mock.calls[0]!;
        expect(String(sql)).toContain("x.first_source");
        expect(String(sql)).toContain("s.hidden = 0"); // member, the survivor's visibility
        expect(String(sql)).toMatch(/merged_into[\s\S]*ROW_NUMBER|ROW_NUMBER[\s\S]*merged_into/); // a merged person is counted as the survivor, once
        expect((params as any[])[0]).toBe("ws-1");
        await a.close();
    });
    it("leads report: last-touch model, single dimension, and bad parameters are 400", async () => {
        mocks.query.mockResolvedValue([]);
        const a = await app();
        expect((await get(a, "/api/v1/tracking/reports/leads?model=last&group_by=campaign", "admin")).statusCode).toBe(200);
        expect(String(mocks.query.mock.calls[0]![0])).toContain("x.last_campaign");
        expect(String(mocks.query.mock.calls[0]![0])).not.toContain("s.hidden = 0");
        for (const q of ["model=middle", "group_by=email", "from=garbage", "from=2026-03-01&to=2026-01-01", "from=2020-01-01&to=2026-01-01"]) {
            expect((await get(a, `/api/v1/tracking/reports/leads?${q}`)).statusCode, q).toBe(400);
        }
        await a.close();
    });
});
