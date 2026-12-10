/** /api/v1/me/push/live-activities: validation, ownership, token moves, switches. The database is an in memory fake. Works with the flags off. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("@plutomis/db", async () => (await import("./live-activities-fakedb.js")).dbModule);
const access = vi.hoisted(() => ({ resolveWorkspaceAccess: vi.fn(async (_u: string, ws: string) => (ws === "ws-mine" ? { role: "member", source: "table" } : null)) }));
vi.mock("../lib/workspace-role.js", () => access);

import liveActivitiesRoutes from "../routes/me-push/live-activities.js";
import { fake } from "./live-activities-fakedb.js";

async function app() {
    const f: any = Fastify();
    f.decorate("authenticate", async (request: any, reply: any) => {
        const user = request.headers["x-test-user"];
        if (!user) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "No active session found" } });
        request.auth = { userId: user };
    });
    await f.register(liveActivitiesRoutes);
    return f;
}
const as = (user: string, extra: Record<string, string> = {}) => ({ "x-test-user": user, ...extra });
const post = (f: any, user: string, body: any, headers: Record<string, string> = {}) => f.inject({ method: "POST", url: "/api/v1/me/push/live-activities", headers: as(user, headers), payload: body });
const IOS_UPDATE = { platform: "ios", type: "update", token: "80c1aabbccddeeff", kind: "meeting", entity_id: "b_4f2a", activity_id: "6C3A", app_version: "1.0.0" };

beforeEach(() => {
    fake.reset();
    access.resolveWorkspaceAccess.mockClear();
});

describe("auth", () => {
    it("every route needs a signed in user", async () => {
        const f = await app();
        for (const [method, url] of [["POST", "/api/v1/me/push/live-activities"], ["DELETE", "/api/v1/me/push/live-activities/80c1aabbccddeeff"], ["GET", "/api/v1/me/push/live-activities/settings"], ["PUT", "/api/v1/me/push/live-activities/settings"]] as const) {
            expect((await f.inject({ method, url, payload: {} })).statusCode, `${method} ${url}`).toBe(401);
        }
    });
});

describe("POST", () => {
    it("registers an update token (200, idempotent) with kind, entity and activity, and reports whether the sender is on", async () => {
        const f = await app();
        const first = await post(f, "u1", IOS_UPDATE);
        expect(first.statusCode).toBe(200);
        expect(first.json()).toMatchObject({ success: true, data: { registered: true, created: true, live_activities_enabled: false } });
        expect(fake.tokens[0]).toMatchObject({ user_id: "u1", platform: "ios", type: "update", token: IOS_UPDATE.token, kind: "meeting", entity_id: "b_4f2a", activity_id: "6C3A", bundle_id: "com.plutomis.app", app_version: "1.0.0", revoked_at: null });
        const again = await post(f, "u1", { ...IOS_UPDATE, app_version: "1.0.1" });
        expect(again.json().data.created).toBe(false);
        expect(fake.tokens).toHaveLength(1);
        expect(fake.tokens[0]!.app_version).toBe("1.0.1");
    });
    it("push_to_start (iOS) and fcm (Android) tokens", async () => {
        const f = await app();
        expect((await post(f, "u1", { platform: "ios", type: "push_to_start", token: "p2s-token-0123456789" })).statusCode).toBe(200);
        expect((await post(f, "u1", { platform: "android", type: "fcm", token: "fcm-token-0123456789" })).statusCode).toBe(200);
        expect(fake.tokens.map((t) => [t.type, t.platform])).toEqual([["push_to_start", "ios"], ["fcm", "android"]]);
    });
    it("a token that exists moves to the caller (a phone that signs in as someone else) and a revoked one comes back", async () => {
        const f = await app();
        await post(f, "u1", IOS_UPDATE);
        fake.tokens[0]!.revoked_at = new Date();
        await post(f, "u2", IOS_UPDATE);
        expect(fake.tokens).toHaveLength(1);
        expect(fake.tokens[0]).toMatchObject({ user_id: "u2", revoked_at: null });
    });
    it("the user is the caller, never the body; unknown fields are refused", async () => {
        const f = await app();
        expect((await post(f, "u1", { ...IOS_UPDATE, user_id: "u9" })).statusCode).toBe(400);
        expect(fake.tokens).toHaveLength(0);
    });
    it("validation: platform and type must agree, an update token needs kind and entity_id, a known kind, a sane token", async () => {
        const f = await app();
        for (const bad of [
            { ...IOS_UPDATE, platform: "android" },
            { platform: "ios", type: "fcm", token: "fcm-token-0123456789" },
            { platform: "ios", type: "update", token: "80c1aabbccddeeff" },
            { ...IOS_UPDATE, kind: "voicemail" },
            { ...IOS_UPDATE, token: "short" },
            { ...IOS_UPDATE, type: "badge" },
        ]) expect((await post(f, "u1", bad)).statusCode, JSON.stringify(bad)).toBe(400);
        expect(fake.tokens).toHaveLength(0);
    });
    it("the x-workspace-id header must be a workspace the caller can open", async () => {
        const f = await app();
        expect((await post(f, "u1", IOS_UPDATE, { "x-workspace-id": "ws-other" })).statusCode).toBe(403);
        expect((await post(f, "u1", IOS_UPDATE, { "x-workspace-id": "ws-mine" })).statusCode).toBe(200);
        expect(fake.tokens[0]!.workspace_id).toBe("ws-mine");
    });
});

describe("DELETE", () => {
    it("revokes the caller's own token; 404 for a missing one and for another person's token", async () => {
        const f = await app();
        await post(f, "u1", IOS_UPDATE);
        expect((await f.inject({ method: "DELETE", url: `/api/v1/me/push/live-activities/${IOS_UPDATE.token}`, headers: as("u2") })).statusCode).toBe(404);
        expect(fake.tokens[0]!.revoked_at).toBeNull();
        expect((await f.inject({ method: "DELETE", url: `/api/v1/me/push/live-activities/${IOS_UPDATE.token}`, headers: as("u1") })).statusCode).toBe(200);
        expect(fake.tokens[0]!.revoked_at).not.toBeNull();
        expect((await f.inject({ method: "DELETE", url: "/api/v1/me/push/live-activities/does-not-exist-123", headers: as("u1") })).statusCode).toBe(404);
    });
});

describe("settings", () => {
    it("defaults, then a patch changes only the keys sent (campaign is off until turned on)", async () => {
        const f = await app();
        const get = async () => (await f.inject({ method: "GET", url: "/api/v1/me/push/live-activities/settings", headers: as("u1") })).json().data.kinds;
        expect(await get()).toEqual({ meeting: true, plan: true, triage: true, notes: true, campaign: false });
        const put = await f.inject({ method: "PUT", url: "/api/v1/me/push/live-activities/settings", headers: as("u1"), payload: { kinds: { campaign: true, plan: false } } });
        expect(put.json().data.kinds).toEqual({ meeting: true, plan: false, triage: true, notes: true, campaign: true });
        expect(await get()).toEqual({ meeting: true, plan: false, triage: true, notes: true, campaign: true });
        // one person's switches never touch another's
        expect((await f.inject({ method: "GET", url: "/api/v1/me/push/live-activities/settings", headers: as("u2") })).json().data.kinds.campaign).toBe(false);
    });
    it("refuses unknown kinds, non booleans and extra keys", async () => {
        const f = await app();
        for (const payload of [{ kinds: { karaoke: true } }, { kinds: { plan: "yes" } }, { kinds: {}, extra: 1 }, {}]) {
            expect((await f.inject({ method: "PUT", url: "/api/v1/me/push/live-activities/settings", headers: as("u1"), payload })).statusCode, JSON.stringify(payload)).toBe(400);
        }
    });
});
