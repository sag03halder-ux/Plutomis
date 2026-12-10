import { describe, expect, it, vi } from "vitest";
import { requestToken } from "../services/calendar/providers/google-oauth.js";

const ok = () => new Response(JSON.stringify({ access_token: "a", expires_in: 3600, refresh_token: "r", scope: "s" }), { status: 200, headers: { "content-type": "application/json" } });
const netErr = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });

describe("requestToken network failures", () => {
    it("retries once when the first attempt never reached Google", async () => {
        const fetchImpl = vi.fn().mockRejectedValueOnce(netErr("ETIMEDOUT")).mockResolvedValueOnce(ok());
        const t = await requestToken(fetchImpl as any, { grant_type: "authorization_code" });
        expect(t.accessToken).toBe("a");
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
    it("fails as transient after two failed attempts and keeps the cause for the log, not for the person", async () => {
        const fetchImpl = vi.fn().mockRejectedValue(netErr("EAI_AGAIN"));
        await expect(requestToken(fetchImpl as any, { grant_type: "authorization_code" })).rejects.toMatchObject({ code: "transient", message: "Could not reach Google's token endpoint", detail: "EAI_AGAIN" });
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
    it("does not retry when Google answered (the code may be consumed)", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
        await expect(requestToken(fetchImpl as any, { grant_type: "authorization_code" })).rejects.toMatchObject({ name: "GoogleGrantError" });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
});

import { listCalendarsWithToken } from "../services/calendar/providers/google.js";

const listOk = () => new Response(JSON.stringify({ items: [{ id: "me@x.test", summary: "Me", primary: true, accessRole: "owner", timeZone: "UTC" }] }), { status: 200, headers: { "content-type": "application/json" } });

describe("listCalendarsWithToken at connect time", () => {
    it("retries a network failure and a 503 before giving up, so a blip does not throw the new grant away", async () => {
        const fetchImpl = vi
            .fn()
            .mockRejectedValueOnce(netErr("ECONNRESET"))
            .mockResolvedValueOnce(new Response("{}", { status: 503 }))
            .mockResolvedValueOnce(listOk());
        const cals = await listCalendarsWithToken(fetchImpl as any, "tok");
        expect(cals.length).toBe(1);
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
    it("after three network failures it throws a transient error that carries the cause for the log", async () => {
        const fetchImpl = vi.fn().mockRejectedValue(netErr("ETIMEDOUT"));
        await expect(listCalendarsWithToken(fetchImpl as any, "tok")).rejects.toMatchObject({ code: "transient", detail: "ETIMEDOUT" });
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
    it("does not retry a refused request (API disabled, quota) and keeps Google's status and reason for the log", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { errors: [{ reason: "accessNotConfigured" }], message: "disabled" } }), { status: 403 }));
        await expect(listCalendarsWithToken(fetchImpl as any, "tok")).rejects.toMatchObject({ status: 403 });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
});
