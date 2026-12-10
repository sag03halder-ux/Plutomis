/** /api/v1/me/push: validation, ownership, revoke, preferences defaults. The database is an in memory fake (mobile-push-fakedb.ts). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("@plutomis/db", async () => (await import("./mobile-push-fakedb.js")).dbModule);
const access = vi.hoisted(() => ({ resolveWorkspaceAccess: vi.fn(async (_u: string, ws: string) => (ws === "ws-mine" ? { role: "member", source: "table" } : null)) }));
vi.mock("../lib/workspace-role.js", () => access);

import mePushRoutes from "../routes/me-push/index.js";
import { fake } from "./mobile-push-fakedb.js";

async function app() {
    const f: any = Fastify();
    f.decorate("authenticate", async (request: any, reply: any) => {
        const user = request.headers["x-test-user"];
        if (!user) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "No active session found" } });
        request.auth = { userId: user };
    });
    await f.register(mePushRoutes);
    return f;
}
const TOKEN_A = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const TOKEN_B = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";
const as = (user: string) => ({ "x-test-user": user });
const register = (f: any, user: string, body: any) => f.inject({ method: "POST", url: "/api/v1/me/push/devices", headers: as(user), payload: body });

beforeEach(() => {
    fake.reset();
    access.resolveWorkspaceAccess.mockClear();
});

describe("auth", () => {
    it("every route needs a signed in user", async () => {
        const f = await app();
        for (const [method, url] of [["POST", "/api/v1/me/push/devices"], ["DELETE", `/api/v1/me/push/devices/${encodeURIComponent(TOKEN_A)}`], ["GET", "/api/v1/me/push/preferences"], ["PUT", "/api/v1/me/push/preferences"]] as const) {
            const res = await f.inject({ method, url, payload: {} });
            expect(res.statusCode, `${method} ${url}`).toBe(401);
        }
    });
});

describe("POST /devices", () => {
    it("registers a token for the signed in user (201), and refreshes it on the second call (200)", async () => {
        const f = await app();
        const first = await register(f, "u1", { token: TOKEN_A, platform: "ios", app_version: "1.0.0", device_name: "Sam's iPhone", workspace_id: "ws-mine" });
        expect(first.statusCode).toBe(201);
        expect(first.json()).toMatchObject({ success: true, data: { registered: true, push_enabled: false } });
        expect(fake.tokens).toHaveLength(1);
        expect(fake.tokens[0]).toMatchObject({ user_id: "u1", platform: "ios", token: TOKEN_A, app_version: "1.0.0", device_name: "Sam's iPhone", workspace_id: "ws-mine", revoked_at: null });
        const second = await register(f, "u1", { token: TOKEN_A, platform: "ios", app_version: "1.0.1" });
        expect(second.statusCode).toBe(200);
        expect(fake.tokens).toHaveLength(1);
        expect(fake.tokens[0].app_version).toBe("1.0.1");
    });

    it("brings a revoked token back to life", async () => {
        const f = await app();
        await register(f, "u1", { token: TOKEN_A, platform: "android" });
        fake.tokens[0].revoked_at = new Date();
        await register(f, "u1", { token: TOKEN_A, platform: "android" });
        expect(fake.tokens[0].revoked_at).toBeNull();
    });

    it("a phone that signs in as another user moves to that user: the user is always the caller, never taken from the body", async () => {
        const f = await app();
        await register(f, "u1", { token: TOKEN_A, platform: "ios" });
        await register(f, "u2", { token: TOKEN_A, platform: "ios" });
        expect(fake.tokens).toHaveLength(1);
        expect(fake.tokens[0].user_id).toBe("u2");
        const withUserId = await register(f, "u1", { token: TOKEN_B, platform: "ios", user_id: "u9" });
        expect(withUserId.statusCode).toBe(400); // strict body: no smuggled fields
    });

    it("validates the body", async () => {
        const f = await app();
        for (const body of [
            {},
            { token: TOKEN_A },
            { platform: "ios" },
            { token: "short", platform: "ios" },
            { token: TOKEN_A, platform: "windows" },
            { token: "not-an-expo-token-but-long-enough", platform: "ios" },
            { token: "x".repeat(300), platform: "web" },
            { token: TOKEN_A, platform: "ios", device_name: "n".repeat(121) },
        ]) {
            const res = await register(f, "u1", body);
            expect(res.statusCode, JSON.stringify(body).slice(0, 80)).toBe(400);
            expect(res.json().error.code).toBe("validation_error");
        }
        expect(fake.tokens).toHaveLength(0);
    });

    it("a web token may be any string (it is not an Expo token)", async () => {
        const res = await register(await app(), "u1", { token: "web-push-endpoint-1234567890", platform: "web" });
        expect(res.statusCode).toBe(201);
    });

    it("refuses a workspace the user cannot open", async () => {
        const res = await register(await app(), "u1", { token: TOKEN_A, platform: "ios", workspace_id: "ws-other" });
        expect(res.statusCode).toBe(403);
        expect(fake.tokens).toHaveLength(0);
    });
});

describe("DELETE /devices/:token", () => {
    it("revokes the user's own token (the row stays, with revoked_at)", async () => {
        const f = await app();
        await register(f, "u1", { token: TOKEN_A, platform: "ios" });
        const res = await f.inject({ method: "DELETE", url: `/api/v1/me/push/devices/${encodeURIComponent(TOKEN_A)}`, headers: as("u1") });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, data: { revoked: true } });
        expect(fake.tokens[0].revoked_at).toBeInstanceOf(Date);
    });

    it("cannot revoke somebody else's token: 404, the token is untouched", async () => {
        const f = await app();
        await register(f, "u1", { token: TOKEN_A, platform: "ios" });
        const res = await f.inject({ method: "DELETE", url: `/api/v1/me/push/devices/${encodeURIComponent(TOKEN_A)}`, headers: as("u2") });
        expect(res.statusCode).toBe(404);
        expect(fake.tokens[0].revoked_at).toBeNull();
    });

    it("an unknown token is a 404", async () => {
        const res = await (await app()).inject({ method: "DELETE", url: `/api/v1/me/push/devices/${encodeURIComponent(TOKEN_B)}`, headers: as("u1") });
        expect(res.statusCode).toBe(404);
    });
});

describe("preferences", () => {
    it("GET gives the defaults (plan D5) before anything was saved", async () => {
        const res = await (await app()).inject({ method: "GET", url: "/api/v1/me/push/preferences", headers: as("u1") });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toEqual({
            categories: { reply_received: true, draft_waiting: true, meeting_booked: true, meeting_starting: true, needs_you: false, daily_briefing: false },
            quiet_hours_start: null, quiet_hours_end: null, timezone: "UTC", updated_at: null,
        });
    });

    it("PUT changes only the keys sent, and each user has their own", async () => {
        const f = await app();
        const put = (user: string, body: any) => f.inject({ method: "PUT", url: "/api/v1/me/push/preferences", headers: as(user), payload: body });
        let res = await put("u1", { categories: { needs_you: true, reply_received: false } });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.categories).toEqual({ reply_received: false, draft_waiting: true, meeting_booked: true, meeting_starting: true, needs_you: true, daily_briefing: false });
        res = await put("u1", { quiet_hours_start: "22:00", quiet_hours_end: "07:00", timezone: "Asia/Kolkata" });
        expect(res.json().data).toMatchObject({ quiet_hours_start: "22:00", quiet_hours_end: "07:00", timezone: "Asia/Kolkata" });
        expect(res.json().data.categories.needs_you).toBe(true); // kept from the first call
        res = await put("u1", { quiet_hours_start: null, quiet_hours_end: null });
        expect(res.json().data).toMatchObject({ quiet_hours_start: null, quiet_hours_end: null, timezone: "Asia/Kolkata" });
        const other = await f.inject({ method: "GET", url: "/api/v1/me/push/preferences", headers: as("u2") });
        expect(other.json().data.categories.needs_you).toBe(false);
        // the saved JSON is plain text with only the known keys
        expect(Object.keys(JSON.parse(fake.prefs.get("u1").categories)).sort()).toEqual(["daily_briefing", "draft_waiting", "meeting_booked", "meeting_starting", "needs_you", "reply_received"]);
    });

    it("validates categories, quiet hours and the time zone", async () => {
        const f = await app();
        const put = (body: any) => f.inject({ method: "PUT", url: "/api/v1/me/push/preferences", headers: as("u1"), payload: body });
        for (const body of [
            { categories: { bogus: true } },
            { categories: { reply_received: "yes" } },
            { quiet_hours_start: "9pm", quiet_hours_end: "07:00" },
            { quiet_hours_start: "24:00", quiet_hours_end: "07:00" },
            { quiet_hours_start: "22:00" },
            { quiet_hours_start: "22:00", quiet_hours_end: null },
            { timezone: "Mars/Olympus" },
            { timezone: 5 },
            { somethingElse: 1 },
        ]) {
            const res = await put(body);
            expect(res.statusCode, JSON.stringify(body)).toBe(400);
        }
        expect(fake.prefs.size).toBe(0);
        expect((await put({})).statusCode).toBe(200);
    });
});
