import { describe, expect, it, vi } from "vitest";
import {
    autopauseSettings, bounceAutopauseEnabled, bounceTrackingEnabled, buildUnsubscribeUrl, complianceForSend, extractEmailAddress, signUnsubscribeToken,
    consentLedgerMirrorEnabled, resetSecretWarning, suppressionEnforced, unsubscribeBlocksInbox, unsubscribeFooterEnabled, unsubscribeHeadersEnabled, verifyUnsubscribeToken, warnIfSecretFallback,
} from "../lib/email-compliance.js";

const ENV = { UNSUBSCRIBE_TOKEN_SECRET: "test-secret-0123456789abcdef", EMAIL_UNSUBSCRIBE_BASE_URL: "https://api.example.test/" } as NodeJS.ProcessEnv;
const CLAIMS = { w: "ws-1", e: "jane@example.com", a: "acct-1", l: "lead-1", c: "camp-1" };

describe("email compliance flags", () => {
    it("every flag is off with an empty environment", () => {
        const env = {} as NodeJS.ProcessEnv;
        expect(unsubscribeHeadersEnabled(env)).toBe(false);
        expect(unsubscribeFooterEnabled(env)).toBe(false);
        expect(suppressionEnforced(env)).toBe(false);
        expect(bounceTrackingEnabled(env)).toBe(false);
        expect(bounceAutopauseEnabled(env)).toBe(false);
        expect(complianceForSend(CLAIMS, env)).toBeNull();
    });
    it("reads true / 1 / yes / on and nothing else as on", () => {
        for (const v of ["1", "true", "TRUE", "yes", "on"]) expect(suppressionEnforced({ EMAIL_SUPPRESSION_ENFORCED: v } as any)).toBe(true);
        for (const v of ["0", "false", "off", "", "maybe"]) expect(suppressionEnforced({ EMAIL_SUPPRESSION_ENFORCED: v } as any)).toBe(false);
    });
    it("auto-pause thresholds have safe defaults and ignore nonsense", () => {
        expect(autopauseSettings({} as any)).toEqual({ rate: 0.05, minSent: 50, windowDays: 7 });
        expect(autopauseSettings({ EMAIL_BOUNCE_PAUSE_RATE: "abc", EMAIL_BOUNCE_PAUSE_MIN_SENT: "1" } as any)).toEqual({ rate: 0.05, minSent: 50, windowDays: 7 });
        expect(autopauseSettings({ EMAIL_BOUNCE_PAUSE_RATE: "0.1", EMAIL_BOUNCE_PAUSE_MIN_SENT: "80", EMAIL_BOUNCE_WINDOW_DAYS: "14" } as any)).toEqual({ rate: 0.1, minSent: 80, windowDays: 14 });
    });
});

describe("extractEmailAddress", () => {
    it("takes the address out of a display-name form", () => {
        expect(extractEmailAddress("Jane Doe <Jane@Example.com>")).toBe("jane@example.com");
        expect(extractEmailAddress("jane@example.com")).toBe("jane@example.com");
        expect(extractEmailAddress("not an address")).toBeNull();
        expect(extractEmailAddress(undefined)).toBeNull();
    });
});

describe("unsubscribe token", () => {
    it("round-trips the claims", () => {
        const token = signUnsubscribeToken(CLAIMS, ENV)!;
        expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
        expect(verifyUnsubscribeToken(token, ENV)).toEqual(CLAIMS);
    });
    it("rejects a changed payload, a changed signature and a different secret", () => {
        const token = signUnsubscribeToken(CLAIMS, ENV)!;
        const [body, mac] = token.split(".");
        const forged = Buffer.from(JSON.stringify({ ...CLAIMS, e: "victim@example.com" })).toString("base64url");
        expect(verifyUnsubscribeToken(`${forged}.${mac}`, ENV)).toBeNull();
        expect(verifyUnsubscribeToken(`${body}.${mac!.slice(0, -1)}A`, ENV)).toBeNull();
        expect(verifyUnsubscribeToken(token, { ...ENV, UNSUBSCRIBE_TOKEN_SECRET: "another-secret-0123456789abcdef" })).toBeNull();
        expect(verifyUnsubscribeToken("garbage", ENV)).toBeNull();
        expect(verifyUnsubscribeToken(undefined, ENV)).toBeNull();
    });
    it("is not made without a secret (never signs with an empty one)", () => {
        expect(signUnsubscribeToken(CLAIMS, {} as any)).toBeNull();
        expect(signUnsubscribeToken(CLAIMS, { UNSUBSCRIBE_TOKEN_SECRET: "short" } as any)).toBeNull();
    });
    it("falls back to the same secrets the booking links use", () => {
        const token = signUnsubscribeToken(CLAIMS, { BETTER_AUTH_SECRET: "better-auth-secret-0123456789" } as any)!;
        expect(verifyUnsubscribeToken(token, { BETTER_AUTH_SECRET: "better-auth-secret-0123456789" } as any)).toEqual(CLAIMS);
    });
});

describe("unsubscribe URL and send headers", () => {
    it("is built from EMAIL_UNSUBSCRIBE_BASE_URL, else BETTER_AUTH_URL, and has no brand or domain of its own", () => {
        expect(buildUnsubscribeUrl(CLAIMS, ENV)).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/email\/unsubscribe\/[\w-]+\.[\w-]+$/);
        const viaAuth = buildUnsubscribeUrl(CLAIMS, { UNSUBSCRIBE_TOKEN_SECRET: ENV.UNSUBSCRIBE_TOKEN_SECRET, BETTER_AUTH_URL: "https://backend.other.test" } as any);
        expect(viaAuth).toMatch(/^https:\/\/backend\.other\.test\/api\/v1\/email\/unsubscribe\//);
    });
    it("is null (so no header) without a base URL or a secret", () => {
        expect(buildUnsubscribeUrl(CLAIMS, { UNSUBSCRIBE_TOKEN_SECRET: ENV.UNSUBSCRIBE_TOKEN_SECRET } as any)).toBeNull();
        expect(buildUnsubscribeUrl(CLAIMS, { EMAIL_UNSUBSCRIBE_BASE_URL: "https://x.test" } as any)).toBeNull();
        const warn = (() => { const calls: any[] = []; return Object.assign((...a: any[]) => calls.push(a), { calls }); })();
        expect(complianceForSend(CLAIMS, { EMAIL_UNSUBSCRIBE_ENABLED: "1" } as any, { warn })).toBeNull();
        expect(warn.calls.length).toBe(1);
    });
    it("headers flag adds RFC 8058 headers and no footer", () => {
        const c = complianceForSend(CLAIMS, { ...ENV, EMAIL_UNSUBSCRIBE_ENABLED: "true" })!;
        expect(c.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.example\.test\/api\/v1\/email\/unsubscribe\/.+>$/);
        expect(c.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
        expect(c.footerText).toBe("");
        expect(c.footerHtml).toBe("");
    });
    it("footer flag alone adds only the footer link", () => {
        const c = complianceForSend(CLAIMS, { ...ENV, EMAIL_UNSUBSCRIBE_FOOTER: "1" })!;
        expect(c.headers).toEqual({});
        expect(c.footerText).toContain("https://api.example.test/api/v1/email/unsubscribe/");
        expect(c.footerHtml).toContain('<a href="https://api.example.test/api/v1/email/unsubscribe/');
    });
});

describe("the newer flags and the secret warning", () => {
    it("EMAIL_CONSENT_LEDGER and EMAIL_UNSUBSCRIBE_BLOCKS_INBOX are off by default and read like the others", () => {
        expect(consentLedgerMirrorEnabled({} as any)).toBe(false);
        expect(unsubscribeBlocksInbox({} as any)).toBe(false);
        expect(consentLedgerMirrorEnabled({ EMAIL_CONSENT_LEDGER: "on" } as any)).toBe(true);
        expect(unsubscribeBlocksInbox({ EMAIL_UNSUBSCRIBE_BLOCKS_INBOX: "1" } as any)).toBe(true);
    });
    it("warns once when a flag is on and UNSUBSCRIBE_TOKEN_SECRET is not set; never when all flags are off or the secret is set", () => {
        resetSecretWarning();
        const warn = vi.fn();
        expect(warnIfSecretFallback({} as any, { warn })).toBe(false);
        expect(warnIfSecretFallback({ EMAIL_UNSUBSCRIBE_ENABLED: "1", UNSUBSCRIBE_TOKEN_SECRET: "x".repeat(20) } as any, { warn })).toBe(false);
        expect(warnIfSecretFallback({ EMAIL_CONSENT_LEDGER: "1" } as any, { warn })).toBe(true);
        expect(warnIfSecretFallback({ EMAIL_CONSENT_LEDGER: "1" } as any, { warn })).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        resetSecretWarning();
    });
});
