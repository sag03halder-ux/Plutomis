import { describe, expect, it, vi } from "vitest";
import { checkReceipts, sendMessages } from "../services/push/sender.service.js";
import { buildExpoMessage, EXPO_PUSH_URL, EXPO_RECEIPTS_URL } from "../lib/mobile-push.js";

vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), getPool: () => ({}) }));

const ev = { userId: "u1", category: "reply_received" as const, title: "T", body: "first\nsecond", path: "/inbox/x" };
const msgs = (n: number) => Array.from({ length: n }, (_, i) => buildExpoMessage(`ExponentPushToken[tok${i}]`, ev));
const okTickets = (batch: any[]) => batch.map((_, i) => ({ status: "ok", id: `ticket-${i}-${Math.random().toString(36).slice(2, 8)}` }));
const res = (data: any, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const noSleep = async () => undefined;

describe("sendMessages", () => {
    it("sends 250 messages in 3 requests of 100, 100 and 50, in order", async () => {
        const calls: any[] = [];
        const fetchFn = vi.fn(async (url: string, init: any) => {
            const batch = JSON.parse(init.body);
            calls.push({ url, size: batch.length, first: batch[0].to });
            return res({ data: okTickets(batch) });
        });
        const r = await sendMessages(msgs(250), { fetchFn, env: {} as any });
        expect(calls.map((c) => c.size)).toEqual([100, 100, 50]);
        expect(calls.every((c) => c.url === EXPO_PUSH_URL)).toBe(true);
        expect(calls.map((c) => c.first)).toEqual(["ExponentPushToken[tok0]", "ExponentPushToken[tok100]", "ExponentPushToken[tok200]"]);
        expect(r).toMatchObject({ sent: 250, failed: 0, revoked: 0 });
        expect(r.tickets).toHaveLength(250);
    });

    it("sends the access token as a bearer header only when EXPO_ACCESS_TOKEN is set", async () => {
        const seen: Record<string, string>[] = [];
        const fetchFn = vi.fn(async (_u: string, init: any) => (seen.push(init.headers), res({ data: okTickets(JSON.parse(init.body)) })));
        await sendMessages(msgs(1), { fetchFn, env: { EXPO_ACCESS_TOKEN: "secret-token" } as any });
        await sendMessages(msgs(1), { fetchFn, env: {} as any });
        expect(seen[0].Authorization).toBe("Bearer secret-token");
        expect(seen[1].Authorization).toBeUndefined();
        expect(seen[1]["Content-Type"]).toBe("application/json");
    });

    it("revokes a token at once when Expo answers DeviceNotRegistered, and keeps counting the others as sent", async () => {
        const fetchFn = vi.fn(async (_u: string, init: any) => {
            const batch = JSON.parse(init.body);
            return res({ data: batch.map((m: any, i: number) => (i === 1 ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: `t${i}` })) });
        });
        const revoke = vi.fn(async (tokens: string[]) => tokens.length);
        const r = await sendMessages(msgs(3), { fetchFn, revoke, env: {} as any });
        expect(revoke).toHaveBeenCalledTimes(1);
        expect(revoke).toHaveBeenCalledWith(["ExponentPushToken[tok1]"]);
        expect(r).toMatchObject({ sent: 2, failed: 1, revoked: 1 });
    });

    it("another error (MessageRateExceeded) is a failure but does not revoke the token", async () => {
        const fetchFn = vi.fn(async () => res({ data: [{ status: "error", message: "slow down", details: { error: "MessageRateExceeded" } }] }));
        const revoke = vi.fn(async () => 0);
        const warn = vi.fn();
        const r = await sendMessages(msgs(1), { fetchFn, revoke, log: { warn }, env: {} as any });
        expect(revoke).not.toHaveBeenCalled();
        expect(r).toMatchObject({ sent: 0, failed: 1, revoked: 0 });
        expect(warn).toHaveBeenCalled();
    });

    it("retries a batch once after a 500 or a network error, then gives up without throwing", async () => {
        const retry = vi.fn().mockResolvedValueOnce(res({}, 500)).mockResolvedValueOnce(res({ data: [{ status: "ok", id: "a" }] }));
        const r1 = await sendMessages(msgs(1), { fetchFn: retry as any, sleep: noSleep, env: {} as any });
        expect(retry).toHaveBeenCalledTimes(2);
        expect(r1.sent).toBe(1);

        const boom = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
        const error = vi.fn();
        const r2 = await sendMessages(msgs(2), { fetchFn: boom as any, sleep: noSleep, log: { warn: vi.fn(), error }, env: {} as any });
        expect(boom).toHaveBeenCalledTimes(2);
        expect(r2).toMatchObject({ sent: 0, failed: 2 });
    });

    it("does not retry a 400 (a request Expo refused)", async () => {
        const fetchFn = vi.fn(async () => res({ errors: [{ code: "VALIDATION_ERROR" }] }, 400));
        const r = await sendMessages(msgs(1), { fetchFn: fetchFn as any, sleep: noSleep, log: { error: vi.fn() }, env: {} as any });
        expect(fetchFn).toHaveBeenCalledTimes(1);
        expect(r.failed).toBe(1);
    });

    it("a batch that fails does not stop the next batch", async () => {
        let n = 0;
        const fetchFn = vi.fn(async (_u: string, init: any) => (++n === 1 ? res({}, 400) : res({ data: okTickets(JSON.parse(init.body)) })));
        const r = await sendMessages(msgs(150), { fetchFn: fetchFn as any, sleep: noSleep, log: { error: vi.fn() }, env: {} as any });
        expect(r).toMatchObject({ sent: 50, failed: 100 });
    });

    it("a short answer never counts the missing tickets as sent", async () => {
        const fetchFn = vi.fn(async () => res({ data: [{ status: "ok", id: "a" }] }));
        const r = await sendMessages(msgs(3), { fetchFn: fetchFn as any, env: {} as any });
        expect(r).toMatchObject({ sent: 1, failed: 2 });
    });

    it("nothing leaves except the built messages (no full message body in the request)", async () => {
        let raw = "";
        const fetchFn = vi.fn(async (_u: string, init: any) => ((raw = init.body), res({ data: okTickets(JSON.parse(init.body)) })));
        await sendMessages([buildExpoMessage("ExponentPushToken[abcd]", { ...ev, body: "visible line\nSECRET REST OF THE MESSAGE" })], { fetchFn, env: {} as any });
        expect(raw).toContain("visible line");
        expect(raw).not.toContain("SECRET");
    });
});

describe("checkReceipts", () => {
    it("revokes the tokens whose receipt says DeviceNotRegistered", async () => {
        const fetchFn = vi.fn(async (url: string, init: any) => {
            expect(url).toBe(EXPO_RECEIPTS_URL);
            expect(JSON.parse(init.body).ids).toEqual(["t1", "t2"]);
            return res({ data: { t1: { status: "ok" }, t2: { status: "error", details: { error: "DeviceNotRegistered" } } } });
        });
        const revoke = vi.fn(async (tokens: string[]) => tokens.length);
        const r = await checkReceipts([{ id: "t1", token: "ExponentPushToken[one]" }, { id: "t2", token: "ExponentPushToken[two]" }], { fetchFn: fetchFn as any, revoke, env: {} as any });
        expect(revoke).toHaveBeenCalledWith(["ExponentPushToken[two]"]);
        expect(r).toEqual({ checked: 2, revoked: 1 });
    });
});
