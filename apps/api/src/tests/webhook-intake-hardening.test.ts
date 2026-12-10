/** Review fixes that need no database: log redaction of the route key, kinds checked before any write, atomic Redis counter, bounded lock. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: db.query, queryOne: db.queryOne, execute: db.execute, getPool: vi.fn() }));
const resolve = vi.hoisted(() => ({ resolvePerson: vi.fn() }));
vi.mock("../services/crm/identity.service.js", async (orig) => ({ ...(await orig<any>()), resolvePerson: resolve.resolvePerson }));

import { logSafeRequestUrl, logSafeUrl, REDACTED } from "../lib/log-safe-url.js";
import { allowHit, resetLocalRateLimitsForTests } from "../services/webhook-intake/rate-limit.js";
import { drainTick } from "../plugins/webhook-drain.js";
import { attachChannelIdentifier, resetKindCacheForTests, resolveChannelPerson, UnsupportedIdentifierKindError } from "../services/crm/channel-identity.service.js";

const KEY = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";

describe("the route key never reaches a log", () => {
    it("is redacted when no route matched (a 404 has no pattern), with and without a query", () => {
        expect(logSafeUrl(`/api/v1/hooks/meta/${KEY}`)).toBe(`/api/v1/hooks/meta/${REDACTED}`);
        expect(logSafeUrl(`/api/v1/hooks/nope/${KEY}?hub.verify_token=x&hub.challenge=1`)).toBe(`/api/v1/hooks/nope/${REDACTED}?hub.verify_token=${REDACTED}&hub.challenge=${REDACTED}`);
        expect(logSafeUrl(`/api/v1/hooks/meta/${KEY}/extra`)).toBe(`/api/v1/hooks/meta/${REDACTED}/extra`);
        expect(logSafeUrl(`/api/v1/hooks//${KEY}`)).not.toContain(KEY);
        expect(logSafeRequestUrl({ url: `/api/v1/hooks/x/${KEY}?crc_token=abc` })).not.toContain(KEY);
    });
    it("is redacted when the route matched too", () => {
        expect(logSafeUrl(`/api/v1/hooks/meta/${KEY}`, "/api/v1/hooks/:provider/:endpointKey")).not.toContain(KEY);
    });
    it("leaves every other URL exactly as before", () => {
        expect(logSafeUrl("/api/v1/hooks")).toBe("/api/v1/hooks");
        expect(logSafeUrl("/api/v1/hooks/")).toBe("/api/v1/hooks/");
        expect(logSafeUrl("/api/v1/webhooks/stripe")).toBe("/api/v1/webhooks/stripe");
        expect(logSafeUrl("/api/v1/leads/abc?x=1")).toBe(`/api/v1/leads/abc?x=${REDACTED}`);
        expect(logSafeUrl("/public/raise-deck/tok123", "/public/raise-deck/:token")).toBe(`/public/raise-deck/${REDACTED}`);
    });
});

describe("a kind the database cannot store fails BEFORE anything is written", () => {
    const column = (type: string) => db.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("information_schema.COLUMNS")) return { column_type: type };
        if (sql.includes("FROM people")) return { id: "p1", merged_into: null };
        return null;
    });
    const OLD = "enum('linkedin_provider_id','member_urn','linkedin_slug','sales_nav_id','email','phone')";
    const NEW = OLD.slice(0, -1) + ",'facebook_psid','instagram_id','x_user_id','x_handle','reddit_username')";
    beforeEach(() => {
        resetKindCacheForTests();
        // the read-back after resolvePerson finds every identifier
        db.query.mockReset().mockResolvedValue([{ person_id: "p1", kind: "email", value_norm: "x" }]);
        db.queryOne.mockReset();
        db.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
        resolve.resolvePerson.mockReset().mockResolvedValue({ person_id: "p1", created: true, conflict_person_ids: [], identifiers_attached: 1 });
    });

    it("attach: throws, and no INSERT is issued", async () => {
        column(OLD);
        await expect(attachChannelIdentifier("ws", "p1", { kind: "x_handle", value: "jack" })).rejects.toBeInstanceOf(UnsupportedIdentifierKindError);
        expect(db.execute).not.toHaveBeenCalled();
    });
    it("resolve: throws before resolvePerson, so no orphan person is created", async () => {
        column(OLD);
        await expect(resolveChannelPerson("ws", [{ kind: "email", value: "a@b.co" }, { kind: "reddit_username", value: "spez" }])).rejects.toThrow(/apply migration 226/);
        expect(resolve.resolvePerson).not.toHaveBeenCalled();
        expect(db.execute).not.toHaveBeenCalled();
    });
    it("original kinds need no check and work on a database without 226", async () => {
        column(OLD);
        await resolveChannelPerson("ws", [{ kind: "email", value: "a@b.co" }, { kind: "phone", value: "14155550123", assume_e164: true }]);
        expect(resolve.resolvePerson).toHaveBeenCalledTimes(1);
        expect(db.queryOne.mock.calls.some((c) => String(c[0]).includes("information_schema"))).toBe(false);
    });
    it("with 226 applied the same call goes through, and the answer is cached (no re-read per call)", async () => {
        column(NEW);
        await resolveChannelPerson("ws", [{ kind: "x_handle", value: "jack" }]);
        await resolveChannelPerson("ws", [{ kind: "reddit_username", value: "spez" }]);
        expect(resolve.resolvePerson).toHaveBeenCalledTimes(2);
        expect(db.queryOne.mock.calls.filter((c) => String(c[0]).includes("information_schema"))).toHaveLength(1);
    });
    it("a partly applied enum names only the missing kinds", async () => {
        column(OLD.slice(0, -1) + ",'x_handle')");
        await expect(resolveChannelPerson("ws", [{ kind: "x_handle", value: "jack" }, { kind: "facebook_psid", scope: "1", value: "2" }])).rejects.toMatchObject({ kinds: ["facebook_psid"] });
    });
});

describe("rate limit counter is one atomic Redis step", () => {
    beforeEach(() => resetLocalRateLimitsForTests());
    it("INCR and EXPIRE run as one script, so a timeout cannot leave a counter without a TTL", async () => {
        const redis = { eval: vi.fn(async () => 1) };
        expect(await allowHit(redis as any, "ip", "1.2.3.4", 5)).toBe(true);
        expect(redis.eval).toHaveBeenCalledTimes(1);
        const [script, numKeys, key, ttl] = redis.eval.mock.calls[0] as any[];
        expect(script).toContain("INCR");
        expect(script).toContain("EXPIRE");
        expect([numKeys, key.startsWith("whin:rl:ip:1.2.3.4:"), ttl]).toEqual([1, true, 65]);
    });
    it("over the limit is refused; a hanging Redis falls back to the local counter", async () => {
        expect(await allowHit({ eval: async () => 6 } as any, "ip", "a", 5)).toBe(false);
        const hang = { eval: () => new Promise(() => undefined) };
        expect(await allowHit(hang as any, "ip", "b", 1)).toBe(true);
        expect(await allowHit(hang as any, "ip", "b", 1)).toBe(false);
    }, 10_000);
});

describe("the drain lock is bounded", () => {
    it("a Redis that never answers the lock makes the tick skip (and say so), not hang", async () => {
        const redis = { set: vi.fn(() => new Promise(() => undefined)), eval: vi.fn(async () => 0) };
        const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
        const started = Date.now();
        expect(await drainTick(redis as any, log, { lastPurgeAt: Date.now() }, () => Date.now(), 100)).toBe(false);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ err: expect.stringContaining("timed out") }), expect.stringContaining("lock unavailable"));
        // a SET that lands late must not leave a lock nobody holds: released by token
        expect(redis.eval).toHaveBeenCalledTimes(1);
    });
});
