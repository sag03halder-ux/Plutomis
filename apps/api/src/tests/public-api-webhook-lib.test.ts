/** The pure parts of workspace API keys and outbound webhooks: key format, scopes, signing, retries, event names, subscriptions, URL checks. */
import { describe, expect, it } from "vitest";
import { MCP_SCOPE_READ, MCP_SCOPE_WRITE, mcpScopeSatisfies } from "../auth/mcp-oauth.js";
import { generateApiKey, hashApiKey, keyPrefix, looksLikeApiKey, normaliseScopes, rateLimitPerMinute, scopeNames } from "../lib/public-api-keys.js";
import {
    buildEventBody, checkWebhookUrl, matchesSubscription, normaliseEventTypes, retryDelaySeconds, signBody, signatureHeaderValue, verifySignature, webhookEventName,
} from "../lib/webhook-signing.js";

describe("API key format", () => {
    it("is prefix_ plus 43 url-safe characters, hashed with sha256, and the prefix is configuration", () => {
        const k = generateApiKey({} as any);
        expect(k.key).toMatch(/^wsk_[A-Za-z0-9_-]{43}$/);
        expect(k.hash).toBe(hashApiKey(k.key));
        expect(k.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(k.key.startsWith(k.displayPrefix)).toBe(true);
        expect(k.displayPrefix.length).toBe(10);
        expect(generateApiKey({} as any).key).not.toBe(k.key);
        expect(keyPrefix({ PUBLIC_API_KEY_PREFIX: "acme" } as any)).toBe("acme");
        expect(keyPrefix({ PUBLIC_API_KEY_PREFIX: "Not Valid!" } as any)).toBe("wsk");
        expect(looksLikeApiKey(k.key)).toBe(true);
        expect(looksLikeApiKey("short")).toBe(false);
        expect(looksLikeApiKey(`wsk_${"a".repeat(10)}`)).toBe(false);
        expect(looksLikeApiKey("eyJhbGciOiJIUzI1NiJ9.e30.abc")).toBe(false);
    });
});

describe("scopes share the MCP scope model", () => {
    it("defaults to read, maps short names to the MCP scope names, write implies read", () => {
        expect(normaliseScopes(undefined)).toEqual([MCP_SCOPE_READ]);
        expect(normaliseScopes(["read"])).toEqual([MCP_SCOPE_READ]);
        expect(normaliseScopes(["write"])).toEqual([MCP_SCOPE_READ, MCP_SCOPE_WRITE]);
        expect(normaliseScopes([MCP_SCOPE_WRITE])).toEqual([MCP_SCOPE_READ, MCP_SCOPE_WRITE]);
        expect(normaliseScopes(`${MCP_SCOPE_READ}`)).toEqual([MCP_SCOPE_READ]);
        expect(normaliseScopes(["admin"])).toBeNull();
        expect(normaliseScopes([])).toBeNull();
        expect(normaliseScopes({})).toBeNull();
        expect(scopeNames([MCP_SCOPE_READ, MCP_SCOPE_WRITE])).toEqual(["read", "write"]);
        expect(scopeNames([MCP_SCOPE_READ])).toEqual(["read"]);
    });
    it("is checked with the same mcpScopeSatisfies", () => {
        expect(mcpScopeSatisfies([MCP_SCOPE_READ], MCP_SCOPE_WRITE)).toBe(false);
        expect(mcpScopeSatisfies(normaliseScopes(["write"])!, MCP_SCOPE_READ)).toBe(true);
    });
    it("rate limit comes from the environment with a sane default", () => {
        expect(rateLimitPerMinute({} as any)).toBe(120);
        expect(rateLimitPerMinute({ PUBLIC_API_RATE_LIMIT_PER_MINUTE: "30" } as any)).toBe(30);
        expect(rateLimitPerMinute({ PUBLIC_API_RATE_LIMIT_PER_MINUTE: "-3" } as any)).toBe(120);
    });
});

describe("webhook signature", () => {
    const secret = "whsec_test";
    const body = '{"id":"e1","type":"deal.created"}';
    it("matches an independent HMAC-SHA256 over timestamp.body", async () => {
        const { createHmac } = await import("node:crypto");
        expect(signBody(secret, 1700000000, body)).toBe(createHmac("sha256", secret).update(`1700000000.${body}`).digest("hex"));
        expect(signatureHeaderValue(secret, 1700000000, body)).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
    });
    it("verifies, and refuses a changed body, a wrong secret, a stale timestamp and garbage", () => {
        const now = 1700000100;
        const header = signatureHeaderValue(secret, 1700000000, body);
        expect(verifySignature(secret, header, body, { nowSeconds: now })).toBe(true);
        expect(verifySignature(secret, header, body + " ", { nowSeconds: now })).toBe(false);
        expect(verifySignature("other", header, body, { nowSeconds: now })).toBe(false);
        expect(verifySignature(secret, header, body, { nowSeconds: now + 1000 })).toBe(false);
        expect(verifySignature(secret, undefined, body)).toBe(false);
        expect(verifySignature(secret, "t=abc,v1=zz", body)).toBe(false);
    });
});

describe("retry schedule", () => {
    it("is exponential (factor 4 from 30 seconds) and capped at a day", () => {
        expect([1, 2, 3, 4, 5, 6, 7, 8, 20].map(retryDelaySeconds)).toEqual([30, 120, 480, 1920, 7680, 30720, 86400, 86400, 86400]);
    });
});

describe("event names and subscriptions", () => {
    it("a dotted action is the name; an older action gets its entity type in front", () => {
        expect(webhookEventName("form.submitted", "person")).toBe("form.submitted");
        expect(webhookEventName("contact.created", "person")).toBe("contact.created");
        expect(webhookEventName("created", "deal")).toBe("deal.created");
        expect(webhookEventName("lead_replied", "lead")).toBe("lead.lead_replied");
    });
    it("validates subscriptions by shape (so other modules' event names work) and matches exact, prefix.* and *", () => {
        expect(normaliseEventTypes(["deal.created", "form.*", "*", "deal.created"])).toEqual(["deal.created", "form.*", "*"]);
        expect(normaliseEventTypes([])).toBeNull();
        expect(normaliseEventTypes(["Deal.Created"])).toBeNull();
        expect(normaliseEventTypes(["a b"])).toBeNull();
        expect(normaliseEventTypes(["webhook.test"])).toBeNull();
        expect(normaliseEventTypes("deal.created")).toBeNull();
        expect(matchesSubscription("deal.created", ["deal.created"])).toBe(true);
        expect(matchesSubscription("deal.created", ["deal.*"])).toBe(true);
        expect(matchesSubscription("dealer.created", ["deal.*"])).toBe(false);
        expect(matchesSubscription("deal.created", ["person.created"])).toBe(false);
        expect(matchesSubscription("anything.at_all", ["*"])).toBe(true);
    });
    it("builds one stable JSON body per event", () => {
        const body = JSON.parse(buildEventBody({
            id: "e1", workspace_id: "w1", actor_type: "user", actor_id: "u1", entity_type: "deal", entity_id: "d1", action: "created", payload_json: '{"title":"T"}',
            occurred_at: new Date("2026-01-01T00:00:00Z"), created_at: "2026-01-01T00:00:01Z", source: "crm",
        }, [{ type: "deal", id: "d1" }]));
        expect(body).toEqual({
            id: "e1", type: "deal.created", workspace_id: "w1", occurred_at: "2026-01-01T00:00:00.000Z", created_at: "2026-01-01T00:00:01.000Z",
            data: { action: "created", entity: { type: "deal", id: "d1" }, entities: [{ type: "deal", id: "d1" }], actor: { type: "user", id: "u1" }, source: "crm", payload: { title: "T" } },
        });
    });
});

describe("webhook url check (first SSRF layer, at save time)", () => {
    it("accepts a public https url", () => {
        const r = checkWebhookUrl("https://hooks.example.com/in?x=1#frag");
        expect(r).toEqual({ ok: true, url: "https://hooks.example.com/in?x=1" });
    });
    it.each([
        "http://hooks.example.com/in", "https://127.0.0.1/x", "https://10.0.0.5/x", "https://169.254.169.254/latest/meta-data", "https://[::1]/x", "https://2130706433/x",
        "https://localhost/x", "https://localhost./x", "https://x.local./x", "https://db.internal./x", "https://intranet./x", "https://db.internal/x", "https://intranet/x", "https://user:pw@hooks.example.com/x", "ftp://hooks.example.com", "not a url", "", "https://" + "a".repeat(2100) + ".com",
    ])("refuses %s", (u) => {
        expect(checkWebhookUrl(u).ok).toBe(false);
    });
});
