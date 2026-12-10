/** Plutomis MCP OAuth helpers (auth/mcp-oauth.ts): redirect allow-list, registration checks, discovery documents, guards. */
import { describe, expect, it } from "vitest";
import {
    DEFAULT_MCP_REDIRECT_URIS, buildAuthorizationServerMetadata, buildProtectedResourceMetadata, extractBearerToken, isAllowedRedirectUri,
    isMcpDeniedRequest, isMcpAllowedRequest, MCP_ALLOWED_ROUTES, MCP_DENY_EXCEPTIONS, mcpCorsKind, mcpCorsOrigins, mcpOidcConfig, normalizeUrlPath, parseScopes, stripCookie, validateRegistration, withForcedConsent,
} from "../auth/mcp-oauth.js";

const ENV = { BETTER_AUTH_URL: "https://api.plutomis.com", APP_URL: "https://app.plutomis.com,https://app.plutomis.com" } as NodeJS.ProcessEnv;

describe("isAllowedRedirectUri", () => {
    it("accepts the Claude and ChatGPT callbacks", () => {
        for (const u of [
            "https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback",
            "https://chatgpt.com/connector_platform_oauth_redirect", "https://chatgpt.com/connector/oauth/abc123_DEF-9",
            "https://platform.openai.com/apps-manage/oauth",
        ]) expect(isAllowedRedirectUri(u, ENV), u).toBe(true);
    });
    it("accepts http loopback on any port and path (Claude Code), and not when loopback is switched off", () => {
        for (const u of ["http://localhost:54321/callback", "http://127.0.0.1:8080/", "http://[::1]:9000/cb"]) expect(isAllowedRedirectUri(u, ENV), u).toBe(true);
        expect(isAllowedRedirectUri("http://localhost:54321/callback", { ...ENV, MCP_OAUTH_ALLOW_LOOPBACK: "false" })).toBe(false);
    });
    it("refuses everything else", () => {
        for (const u of [
            "https://evil.example/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback/extra", "https://claude.ai.evil.com/api/mcp/auth_callback",
            "https://chatgpt.com/connector/oauth/a/b", "https://chatgpt.com/connector/oauth/", "https://chatgpt.com/connector/oauth/x?next=//evil",
            "http://claude.ai/api/mcp/auth_callback", "http://evil.example/cb", "http://localhost.evil.com/cb", "http://user:pw@localhost:1/cb",
            "javascript:alert(1)", "myapp://callback", "https://claude.ai/api/mcp/auth_callback#frag", "https://claude.ai/api/mcp/auth_callback,https://evil.example/", "", "not a url",
        ]) expect(isAllowedRedirectUri(u, ENV), u).toBe(false);
        expect(isAllowedRedirectUri(42 as any, ENV)).toBe(false);
    });
    it("takes the list from MCP_OAUTH_REDIRECT_URIS when set (replacing the defaults)", () => {
        const env = { ...ENV, MCP_OAUTH_REDIRECT_URIS: "https://other.example/cb, https://x.example/p/*" };
        expect(isAllowedRedirectUri("https://other.example/cb", env)).toBe(true);
        expect(isAllowedRedirectUri("https://x.example/p/42", env)).toBe(true);
        expect(isAllowedRedirectUri(DEFAULT_MCP_REDIRECT_URIS[0], env)).toBe(false);
    });
});

describe("validateRegistration", () => {
    const publicClient = { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] };
    it("accepts a public PKCE client registration from Claude and from ChatGPT", () => {
        expect(validateRegistration(publicClient, ENV).ok).toBe(true);
        expect(validateRegistration({ ...publicClient, client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector/oauth/zz"] }, ENV).ok).toBe(true);
    });
    it("refuses a redirect URI outside the list, none at all, and too many", () => {
        for (const redirect_uris of [["https://evil.example/cb"], [], undefined, "https://claude.ai/api/mcp/auth_callback", Array(6).fill("http://localhost:1/cb")]) {
            const r = validateRegistration({ ...publicClient, redirect_uris }, ENV);
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.error).toBe("invalid_redirect_uri");
        }
    });
    it("refuses grants and response types we do not serve, and unknown auth methods", () => {
        for (const patch of [{ grant_types: ["implicit"] }, { grant_types: ["refresh_token"] }, { grant_types: ["authorization_code", "client_credentials"] }, { response_types: ["token"] }, { token_endpoint_auth_method: "private_key_jwt" }]) {
            const r = validateRegistration({ ...publicClient, ...patch }, ENV);
            expect(r.ok, JSON.stringify(patch)).toBe(false);
        }
    });
    it("cleans the client name (control characters, length) and defaults it", () => {
        const r1: any = validateRegistration({ ...publicClient, client_name: "  Evil\u0000\n  Name  " + "x".repeat(300) }, ENV);
        expect(r1.body.client_name.length).toBeLessThanOrEqual(100);
        expect(r1.body.client_name).not.toMatch(/[\u0000-\u001f]/);
        const { client_name: _omit, ...noName } = publicClient;
        expect((validateRegistration(noName, ENV) as any).body.client_name).toBe("MCP client");
    });
    it("keeps only an https logo, and refuses an oversized or non-object body", () => {
        expect((validateRegistration({ ...publicClient, logo_uri: "https://claude.ai/logo.png" }, ENV) as any).body.logo_uri).toBe("https://claude.ai/logo.png");
        expect((validateRegistration({ ...publicClient, logo_uri: "javascript:alert(1)" }, ENV) as any).body.logo_uri).toBeUndefined();
        expect(validateRegistration({ ...publicClient, metadata: { big: "x".repeat(20000) } }, ENV).ok).toBe(false);
        expect(validateRegistration(null, ENV).ok).toBe(false);
        expect(validateRegistration([publicClient], ENV).ok).toBe(false);
    });
    it("does not change the caller's object", () => {
        const input = { ...publicClient, client_name: "  A  " };
        validateRegistration(input, ENV);
        expect(input.client_name).toBe("  A  ");
    });
});

describe("discovery documents", () => {
    it("advertises registration, S256, the public client method and the scopes", () => {
        const doc = buildAuthorizationServerMetadata(ENV);
        expect(doc.issuer).toBe("https://api.plutomis.com");
        expect(doc.registration_endpoint).toBe("https://api.plutomis.com/api/auth/mcp/register");
        expect(doc.authorization_endpoint).toBe("https://api.plutomis.com/api/auth/mcp/authorize");
        expect(doc.token_endpoint).toBe("https://api.plutomis.com/api/auth/mcp/token");
        expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
        expect(doc.token_endpoint_auth_methods_supported).toContain("none");
        expect(doc.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
        expect(doc.scopes_supported).toEqual(["openid", "profile", "email", "offline_access", "plutomis:read", "plutomis:write"]);
        expect(doc).not.toHaveProperty("jwks_uri");
        expect(doc).not.toHaveProperty("userinfo_endpoint");
    });
    it("trims a trailing slash from BETTER_AUTH_URL", () => {
        expect(buildAuthorizationServerMetadata({ BETTER_AUTH_URL: "https://api.plutomis.com/" } as any).issuer).toBe("https://api.plutomis.com");
    });
    it("the protected resource is the MCP server when MCP_RESOURCE_URL is set, else the API origin", () => {
        expect(buildProtectedResourceMetadata(ENV)).toMatchObject({ resource: "https://api.plutomis.com", authorization_servers: ["https://api.plutomis.com"], bearer_methods_supported: ["header"] });
        expect(buildProtectedResourceMetadata({ ...ENV, MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" } as any).resource).toBe("https://mcp.plutomis.com/mcp");
    });
});

describe("plugin options", () => {
    it("requires PKCE, asks for consent on the web app's pages, gives a refresh token by default", () => {
        const c = mcpOidcConfig(ENV);
        expect(c).toMatchObject({ requirePKCE: true, allowPlainCodeChallengeMethod: false, consentPage: "https://app.plutomis.com/oauth/consent", accessTokenExpiresIn: 3600, refreshTokenExpiresIn: 2592000 });
        expect(c.defaultScope.split(" ")).toContain("offline_access");
        // no scope asked = full access; the plugin must also accept the Plutomis scopes (it refuses any scope it does not list)
        expect(c.defaultScope).toBe("openid profile email offline_access plutomis:read plutomis:write");
        expect(c.scopes).toEqual(["plutomis:read", "plutomis:write"]);
    });
    it("token lifetimes can be set, and a bad value falls back", () => {
        expect(mcpOidcConfig({ ...ENV, MCP_OAUTH_ACCESS_TTL_SECONDS: "900", MCP_OAUTH_REFRESH_TTL_SECONDS: "nope" } as any)).toMatchObject({ accessTokenExpiresIn: 900, refreshTokenExpiresIn: 2592000 });
    });
});

describe("guards", () => {
    it("the authorize request is always rewritten to prompt=consent", () => {
        const url = new URL("https://api.plutomis.com/api/auth/mcp/authorize?client_id=c&state=s&prompt=none");
        const out = withForcedConsent(url);
        expect(out.searchParams.get("prompt")).toBe("consent");
        expect(out.searchParams.get("state")).toBe("s");
        expect(url.searchParams.get("prompt")).toBe("none");
    });
    it("denies the admin API and view-as-user, however the path is spelled", () => {
        for (const url of ["/api/v1/admin/users", "/api/v1/admin", "/api/v1/ADMIN/users", "/api/v1/%61dmin/users", "//api/v1//admin/x", "/api/v1/impersonation/end", "/api/v1/admin/impersonation?x=1", "/api/v1/admin-tools"]) {
            expect(isMcpDeniedRequest({ url, method: "GET" }), url).toBe(true);
        }
        expect(isMcpDeniedRequest({ url: "/x", routeUrl: "/api/v1/admin/users/:id", method: "GET" })).toBe(true);
        for (const url of ["/api/v1/leads", "/api/v1/campaigns/administrators", "/api/auth/me"]) expect(isMcpDeniedRequest({ url, method: "GET" }), url).toBe(false);
    });
    it("denies every DELETE, on any route", () => {
        for (const url of ["/api/v1/campaigns/c1", "/api/v1/lead-sheets/s1", "/api/v1/tasks/t1", "/api/v1/crm/tags/g1", "/api/v1/message-templates/m1"]) {
            expect(isMcpDeniedRequest({ url, method: "DELETE" }), url).toBe(true);
            expect(isMcpDeniedRequest({ url, method: "delete" }), url).toBe(true);
        }
    });
    it("closes money, ownership, credentials and devices for every method", () => {
        const closed = [
            "/api/v1/billing/checkout", "/api/v1/billing/portal", "/api/v1/billing/razorpay/cancel", "/api/v1/billing/suites/crm/checkout", "/api/v1/billing/seats/refresh",
            "/api/v1/ai-credits/purchases", "/api/v1/ai-credits/purchases/p1/verify", "/api/v1/appsumo/status",
            "/api/v1/orgs/current/members", "/api/v1/orgs/current/transfer-ownership", "/api/v1/orgs/current/billing-owner", "/api/v1/orgs/current/seats/u1",
            "/api/v1/org-members/invite", "/api/v1/invitations/accept",
            "/api/v1/email-accounts", "/api/v1/email-replies/send", "/api/v1/inbox-email/x", "/api/v1/calendar/connections", "/api/v1/meeting-notes/devices",
            "/api/v1/extension/device/revoke", "/api/v1/extension/linkedin/connect", "/api/v1/linkedin-connect/tok/start",
            "/api/v1/linkedin-accounts/connect-invites", "/api/v1/linkedin-accounts/connect-result", "/api/v1/linkedin-accounts/reconnect-link",
            "/api/v1/brand/verify-domain", "/api/v1/storage/b1/upload", "/api/v1/files", "/api/v1/users", "/api/v1/users/u1", "/api/v1/webhooks/stripe",
            "/api/v1/me/password", "/api/v1/me/push/devices", "/api/v1/me/location", "/api/v1/me/mobile/summary",
        ];
        for (const url of closed) for (const method of ["GET", "POST"]) expect(isMcpDeniedRequest({ url, method }), `${method} ${url}`).toBe(true);
    });
    it("closes everything that sends, acts on LinkedIn, spends credits or starts a job", () => {
        const closed = [
            "/api/v1/leads/send-connection", "/api/v1/leads/send-followup", "/api/v1/leads/send-inmail", "/api/v1/leads/endorse", "/api/v1/leads/view-profile",
            "/api/v1/leads/withdraw", "/api/v1/leads/connect", "/api/v1/leads/bulk-action", "/api/v1/leads/bulk-delete", "/api/v1/leads/delete-selected",
            "/api/v1/leads/import-connections", "/api/v1/leads/auto-import", "/api/v1/leads/score-batch", "/api/v1/leads/analyze-batch", "/api/v1/leads/csv-import",
            "/api/v1/posts/comment", "/api/v1/posts/react-to-post", "/api/v1/posts/cancel", "/api/v1/posts/update",
            "/api/v1/chats/message", "/api/v1/chats/simulate-message", "/api/v1/feed/run-automation",
            "/api/v1/follow-ups/reviews/r1/approve", "/api/v1/follow-ups/reviews/r1/skip", "/api/v1/follow-ups/reviews/r1/fallback",
            "/api/v1/funnels/f1/run", "/api/v1/crm/backfill/start", "/api/v1/crm/merge/apply", "/api/v1/crm/people/bulk-owner", "/api/v1/lead-sheets/s1/daily-leads/run",
            "/api/v1/automation/process-connection-requests", "/api/v1/actions/anything", "/api/v1/ml/predict/reply", "/api/v1/messages/generate/full",
            "/api/v1/ai/anything", "/api/v1/ai-tasks/x", "/api/v1/bot/x", "/api/v1/agent/x", "/api/v1/copilot/x", "/api/v1/booking/x",
        ];
        for (const url of closed) expect(isMcpDeniedRequest({ url, method: "POST" }), url).toBe(true);
    });
    it("closes exports and simulated events by path segment", () => {
        for (const url of ["/api/v1/crm/people/outreach-export", "/api/v1/docs/d1/export", "/api/v1/funnels/f1/export", "/api/v1/agent/memory/export", "/api/v1/funnel/csv", "/api/v1/funnels/f1/csv"]) {
            expect(isMcpDeniedRequest({ url, method: "GET" }), url).toBe(true);
            expect(isMcpDeniedRequest({ url, method: "POST" }), url).toBe(true);
        }
    });
    it("lets the assistant read, but not change, workspaces and LinkedIn accounts", () => {
        for (const url of ["/api/v1/workspaces", "/api/v1/workspaces/w1", "/api/v1/linkedin-accounts", "/api/v1/linkedin-accounts/a1"]) {
            expect(isMcpDeniedRequest({ url, method: "GET" }), `GET ${url}`).toBe(false);
            for (const method of ["POST", "PUT", "PATCH"]) expect(isMcpDeniedRequest({ url, method }), `${method} ${url}`).toBe(true);
        }
    });
    it("opens only the profile read under /me, and only the seat status under /billing", () => {
        expect(isMcpDeniedRequest({ url: "/api/v1/me", method: "GET" })).toBe(false);
        expect(isMcpDeniedRequest({ url: "/api/v1/me?x=1", method: "GET" })).toBe(false);
        for (const method of ["PUT", "POST", "PATCH"]) expect(isMcpDeniedRequest({ url: "/api/v1/me", method }), method).toBe(true);
        expect(isMcpDeniedRequest({ url: "/api/v1/billing/seats/status", method: "GET" })).toBe(false);
        expect(isMcpDeniedRequest({ url: "/api/v1/billing/seats/status", method: "POST" })).toBe(true);
        expect(isMcpDeniedRequest({ url: "/api/v1/billing/seats/refresh", method: "GET" })).toBe(true);
    });
    it("cannot be bypassed with case, encoding, double slashes, a trailing slash or the route pattern", () => {
        for (const url of ["/API/V1/BILLING/checkout", "/api/v1/%62illing/checkout", "//api/v1//billing//checkout", "/api/v1/billing/checkout/", "/api/v1/leads/Send-Connection", "/api/v1/leads/send%2Dconnection"]) {
            expect(isMcpDeniedRequest({ url, method: "POST" }), url).toBe(true);
        }
        expect(isMcpDeniedRequest({ url: "/x", routeUrl: "/api/v1/follow-ups/reviews/:id/approve", method: "POST" })).toBe(true);
        expect(isMcpDeniedRequest({ url: "/api/v1/campaigns/c1", routeUrl: "/api/v1/campaigns/:id", method: "DELETE" })).toBe(true);
    });
    it("the allow-list admits exactly its entries and nothing else", () => {
        expect(MCP_ALLOWED_ROUTES).toHaveLength(85);
        for (const entry of MCP_ALLOWED_ROUTES) {
            const [method, routeUrl] = entry.split(" ");
            expect(isMcpAllowedRequest({ method, routeUrl }), entry).toBe(true);
            // a different method on the same route is refused
            for (const other of ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => m !== method && !MCP_ALLOWED_ROUTES.includes(`${m} ${routeUrl}`))) {
                expect(isMcpAllowedRequest({ method: other, routeUrl }), `${other} ${routeUrl}`).toBe(false);
            }
        }
    });
    it("the allow-list ignores param names and case, treats HEAD as GET, and refuses an unresolved route", () => {
        expect(isMcpAllowedRequest({ method: "get", routeUrl: "/api/v1/leads/:leadId" })).toBe(true);
        expect(isMcpAllowedRequest({ method: "GET", routeUrl: "/API/V1/Leads/:id/" })).toBe(true);
        expect(isMcpAllowedRequest({ method: "HEAD", routeUrl: "/api/v1/leads/:id" })).toBe(true);
        expect(isMcpAllowedRequest({ method: "GET", routeUrl: undefined })).toBe(false);
        expect(isMcpAllowedRequest({ method: "GET", routeUrl: "" })).toBe(false);
        expect(isMcpAllowedRequest({ method: "OPTIONS", routeUrl: "/api/v1/leads" })).toBe(false);
        // lookalikes
        for (const [method, routeUrl] of [["GET", "/api/v1/leads/top-scored"], ["GET", "/api/v1/leads/:id/score-details"], ["GET", "/api/v1/campaigns/:id/funnel"], ["POST", "/api/v1/leads/import-csv"], ["GET", "/api/v1/*"], ["GET", "/api/v1/me/mobile/summary"], ["GET", "/api/v1/billing/seats/refresh"], ["GET", "/api/v1/crm/merges"]]) {
            expect(isMcpAllowedRequest({ method, routeUrl }), `${method} ${routeUrl}`).toBe(false);
        }
    });
    it("nothing on the allow-list is blocked by the deny-list (the two layers agree)", () => {
        for (const entry of MCP_ALLOWED_ROUTES) {
            const [method, route] = entry.split(" ");
            const url = route.replace(/:[a-z]+/gi, "x1");
            expect(isMcpDeniedRequest({ url, routeUrl: route, method }), entry).toBe(false);
        }
    });
    it("keeps every endpoint the Plutomis MCP server uses reachable", () => {
        const open: Array<[string, string]> = [
            ["GET", "/api/v1/me"], ["GET", "/api/v1/workspaces"], ["POST", "/api/v1/workspace/members/list"], ["GET", "/api/v1/linkedin-accounts"], ["GET", "/api/v1/linkedin-accounts/a1"],
            ["GET", "/api/v1/dashboard/capacity"], ["GET", "/api/v1/dashboard/attention"], ["GET", "/api/v1/campaigns"], ["GET", "/api/v1/campaigns/c1"], ["GET", "/api/v1/campaigns/overview"],
            ["GET", "/api/v1/campaigns/c1/stuck"], ["PUT", "/api/v1/campaigns/c1"], ["POST", "/api/v1/campaigns/c1/import-leads"], ["POST", "/api/v1/funnel"], ["POST", "/api/v1/analytics/dashboard"],
            ["GET", "/api/v1/leads"], ["GET", "/api/v1/leads/l1"], ["PATCH", "/api/v1/leads/l1"], ["POST", "/api/v1/leads/import"], ["GET", "/api/v1/lead-sheets"], ["GET", "/api/v1/lead-sheets/s1"],
            ["GET", "/api/v1/lists/summary"], ["GET", "/api/v1/inbox/conversations"], ["POST", "/api/v1/chats/messages"], ["POST", "/api/v1/posts/scheduled"], ["POST", "/api/v1/posts/schedule"],
            ["POST", "/api/v1/trends/generated/list"], ["GET", "/api/v1/feed-automation-settings"], ["GET", "/api/v1/feed-automation-status"], ["GET", "/api/v1/feed-automation-activity"],
            ["GET", "/api/v1/message-templates"], ["GET", "/api/v1/message-templates/m1"], ["GET", "/api/v1/message-templates/m1/performance"], ["POST", "/api/v1/message-templates"],
            ["GET", "/api/v1/follow-ups/reviews"], ["GET", "/api/v1/follow-ups/reviews/count"], ["GET", "/api/v1/tasks"], ["GET", "/api/v1/tasks/t1"], ["POST", "/api/v1/tasks"],
            ["POST", "/api/v1/crm/people/list"], ["GET", "/api/v1/crm/people/p1"], ["GET", "/api/v1/crm/people/p1/timeline"], ["GET", "/api/v1/crm/tags"], ["GET", "/api/v1/crm/pipelines"],
            ["POST", "/api/v1/crm/deals/list"], ["POST", "/api/v1/crm/people/bulk-tag"], ["GET", "/api/v1/billing/seats/status"], ["GET", "/api/v1/ai-credits/summary"], ["GET", "/api/v1/search"],
        ];
        for (const [method, url] of open) expect(isMcpDeniedRequest({ url, method }), `${method} ${url}`).toBe(false);
    });
    it("opens the named exceptions inside closed trees only for their exact method and resolved route", () => {
        expect([...MCP_DENY_EXCEPTIONS].sort()).toEqual([
            "GET /api/v1/booking/bookings", "GET /api/v1/booking/bookings/:id", "GET /api/v1/calendar/external-events", "GET /api/v1/docs/:id/export",
            "GET /api/v1/files", "GET /api/v1/files/:id/text", "GET /api/v1/meeting-notes/notes", "GET /api/v1/meeting-notes/notes/:id",
            "GET /api/v1/meeting-notes/notes/:id/actions", "POST /api/v1/chats/message", "POST /api/v1/meeting-notes/notes/:id/actions/:actionId/approve",
        ].sort());
        for (const entry of MCP_DENY_EXCEPTIONS) {
            const [method, route] = entry.split(" ");
            expect(MCP_ALLOWED_ROUTES, entry).toContain(entry);
            const url = route.replace(/:[a-z]+/gi, "x1");
            expect(isMcpDeniedRequest({ url, routeUrl: route, method }), entry).toBe(false);
            // the raw URL alone (no resolved route) is still closed
            expect(isMcpDeniedRequest({ url, method }), `${entry} without a route`).toBe(true);
            // another method on the same route is still closed
            const other = method === "GET" ? "POST" : "GET";
            if (!MCP_DENY_EXCEPTIONS.includes(`${other} ${route}`)) expect(isMcpDeniedRequest({ url, routeUrl: route, method: other }), `${other} ${route}`).toBe(true);
            expect(isMcpDeniedRequest({ url, routeUrl: route, method: "DELETE" }), `DELETE ${route}`).toBe(true);
        }
        // the rest of those trees stays closed even with a resolved route
        for (const [method, routeUrl] of [
            ["POST", "/api/v1/chats/simulate-message"], ["GET", "/api/v1/meeting-notes/devices"], ["GET", "/api/v1/meeting-notes/settings"], ["POST", "/api/v1/meeting-notes/notes/upload"],
            ["POST", "/api/v1/meeting-notes/notes/:id/actions/:actionId/undo"], ["POST", "/api/v1/booking/bookings"], ["POST", "/api/v1/booking/bookings/:id/cancel"],
            ["GET", "/api/v1/calendar/connections"], ["POST", "/api/v1/calendar/connections/:id/disconnect"], ["POST", "/api/v1/files"], ["GET", "/api/v1/files/:id/url"],
            ["GET", "/api/v1/files/:id/content"], ["PATCH", "/api/v1/files/:id"], ["POST", "/api/v1/storage/:bucketId/upload"], ["GET", "/api/v1/crm/people/outreach-export"],
        ]) {
            expect(isMcpDeniedRequest({ url: routeUrl.replace(/:[a-z]+/gi, "x1"), routeUrl, method }), `${method} ${routeUrl}`).toBe(true);
        }
    });
    it("reads a Bearer token and nothing else", () => {
        expect(extractBearerToken("Bearer abcdefgh12345")).toBe("abcdefgh12345");
        expect(extractBearerToken("bearer abcdefgh12345")).toBe("abcdefgh12345");
        for (const h of [undefined, "", "Basic abcdefgh12345", "Bearer", "Bearer short", "Bearer two words12345", ["Bearer abcdefgh12345"], "Bearer abc<>defgh"]) expect(extractBearerToken(h), String(h)).toBeNull();
    });
    it("parses scopes and strips one cookie", () => {
        expect(parseScopes("openid  profile email")).toEqual(["openid", "profile", "email"]);
        expect(parseScopes(null)).toEqual([]);
        expect(stripCookie("a=1; oidc_login_prompt=xyz; b=2", "oidc_login_prompt")).toBe("a=1; b=2");
        expect(stripCookie("oidc_login_prompt=xyz", "oidc_login_prompt")).toBeUndefined();
        expect(stripCookie(undefined, "x")).toBeUndefined();
    });
    it("normalizes paths", () => {
        expect(normalizeUrlPath("/API/Auth//MCP/Register/?a=1")).toBe("/api/auth/mcp/register");
        expect(normalizeUrlPath("/api/auth/mcp%2Fregister")).toBe("/api/auth/mcp/register");
    });
});

describe("cors rules", () => {
    it("discovery documents are public, register and token are for the assistants, the rest is not ours", () => {
        for (const u of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp", "/.well-known/openid-configuration", "/api/auth/.well-known/oauth-authorization-server"]) expect(mcpCorsKind(u), u).toBe("metadata");
        for (const u of ["/api/auth/mcp/register", "/api/auth/mcp/token?x=1", "/API/auth/MCP/token"]) expect(mcpCorsKind(u), u).toBe("oauth");
        for (const u of ["/api/auth/mcp/authorize", "/api/auth/sign-in/email", "/api/v1/leads", "/api/auth/oauth2/consent"]) expect(mcpCorsKind(u), u).toBeNull();
    });
    it("lists the four assistant origins by default and can be replaced", () => {
        expect(mcpCorsOrigins({} as any)).toEqual(["https://chatgpt.com", "https://chat.openai.com", "https://claude.ai", "https://claude.com"]);
        expect(mcpCorsOrigins({ MCP_OAUTH_CORS_ORIGINS: "https://a.example/, https://B.example" } as any)).toEqual(["https://a.example", "https://b.example"]);
    });
});
