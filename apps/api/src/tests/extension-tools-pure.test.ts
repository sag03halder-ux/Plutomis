/** Pure checks of the browser extension tools: the LinkedIn page rules (shared fixture with the extension), the Unipile account client, input checks. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyLinkedInUrl, nameFromPublicId, SAVABLE_KINDS } from "../lib/linkedin-page.js";
import { createUnipileAccountsClient, interpretAccountAnswer, scrubSecrets } from "../services/extension/unipile-accounts.js";
import { healthFromUnipile, validateConnectInput } from "../services/extension/linkedin-connect.service.js";
import { extensionToolsEnabled } from "../services/extension/device-scope.service.js";
import { PAGE_IMPORT_CAP } from "../services/extension/page-save.service.js";
import { importCap } from "../services/agent/suite/tools-copilot-build.js";

const fixture = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../../extension/meeting-notes/test/fixtures/linkedin-pages.json"), "utf8"));
const LI_AT = "AQEDAR-fake-li-at-value-0123456789abcdefSECRET";

describe("LinkedIn page rules (same fixture as the extension)", () => {
    for (const c of fixture.cases) {
        it(`${c.url} -> ${c.kind}`, () => {
            const page = classifyLinkedInUrl(c.url);
            if (c.kind === null) return expect(page).toBeNull();
            expect(page?.kind).toBe(c.kind);
            for (const k of ["publicId", "memberId", "activityId", "listId", "slug"]) if (c[k] !== undefined) expect((page as any)[k]).toBe(c[k]);
        });
    }
    it("only people searches and posts can be saved today", () => expect([...SAVABLE_KINDS].sort()).toEqual(["post", "search_people"]));
    it("makes a readable placeholder name from a public identifier", () => {
        expect(nameFromPublicId("priya-nair-12ab")).toBe("Priya Nair");
        expect(nameFromPublicId("12345")).toBe("LinkedIn member");
        expect(nameFromPublicId("jürgen-müller")).toBe("Jürgen Müller");
    });
    it("caps a page import like the app's screens", () => expect(PAGE_IMPORT_CAP).toBe(importCap("linkedin_url")));
});

describe("feature flag", () => {
    it("is off unless EXTENSION_LINKEDIN is exactly true", () => {
        const old = process.env.EXTENSION_LINKEDIN;
        delete process.env.EXTENSION_LINKEDIN;
        expect(extensionToolsEnabled()).toBe(false);
        process.env.EXTENSION_LINKEDIN = "1";
        expect(extensionToolsEnabled()).toBe(false);
        process.env.EXTENSION_LINKEDIN = "TRUE";
        expect(extensionToolsEnabled()).toBe(true);
        if (old === undefined) delete process.env.EXTENSION_LINKEDIN;
        else process.env.EXTENSION_LINKEDIN = old;
    });
});

describe("Unipile account client (shapes from unipile-node-sdk 1.9.3)", () => {
    const calls: any[] = [];
    const stub = (status: number, body: any) => (async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify(body), { status });
    }) as any;
    process.env.UNIPILE_API_URL = process.env.UNIPILE_API_URL || "https://unipile.example.test";
    process.env.UNIPILE_API_KEY = process.env.UNIPILE_API_KEY || "test-unipile-key";

    it("connect posts provider LINKEDIN, access_token, user_agent and premium_token to /api/v1/accounts", async () => {
        calls.length = 0;
        const c = createUnipileAccountsClient(stub(201, { object: "AccountCreated", account_id: "acc-1" }));
        const r = await c.connectWithCookie({ accessToken: LI_AT, premiumToken: "li-a-value-xyz", userAgent: "Mozilla/5.0 Test" });
        expect(r).toEqual({ kind: "ok", accountId: "acc-1" });
        expect(calls[0].url).toMatch(/\/api\/v1\/accounts$/);
        expect(calls[0].init.method).toBe("POST");
        expect(JSON.parse(calls[0].init.body)).toEqual({ provider: "LINKEDIN", access_token: LI_AT, premium_token: "li-a-value-xyz", user_agent: "Mozilla/5.0 Test" });
        expect(calls[0].init.headers["X-API-KEY"]).toBeTruthy();
    });
    it("reconnect posts the same body to /api/v1/accounts/{the same account}", async () => {
        calls.length = 0;
        const c = createUnipileAccountsClient(stub(201, { object: "AccountReconnected", account_id: "acc-7" }));
        expect(await c.reconnectWithCookie("acc-7", { accessToken: LI_AT })).toEqual({ kind: "ok", accountId: "acc-7" });
        expect(calls[0].url).toMatch(/\/api\/v1\/accounts\/acc-7$/);
        expect(JSON.parse(calls[0].init.body)).toEqual({ provider: "LINKEDIN", access_token: LI_AT });
    });
    it("a checkpoint answer carries its type, and the solve call goes to /api/v1/accounts/checkpoint", async () => {
        calls.length = 0;
        const c = createUnipileAccountsClient(stub(202, { object: "Checkpoint", account_id: "acc-2", checkpoint: { type: "2FA", source: "APP" } }));
        expect(await c.connectWithCookie({ accessToken: LI_AT })).toEqual({ kind: "checkpoint", accountId: "acc-2", checkpointType: "2FA" });
        await c.solveCheckpoint("acc-2", "123456");
        expect(calls[1].url).toMatch(/\/api\/v1\/accounts\/checkpoint$/);
        expect(JSON.parse(calls[1].init.body)).toEqual({ provider: "LINKEDIN", account_id: "acc-2", code: "123456" });
    });
    it("an error never carries the cookie, even when Unipile echoes it back", async () => {
        const c = createUnipileAccountsClient(stub(400, { status: 400, type: "errors/invalid_credentials", title: `bad token ${LI_AT}` }));
        const r = await c.connectWithCookie({ accessToken: LI_AT });
        expect(r.kind).toBe("error");
        expect(JSON.stringify(r)).not.toContain(LI_AT);
        expect((r as any).type).toBe("errors/invalid_credentials");
    });
    it("a network failure is a plain error", async () => {
        const c = createUnipileAccountsClient((async () => { throw new TypeError(`fetch failed ${LI_AT}`); }) as any);
        const r = await c.connectWithCookie({ accessToken: LI_AT });
        expect(r).toEqual({ kind: "error", status: 0, type: "network", message: "Cannot reach the LinkedIn service" });
    });
    it("interpretAccountAnswer and scrubSecrets", () => {
        expect(interpretAccountAnswer(201, {}, null).kind).toBe("error");
        expect(scrubSecrets(`a ${LI_AT} b ${LI_AT}`, [LI_AT])).toBe("a [redacted] b [redacted]");
        expect(scrubSecrets("short", ["abc"])).toBe("short");
    });
});

describe("connect input and health", () => {
    it("accepts a session and refuses junk", () => {
        expect(validateConnectInput({ access_token: LI_AT, user_agent: "UA" })).toEqual({ accessToken: LI_AT, premiumToken: null, userAgent: "UA", linkedinAccountId: null });
        for (const bad of [{}, { access_token: "short" }, { access_token: "has space in it and is long enough" }, { access_token: 5 }]) expect(() => validateConnectInput(bad)).toThrow(/not a LinkedIn session/);
        expect(() => validateConnectInput({ access_token: LI_AT, linkedin_account_id: "x'; DROP" })).toThrow(/not found/);
    });
    it("the error for a bad session does not repeat the session", () => {
        try {
            validateConnectInput({ access_token: `${LI_AT} with spaces` });
        } catch (e: any) {
            expect(e.message).not.toContain(LI_AT);
        }
    });
    it("reads Unipile's source statuses", () => {
        expect(healthFromUnipile({ sources: [{ status: "OK" }] })).toBe("ok");
        expect(healthFromUnipile({ sources: [{ status: "CREDENTIALS" }] })).toBe("needs_reconnect");
        expect(healthFromUnipile({ sources: [{ status: "ERROR" }] })).toBe("needs_reconnect");
        expect(healthFromUnipile({ sources: [{ status: "CONNECTING" }] })).toBe("connecting");
        expect(healthFromUnipile({})).toBe("unknown");
    });
});
