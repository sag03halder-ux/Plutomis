import { describe, expect, it, vi } from "vitest";
import { isWebhookSecretValid, warnIfWebhookSecretMissing, webhookSecretConfigured, withWebhookSecret } from "../lib/webhook-secret.js";

const env = (secret?: string, extra: Record<string, string> = {}) => ({ UNIPILE_WEBHOOK_SECRET: secret, ...extra }) as unknown as NodeJS.ProcessEnv;
const req = (headers: Record<string, string> = {}, query: Record<string, string> = {}) => ({ headers, query });

describe("Unipile webhook secret", () => {
    it("stays open while no secret is configured (deploying must not cut off live delivery)", () => {
        expect(webhookSecretConfigured(env(undefined))).toBe(false);
        expect(isWebhookSecretValid(req(), env(undefined))).toBe(true);
        expect(isWebhookSecretValid(req(), env("short"))).toBe(true); // too short to count as configured
    });

    it("accepts the right secret in the header or the query string", () => {
        const e = env("a-long-shared-secret");
        expect(isWebhookSecretValid(req({ "x-webhook-secret": "a-long-shared-secret" }), e)).toBe(true);
        expect(isWebhookSecretValid(req({}, { secret: "a-long-shared-secret" }), e)).toBe(true);
    });

    it("rejects a missing or wrong secret once configured", () => {
        const e = env("a-long-shared-secret");
        expect(isWebhookSecretValid(req(), e)).toBe(false);
        expect(isWebhookSecretValid(req({ "x-webhook-secret": "nope" }), e)).toBe(false);
        expect(isWebhookSecretValid(req({ "x-webhook-secret": "a-long-shared-secre" }), e)).toBe(false);
        expect(isWebhookSecretValid(req({}, { secret: "" }), e)).toBe(false);
    });

    describe("UNIPILE_WEBHOOK_SECRET_REQUIRED", () => {
        it("rejects every webhook when required and no usable secret is set", () => {
            const required = { UNIPILE_WEBHOOK_SECRET_REQUIRED: "true" };
            expect(isWebhookSecretValid(req(), env(undefined, required))).toBe(false);
            expect(isWebhookSecretValid(req({ "x-webhook-secret": "anything" }), env("short", required))).toBe(false);
        });

        it("still accepts the right secret and rejects a wrong one when required", () => {
            const e = env("a-long-shared-secret", { UNIPILE_WEBHOOK_SECRET_REQUIRED: "true" });
            expect(isWebhookSecretValid(req({ "x-webhook-secret": "a-long-shared-secret" }), e)).toBe(true);
            expect(isWebhookSecretValid(req({ "x-webhook-secret": "nope" }), e)).toBe(false);
        });

        it("only the literal value true switches it on (unset, false, 0 stay open)", () => {
            for (const v of [undefined, "false", "0", ""]) {
                expect(isWebhookSecretValid(req(), env(undefined, v === undefined ? {} : { UNIPILE_WEBHOOK_SECRET_REQUIRED: v }))).toBe(true);
            }
        });
    });

    describe("boot warning", () => {
        const log = () => ({ warn: vi.fn() });

        it("warns loudly in production while the secret is unset, and the webhooks stay open", () => {
            const l = log();
            expect(warnIfWebhookSecretMissing(l, env(undefined, { NODE_ENV: "production" }))).toBe("open");
            expect(l.warn).toHaveBeenCalledTimes(1);
            expect(String(l.warn.mock.calls[0][0])).toContain("UNIPILE_WEBHOOK_SECRET_REQUIRED");
            expect(isWebhookSecretValid(req(), env(undefined, { NODE_ENV: "production" }))).toBe(true);
        });

        it("says so when required but unset, and stays quiet when configured or outside production", () => {
            const a = log();
            expect(warnIfWebhookSecretMissing(a, env(undefined, { NODE_ENV: "production", UNIPILE_WEBHOOK_SECRET_REQUIRED: "true" }))).toBe("required");
            expect(a.warn).toHaveBeenCalledTimes(1);
            const b = log();
            expect(warnIfWebhookSecretMissing(b, env("a-long-shared-secret", { NODE_ENV: "production" }))).toBeNull();
            expect(warnIfWebhookSecretMissing(b, env(undefined, { NODE_ENV: "development" }))).toBeNull();
            expect(b.warn).not.toHaveBeenCalled();
        });
    });

    it("puts the secret on the hosted-link notify URL only when one is configured", () => {
        expect(withWebhookSecret("https://x.test/cb", env(undefined))).toBe("https://x.test/cb");
        expect(withWebhookSecret("https://x.test/cb", env("a-long-shared-secret"))).toBe("https://x.test/cb?secret=a-long-shared-secret");
        expect(withWebhookSecret("https://x.test/cb?a=1", env("s e-cret-value"))).toBe("https://x.test/cb?a=1&secret=s%20e-cret-value");
    });
});
