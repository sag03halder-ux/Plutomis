/**
 * Trusted origins for Better Auth: the web list (CORS_ORIGIN) is unchanged, the mobile scheme is added, exp:// only outside production.
 * The second block runs a real Better Auth instance (in memory) with the Expo plugin to prove the native sign in path and that a browser sign in is unchanged.
 */
import { describe, expect, it } from "vitest";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { expo } from "@better-auth/expo";
import { buildTrustedOrigins, MOBILE_APP_SCHEME_ORIGIN, EXPO_GO_DEV_ORIGIN } from "../auth/trusted-origins.js";

describe("buildTrustedOrigins", () => {
    it("production: the CORS_ORIGIN list as it was, plus plutomis://, and never exp://", () => {
        const list = buildTrustedOrigins({ NODE_ENV: "production", CORS_ORIGIN: "https://app.plutomis.com,https://admin.plutomis.com" } as any);
        expect(list).toEqual(["https://app.plutomis.com", "https://admin.plutomis.com", "plutomis://"]);
        expect(list).not.toContain(EXPO_GO_DEV_ORIGIN);
    });

    it("development and test: adds exp:// for Expo Go", () => {
        for (const NODE_ENV of ["development", "test", undefined]) {
            const list = buildTrustedOrigins({ NODE_ENV, CORS_ORIGIN: "https://dev.plutomis.com" } as any);
            expect(list).toEqual(["https://dev.plutomis.com", MOBILE_APP_SCHEME_ORIGIN, EXPO_GO_DEV_ORIGIN]);
        }
    });

    it("keeps the old default web list when CORS_ORIGIN is not set, outside production", () => {
        expect(buildTrustedOrigins({ NODE_ENV: "development" } as any)).toEqual(["http://localhost:5173", "http://localhost:3000", "plutomis://", "exp://"]);
    });

    it("production never trusts localhost, even when CORS_ORIGIN lists it (the compose file does)", () => {
        const list = buildTrustedOrigins({ NODE_ENV: "production", CORS_ORIGIN: "https://backend.plutomis.com,https://app.plutomis.com,http://localhost:5173,http://localhost:3000" } as any);
        expect(list).toEqual(["https://backend.plutomis.com", "https://app.plutomis.com", "plutomis://"]);
        expect(buildTrustedOrigins({ NODE_ENV: "production" } as any)).toEqual(["plutomis://"]);
    });

    it("trims spaces and empty entries, and does not repeat an origin", () => {
        expect(buildTrustedOrigins({ NODE_ENV: "production", CORS_ORIGIN: " https://a.com , ,https://a.com,plutomis://" } as any)).toEqual(["https://a.com", "plutomis://"]);
    });
});

function makeAuth(env: { NODE_ENV?: string }, withExpo = true) {
    const db: Record<string, any[]> = { user: [], session: [], account: [], verification: [] };
    return betterAuth({
        database: memoryAdapter(db),
        secret: "test-secret-test-secret-test-secret-123456",
        baseURL: "http://localhost:4000",
        trustedOrigins: buildTrustedOrigins({ CORS_ORIGIN: "https://app.plutomis.com", ...env } as any),
        emailAndPassword: { enabled: true, autoSignIn: true },
        // Better Auth switches the origin check off when NODE_ENV is "test"; turn it back on, that is what production runs
        advanced: { disableOriginCheck: false, defaultCookieAttributes: { sameSite: "none", secure: env.NODE_ENV === "production" } },
        plugins: withExpo ? [expo()] : [],
    });
}
// Better Auth validates the origin of requests that carry a cookie (the native client sends its stored cookie; so does a browser), so every call here does.
const signUp = (auth: any, headers: Record<string, string>, email: string) =>
    auth.handler(new Request("http://localhost:4000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "better-auth.stale=1", ...headers },
        body: JSON.stringify({ email, password: "correct-horse-battery", name: "Test" }),
    }));

describe("Better Auth with the Expo plugin", () => {
    it("signs in from the app: no Origin header, expo-origin plutomis://, the session cookie comes back", async () => {
        const auth = makeAuth({ NODE_ENV: "production" });
        const res = await signUp(auth, { "expo-origin": "plutomis://" }, "app@example.com");
        expect(res.status).toBe(200);
        expect(res.headers.get("set-cookie")).toContain("session_token");
    });

    it("needs the plugin: without it a cookie carrying request with no Origin header is refused", async () => {
        const res = await signUp(makeAuth({ NODE_ENV: "production" }, false), { "expo-origin": "plutomis://" }, "noplugin@example.com");
        expect(res.status).toBe(403);
    });

    it("refuses an unknown app scheme", async () => {
        const res = await signUp(makeAuth({ NODE_ENV: "production" }), { "expo-origin": "evilapp://" }, "evil@example.com");
        expect(res.status).toBe(403);
    });

    it("exp:// works outside production and is refused in production", async () => {
        expect((await signUp(makeAuth({ NODE_ENV: "development" }), { "expo-origin": "exp://" }, "dev@example.com")).status).toBe(200);
        expect((await signUp(makeAuth({ NODE_ENV: "production" }), { "expo-origin": "exp://" }, "prod@example.com")).status).toBe(403);
    });

    it("web sign in is unchanged: the listed origin works with sameSite=none, a foreign origin is refused", async () => {
        const auth = makeAuth({ NODE_ENV: "production" });
        const ok = await signUp(auth, { origin: "https://app.plutomis.com" }, "web@example.com");
        expect(ok.status).toBe(200);
        expect(ok.headers.get("set-cookie")).toMatch(/SameSite=None/i);
        expect(ok.headers.get("set-cookie")).toMatch(/Secure/i);
        expect((await signUp(auth, { origin: "https://evil.example.com" }, "web2@example.com")).status).toBe(403);
    });

    it("a request that sends both Origin and expo-origin keeps its real Origin (the plugin never overrides a browser origin)", async () => {
        const auth = makeAuth({ NODE_ENV: "production" });
        const res = await signUp(auth, { origin: "https://evil.example.com", "expo-origin": "plutomis://" }, "mix@example.com");
        expect(res.status).toBe(403);
    });
});
