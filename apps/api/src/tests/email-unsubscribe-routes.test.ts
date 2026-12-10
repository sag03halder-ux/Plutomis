import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/consent-fake-db.js";

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock("@plutomis/db", () => ({
    execute: (...a: any[]) => fake.db.execute(...a),
    query: (...a: any[]) => fake.db.query(...a),
    queryOne: (...a: any[]) => fake.db.queryOne(...a),
}));

import emailCompliancePublicRoutes from "../routes/email-compliance/public.js";
import emailComplianceRoutes, { resetMemoryWindows, underLimit } from "../routes/email-compliance/index.js";
import { signUnsubscribeToken } from "../lib/email-compliance.js";
import { isSuppressed, suppress } from "../services/consent.service.js";

const SECRET = "test-secret-0123456789abcdef";
const tokenFor = (over: any = {}) => signUnsubscribeToken({ w: "ws-1", e: "jane@example.com", a: "acct-1", l: "lead-1", c: "camp-1", ...over }, { UNSUBSCRIBE_TOKEN_SECRET: SECRET } as any)!;

beforeEach(() => {
    fake.db = createFakeDb();
    fake.db.t.email_accounts.push({ id: "acct-1", workspace_id: "ws-1", status: "active" });
    fake.db.t.leads.push({ id: "lead-1", workspace_id: "ws-1", email: "jane@example.com", person_id: "person-1" });
    process.env.UNSUBSCRIBE_TOKEN_SECRET = SECRET;
});

const app = async () => {
    const a = Fastify();
    // the same shape routes/webhooks/index.ts has: a JSON parser that keeps the raw body, then the public plugin inside it
    a.addContentTypeParser("application/json", { parseAs: "buffer" }, (_r: any, body: any, done: any) => { try { done(null, JSON.parse(body.toString("utf8"))); } catch (e: any) { done(e, undefined); } });
    await a.register(emailCompliancePublicRoutes);
    await a.ready();
    return a;
};

describe("public unsubscribe endpoints", () => {
    it("GET shows a confirm page and changes nothing (link scanners fetch links)", async () => {
        const a = await app();
        const res = await a.inject({ method: "GET", url: `/api/v1/email/unsubscribe/${tokenFor()}` });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/text\/html/);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.body).toContain("<form method=\"post\"");
        expect(res.body).toContain("j***@example.com");
        expect(res.body).not.toContain("jane@example.com");
        expect(await isSuppressed("ws-1", "email", "jane@example.com")).toBe(false);
        expect(fake.db.t.consent_records).toHaveLength(0);
    });

    it("escapes the address on the page", async () => {
        const a = await app();
        const res = await a.inject({ method: "GET", url: `/api/v1/email/unsubscribe/${tokenFor({ e: "<script>@x.co" })}` });
        expect(res.body).not.toContain("<script>");
    });

    it("POST with the RFC 8058 body (form-encoded) unsubscribes: ledger, suppression, events", async () => {
        const a = await app();
        const res = await a.inject({ method: "POST", url: `/api/v1/email/unsubscribe/${tokenFor()}`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "List-Unsubscribe=One-Click" });
        expect(res.statusCode).toBe(200);
        expect(await isSuppressed("ws-1", "email", "jane@example.com")).toBe(true);
        expect(fake.db.t.consent_records[0]).toMatchObject({ status: "unsubscribed", source: "unsubscribe_link", person_id: "person-1" });
        expect(JSON.parse(fake.db.t.consent_records[0]!.evidence_json)).toMatchObject({ via: "one_click", campaign_id: "camp-1" });
        expect(fake.db.t.activity_events.map((e: any) => e.action)).toEqual(["email.unsubscribed"]);
        expect(fake.db.t.activity_events[0]).toMatchObject({ entity_type: "lead", entity_id: "lead-1", actor_type: "contact" });
        expect(fake.db.t.email_events[0]).toMatchObject({ event_type: "unsubscribed", email_account_id: "acct-1" });
    });

    it("POST works with another content type, with none, and with the confirm form", async () => {
        const a = await app();
        for (const [i, opts] of [
            { headers: { "content-type": "text/plain" }, payload: "List-Unsubscribe=One-Click" },
            { headers: {}, payload: undefined },
            { headers: { "content-type": "multipart/mixed; boundary=x" }, payload: "--x--" },
        ].entries()) {
            fake.db.reset();
            fake.db.t.email_accounts.push({ id: "acct-1", workspace_id: "ws-1", status: "active" });
            const res = await a.inject({ method: "POST", url: `/api/v1/email/unsubscribe/${tokenFor()}`, ...(opts as any) });
            expect(res.statusCode, `case ${i}`).toBe(200);
            expect(await isSuppressed("ws-1", "email", "jane@example.com")).toBe(true);
        }
        fake.db.reset();
        const res = await a.inject({ method: "POST", url: `/api/v1/email/unsubscribe/${tokenFor()}`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "confirm=1" });
        expect(JSON.parse(fake.db.t.consent_records[0]!.evidence_json).via).toBe("confirm_page");
        expect(res.body).toContain("You are unsubscribed");
    });

    it("is idempotent: the same link twice leaves one ledger row and one event", async () => {
        const a = await app();
        for (let i = 0; i < 2; i++) await a.inject({ method: "POST", url: `/api/v1/email/unsubscribe/${tokenFor()}`, payload: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
        expect(fake.db.t.consent_records).toHaveLength(1);
        expect(fake.db.t.activity_events).toHaveLength(1);
        expect(fake.db.t.email_events).toHaveLength(1);
    });

    it("a forged, changed or missing token is a 404 and writes nothing", async () => {
        const a = await app();
        const good = tokenFor();
        const forged = `${Buffer.from(JSON.stringify({ w: "ws-1", e: "victim@example.com" })).toString("base64url")}.${good.split(".")[1]}`;
        for (const t of [forged, "garbage", `${good}x`]) {
            expect((await a.inject({ method: "POST", url: `/api/v1/email/unsubscribe/${t}` })).statusCode).toBe(404);
            expect((await a.inject({ method: "GET", url: `/api/v1/email/unsubscribe/${t}` })).statusCode).toBe(404);
        }
        expect(fake.db.t.consent_records).toHaveLength(0);
        expect(fake.db.t.channel_suppressions).toHaveLength(0);
    });
});

describe("long tokens", () => {
    it("a token much longer than Fastify's 100-character parameter limit still routes", async () => {
        const a = await app();
        const long = tokenFor({ e: `${"x".repeat(120)}@example.com` });
        expect(long.length).toBeGreaterThan(250);
        expect((await a.inject({ method: "GET", url: `/api/v1/email/unsubscribe/${long}` })).statusCode).toBe(200);
    });
});

describe("authenticated compliance routes inherit the hooks of the plugin they are registered in", () => {
    const build = async (role: string | null = "owner", redis?: any) => {
        const a = Fastify();
        if (redis) a.decorate("redis", redis);
        // the shape of routes/email-accounts/index.ts: hooks first, then the child plugin
        await a.register(async (f: any) => {
            f.addHook("preHandler", async (req: any, reply: any) => {
                if (req.headers.authorization !== "ok") return reply.code(401).send({ error: "no" });
                req.workspace = { id: "ws-1", ...(role ? { role } : {}) };
                req.auth = { userId: "u1" };
            });
            await f.register(emailComplianceRoutes);
        });
        await a.ready();
        return a;
    };
    const H = { authorization: "ok" };

    it("401 without auth, and an owner can add and lift a manual entry (with a note)", async () => {
        const a = await build("owner");
        expect((await a.inject({ method: "GET", url: "/api/v1/email-suppressions" })).statusCode).toBe(401);
        expect((await a.inject({ method: "GET", url: "/api/v1/email-accounts/acct-1/dns-check" })).statusCode).toBe(401);
        const add = await a.inject({ method: "POST", url: "/api/v1/email-suppressions", headers: H, payload: { identifier: "Blocked@Example.com" } });
        expect(add.statusCode).toBe(201);
        expect(await isSuppressed("ws-1", "email", "blocked@example.com")).toBe(true);
        expect(fake.db.t.channel_suppressions[0]).toMatchObject({ reason: "manual" });
        expect((await a.inject({ method: "GET", url: "/api/v1/email-suppressions", headers: H })).statusCode).toBe(200);
        const lift = await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "blocked@example.com", note: "entered by mistake" } });
        expect(lift.statusCode).toBe(200);
        expect(await isSuppressed("ws-1", "email", "blocked@example.com")).toBe(false);
        expect(fake.db.t.consent_records.some((c: any) => c.status === "granted" && JSON.parse(c.evidence_json).admin_release)).toBe(true);
        expect((await a.inject({ method: "GET", url: "/api/v1/email-accounts/nope/deliverability", headers: H })).statusCode).toBe(404);
        expect((await a.inject({ method: "POST", url: "/api/v1/email-suppressions", headers: H, payload: { identifier: "x" } })).statusCode).toBeGreaterThanOrEqual(400);
    });

    it("a member or viewer gets 403 on all three suppression routes and nothing changes", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "bad@example.com", reason: "hard_bounce", source: "t" });
        for (const role of ["member", "viewer", null]) {
            const a = await build(role);
            expect((await a.inject({ method: "GET", url: "/api/v1/email-suppressions", headers: H })).statusCode).toBe(403);
            expect((await a.inject({ method: "POST", url: "/api/v1/email-suppressions", headers: H, payload: { identifier: "x@example.com" } })).statusCode).toBe(403);
            expect((await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "bad@example.com", note: "please" } })).statusCode).toBe(403);
        }
        expect(await isSuppressed("ws-1", "email", "bad@example.com")).toBe(true);
        expect(await isSuppressed("ws-1", "email", "x@example.com")).toBe(false);
    });

    it("an admin can lift a hard bounce, but the lift needs a note", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "bad@example.com", reason: "hard_bounce", source: "t" });
        const a = await build("admin");
        const noNote = await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "bad@example.com" } });
        expect(noNote.statusCode).toBeGreaterThanOrEqual(400);
        expect(noNote.statusCode).toBeLessThan(500);
        expect(await isSuppressed("ws-1", "email", "bad@example.com")).toBe(true);
        expect((await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "bad@example.com", note: "  " } })).statusCode).toBeGreaterThanOrEqual(400);
        const ok = await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "bad@example.com", note: "mailbox fixed, confirmed by phone" } });
        expect(ok.statusCode).toBe(200);
        expect(await isSuppressed("ws-1", "email", "bad@example.com")).toBe(false);
    });

    it("409 for an unsubscribe, withdrawal, stop request, abuse or complaint: only the contact can undo those", async () => {
        const a = await build("owner");
        for (const reason of ["unsubscribed", "withdrawn", "stop_request", "abuse", "complaint"] as const) {
            await suppress({ workspaceId: "ws-1", channel: "email", identifier: `${reason}@example.com`, reason, source: "t" });
            const res = await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: `${reason}@example.com`, note: "customer asked me to" } });
            expect(res.statusCode).toBe(409);
            expect(await isSuppressed("ws-1", "email", `${reason}@example.com`)).toBe(true);
        }
        expect((await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "nobody@example.com", note: "no such row" } })).statusCode).toBe(404);
    });

    it("dns-check answers 400 for a private-suffix sending domain (not 422), 422 only when there is no domain at all", async () => {
        const a = await build("member");
        fake.db.t.email_accounts[0]!.email_address = "me@box.internal";
        const r = await a.inject({ method: "GET", url: "/api/v1/email-accounts/acct-1/dns-check", headers: H });
        expect(r.statusCode).toBe(400);
        expect(JSON.parse(r.body).error).toMatch(/public domain/);
        fake.db.t.email_accounts[0]!.email_address = "";
        expect((await a.inject({ method: "GET", url: "/api/v1/email-accounts/acct-1/dns-check", headers: H })).statusCode).toBe(422);
    });

    it("lift with email_account_id attaches the event to that mailbox; a mailbox of another workspace is a 404", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "far@elsewhere.test", reason: "hard_bounce", source: "t" });
        const a = await build("owner");
        const foreign = await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "far@elsewhere.test", note: "fixed", email_account_id: "acct-other" } });
        expect(foreign.statusCode).toBe(404);
        const ok = await a.inject({ method: "POST", url: "/api/v1/email-suppressions/lift", headers: H, payload: { identifier: "far@elsewhere.test", note: "fixed", email_account_id: "acct-1" } });
        expect(ok.statusCode).toBe(200);
        expect(fake.db.t.activity_events.find((e: any) => e.action === "consent.changed")).toMatchObject({ entity_type: "email_account", entity_id: "acct-1" });
    });

    it("a Redis key that lost its expiry (first expire failed) gets one again on the next call", async () => {
        const store = new Map<string, { n: number; ttl: number }>();
        let failExpire = true;
        const redis = {
            incr: async (k: string) => { const e = store.get(k) ?? { n: 0, ttl: -1 }; e.n++; store.set(k, e); return e.n; },
            ttl: async (k: string) => store.get(k)!.ttl,
            expire: async (k: string, s: number) => { if (failExpire) { failExpire = false; throw new Error("redis hiccup"); } store.get(k)!.ttl = s; return 1; },
        };
        resetMemoryWindows();
        await underLimit(redis, "k", 10, 60);
        expect(store.get("rl:k")!.ttl).toBe(-1);
        await underLimit(redis, "k", 10, 60);
        expect(store.get("rl:k")!.ttl).toBe(60);
    });

    it("the DNS check is limited to 10 a minute per workspace, with Redis or without", async () => {
        fake.db.t.email_accounts[0]!.email_address = "me@x.test";
        const resolveTxt = vi.spyOn((await import("node:dns/promises")).Resolver.prototype, "resolveTxt").mockResolvedValue([] as any);
        try {
            for (const redis of [undefined, (() => { const n = new Map<string, number>(); return { incr: async (k: string) => { n.set(k, (n.get(k) ?? 0) + 1); return n.get(k)!; }, expire: async () => 1 }; })()]) {
                resetMemoryWindows();
                const a = await build("member", redis);
                const codes: number[] = [];
                for (let i = 0; i < 12; i++) codes.push((await a.inject({ method: "GET", url: "/api/v1/email-accounts/acct-1/dns-check", headers: H })).statusCode);
                expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
                expect(codes.slice(10)).toEqual([429, 429]);
            }
        } finally {
            resolveTxt.mockRestore();
        }
    });
});
