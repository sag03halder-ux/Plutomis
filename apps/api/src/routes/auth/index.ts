import { fromNodeHeaders } from "better-auth/node";
import { queryOne } from "@plutomis/db";
import { auth } from "../../auth/better-auth.js";
import { requestIp, setTrustedClientIpHeader } from "../../lib/geo.js";
import {
    MCP_AUTHORIZE_PATH, MCP_CONSENT_PATH, MCP_GET_SESSION_PATH, MCP_REGISTER_PATH, MCP_TOKEN_PATH, OIDC_LOGIN_PROMPT_COOKIE,
    checkResources, isBoundResourceAllowed, isTrustedClientIp, mcpAllowedResources, mcpRateLimits, mcpTrustedMultiplier, mcpTrustedRanges, normalizeUrlPath,
    oauthErrorCode, parseTokenRequest, stripCookie, tokenResponseStatus, validateRegistration, withForcedConsent, withScopeDefaults,
} from "../../auth/mcp-oauth.js";
import { retireRotatedRefreshToken } from "../../auth/mcp-refresh-rotation.js";
import { bindResourceToAccessToken, boundResourceOfRefreshToken } from "../../auth/mcp-resource-binding.js";

/**
 * Better Auth's organization plugin endpoints (/api/auth/organization/*) apply only Better Auth's default role matrix. In the legacy
 * shared organization every direct sign-up is an `admin`, so through them any customer could list every member's email and the
 * pending invitations, remove other customers, change their roles, or read the organization row (SMTP settings included). Our own
 * /api/v1/org-members, /api/v1/invitations and /api/v1/orgs routes are the supported way and apply the privacy and seat rules.
 *
 * Only what our apps call is let through:
 *   - set-active: the web app's organization switcher. Better Auth checks the caller is a member; the reply is cut to id, name and slug.
 * Everything else under /organization answers 404, as if the endpoint did not exist.
 */
const ORG_PREFIX = "/api/auth/organization";
const ALLOWED_ORG_ENDPOINTS = new Set(["/api/auth/organization/set-active"]);

/** The path as Better Auth's router will see it: decoded, lower case, no repeated or trailing slash, no query. */
export function normalizeAuthPath(rawUrl: string): string {
    let path = new URL(rawUrl, "http://x").pathname;
    try {
        path = decodeURIComponent(path);
    } catch {
        // a malformed escape is compared as it is
    }
    path = path.toLowerCase().replace(/\/{2,}/g, "/");
    return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** "allow" for every non-organization endpoint and for the allow-listed ones, "block" for the rest of /api/auth/organization/*. */
export function organizationEndpointDecision(rawUrl: string): "allow" | "block" {
    const path = normalizeAuthPath(rawUrl);
    if (path !== ORG_PREFIX && !path.startsWith(`${ORG_PREFIX}/`)) return "allow";
    return ALLOWED_ORG_ENDPOINTS.has(path) ? "allow" : "block";
}

/** set-active returns the whole organization row (SMTP password, domain token); the switcher only needs to know it worked. */
export function slimSetActiveBody(bodyText: string | null): string | null {
    if (!bodyText) return bodyText;
    try {
        const parsed = JSON.parse(bodyText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("id" in parsed)) return bodyText;
        return JSON.stringify({ id: parsed.id, name: parsed.name ?? null, slug: parsed.slug ?? null });
    } catch {
        return bodyText;
    }
}

/**
 * Better Auth's consent endpoint does not check that the consent code belongs to the signed-in user. Without this, a customer could be sent a
 * consent page carrying someone else's code and approve it. Returns the refusal to send, or null to let the request through
 * (no session or an unknown code: Better Auth answers those itself). The cookie-only variant (no consent_code in the body) is refused.
 */
async function consentRefusal(request: any): Promise<{ status: number; body: unknown } | null> {
    const code = request.body && typeof request.body === "object" ? (request.body as any).consent_code : null;
    if (typeof code !== "string" || !code) {
        return { status: 400, body: { error: "invalid_request", error_description: "consent_code is required" } };
    }
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) return null;
    const row = await queryOne(`SELECT value FROM verification WHERE identifier = ? LIMIT 1`, [code]);
    if (!row) return null;
    let owner: unknown = null;
    try {
        owner = JSON.parse(String(row.value))?.userId;
    } catch {
        owner = null;
    }
    if (owner !== session.user.id) {
        request.log.warn({ userId: session.user.id }, "[MCP-OAUTH] consent code does not belong to the signed-in user");
        return { status: 403, body: { error: "access_denied", error_description: "This request belongs to another account" } };
    }
    return null;
}

/** OAuth error body (RFC 6749 section 5.2 / RFC 7591): never cached. */
const oauthError = (error: string, description: string) => ({ error, error_description: description });

type Limiter = (req: unknown, reply: unknown) => Promise<void>;

/**
 * Stricter per-IP limits for anonymous dynamic registration and the token endpoint, on top of the global limiter (500/min per IP for the
 * whole API). Built from the same @fastify/rate-limit instance (Redis store), one counter per limit label + visitor IP, so they never mix with
 * sign-in traffic. The plugin's own per-request "already counted" flag is set by the global hook, so these are run on a stand-in request that
 * carries only what the key needs (the IP comes from requestIp, the same helper as the global limiter: Cloudflare/Caddy aware).
 *
 * Every Claude user reaches us from Anthropic's one egress range, so the per-IP numbers would throttle all of them together. Addresses in
 * MCP_TRUSTED_CLIENT_CIDRS (default that range) get MCP_RATE_TRUSTED_MULTIPLIER times the ceilings, in counters of their own (`mcp-trusted-*`):
 * traffic from anywhere else can never use them up, and they never loosen the limits for anyone else.
 * Returns null when the rate-limit plugin is not registered (unit tests).
 */
type McpLimiters = { register: Limiter[]; token: Limiter[]; trusted: { register: Limiter[]; token: Limiter[] }; ranges: ReturnType<typeof mcpTrustedRanges> };

function buildMcpLimiters(fastify: any): McpLimiters | null {
    if (typeof fastify.rateLimit !== "function") return null;
    const limits = mcpRateLimits();
    const times = mcpTrustedMultiplier();
    const make = (label: string, max: number, timeWindow: number): Limiter =>
        fastify.rateLimit({
            max,
            timeWindow,
            keyGenerator: (req: any) => `mcp-${label}:${req.clientIp ?? "unknown"}`,
            // the global limiter does not send Retry-After (server.ts); a 429 here must
            addHeaders: { "x-ratelimit-limit": true, "x-ratelimit-remaining": true, "x-ratelimit-reset": true, "retry-after": true },
            errorResponseBuilder: (_req: unknown, ctx: { statusCode?: number }) => Object.assign(new Error("rate limited"), { statusCode: ctx.statusCode ?? 429 }),
        });
    return {
        register: [make("register-min", limits.registerPerMinute, 60_000), make("register-hour", limits.registerPerHour, 3_600_000)],
        token: [make("token-min", limits.tokenPerMinute, 60_000)],
        trusted: {
            register: [make("trusted-register-min", limits.registerPerMinute * times, 60_000), make("trusted-register-hour", limits.registerPerHour * times, 3_600_000)],
            token: [make("trusted-token-min", limits.tokenPerMinute * times, 60_000)],
        },
        ranges: mcpTrustedRanges(),
    };
}

/** The limiters that apply to this request: the trusted-range set when its address is in MCP_TRUSTED_CLIENT_CIDRS, else the per-IP set. */
export function limitersFor(limiters: McpLimiters, path: string, ip: string | null | undefined): Limiter[] {
    const set = isTrustedClientIp(ip, limiters.ranges) ? limiters.trusted : limiters;
    return path === MCP_REGISTER_PATH ? set.register : set.token;
}

/** True when the request was refused (429 already sent). A failing limiter (Redis down) lets the request through: the global limiter has the same stance. */
async function refusedByLimiters(limiters: Limiter[], request: any, reply: any): Promise<boolean> {
    const clientIp = requestIp(request);
    for (const limiter of limiters) {
        try {
            // a fresh stand-in per limiter: the plugin marks the request object it has counted and skips it the next time
            await limiter({ clientIp }, reply);
        } catch (err: any) {
            if (err?.statusCode !== 429) {
                request.log.warn({ err: String(err?.message ?? err).slice(0, 200) }, "[MCP-OAUTH] rate limiter failed, request let through");
                continue;
            }
            if (!reply.getHeader("retry-after")) reply.header("Retry-After", "60");
            request.log.warn({ path: request.url.split("?")[0] }, "[MCP-OAUTH] rate limit hit");
            reply.code(429).header("Cache-Control", "no-store").send(oauthError("temporarily_unavailable", "Too many requests. Wait a little and try again."));
            return true;
        }
    }
    return false;
}

/**
 * An authorize request whose `resource` is not ours. RFC 8707 answers it as an authorization error (`invalid_target`): redirected to the
 * client's callback when the redirect URI is one the client registered (so the assistant can show it), else a plain 400, because an
 * unregistered address must never be redirected to.
 */
async function authorizeTargetRefusal(request: any, reply: any, params: URLSearchParams, description: string) {
    const clientId = params.get("client_id");
    const redirectUri = params.get("redirect_uri");
    if (clientId && redirectUri) {
        try {
            const client = await queryOne(`SELECT redirectUrls FROM oauthApplication WHERE clientId = ? AND disabled = 0 LIMIT 1`, [clientId]);
            if (client && String(client.redirectUrls ?? "").split(",").includes(redirectUri)) {
                const target = new URL(redirectUri);
                target.searchParams.set("error", "invalid_target");
                target.searchParams.set("error_description", description);
                const state = params.get("state");
                if (state) target.searchParams.set("state", state);
                return reply.code(302).header("Location", target.toString()).header("Cache-Control", "no-store").send();
            }
        } catch (err) {
            request.log.warn({ err: String((err as Error)?.message ?? err).slice(0, 200) }, "[MCP-OAUTH] could not look up the client for an invalid_target answer");
        }
    }
    return reply.code(400).header("Cache-Control", "no-store").send(oauthError("invalid_target", description));
}

const authRoutes = async (fastify) => {
    const mcpLimiters = buildMcpLimiters(fastify);
    // 1. Compatibility Wrapper: GET /api/auth/me
    // Fetches details of the currently authenticated user session
    fastify.get("/api/auth/me", { preHandler: fastify.authenticate }, async (request, reply) => {
        const user = await queryOne(`SELECT * FROM user WHERE id = ?`, [
            request.auth.userId,
        ]);
        if (!user) {
            return reply.code(401).send({
                success: false,
                error: { code: "user_not_found", message: "User no longer exists" },
            });
        }
        // Get user role from user_profiles
        let role = "employee";
        try {
            const profile = await queryOne(`SELECT role FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [request.auth.userId]);
            if (profile && profile.role) {
                role = profile.role;
            }
        }
        catch (err) {
            request.log.warn({ err }, "Failed to fetch user profile for role");
        }
        return reply.send({
            success: true,
            data: {
                id: user.id,
                email: user.email,
                name: user.name,
                avatarUrl: user.image,
                emailVerified: !!user.emailVerified,
                role: role,
            },
        });
    });
    // OAuth clients (Claude, ChatGPT) post the token request as application/x-www-form-urlencoded; Fastify has no parser for it, so it was a 415.
    // Kept as the raw string and passed to Better Auth untouched. Registered inside this plugin only: no other route's behaviour changes.
    fastify.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 64 * 1024 }, (_request: any, body: any, done: any) => done(null, body));
    // 2. Catch-all router to pipe requests to Better Auth handler
    fastify.all("/api/auth/*", async (request, reply) => {
        if (organizationEndpointDecision(request.url) === "block") {
            request.log.warn({ url: request.url.split("?")[0], method: request.method }, "[AUTH] refused a Better Auth organization endpoint (use /api/v1 routes)");
            return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        const mcpPath = normalizeUrlPath(request.url);
        // an access token must not be able to read its own refresh token through the plugin's get-session endpoint (the MCP code calls it in-process)
        if (mcpPath === MCP_GET_SESSION_PATH) {
            return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        // stricter per-IP limits for registration and token requests (before any body work)
        if (mcpLimiters && request.method === "POST" && (mcpPath === MCP_REGISTER_PATH || mcpPath === MCP_TOKEN_PATH)) {
            if (await refusedByLimiters(limitersFor(mcpLimiters, mcpPath, requestIp(request)), request, reply)) return reply;
        }
        // RFC 8707: an authorize request for a resource that is not ours is refused (no resource = accepted)
        if (mcpPath === MCP_AUTHORIZE_PATH && request.method === "GET") {
            const params = new URL(request.url, "http://x").searchParams;
            const checked = checkResources(params.getAll("resource"));
            if (!checked.ok) return authorizeTargetRefusal(request, reply, params, checked.description);
        }
        // token request: the same check, and the accepted resource is bound to the token the plugin issues (see below)
        let resourceToBind: string | null = null;
        let refreshToRetire: string | null = null;
        if (mcpPath === MCP_TOKEN_PATH && request.method === "POST") {
            const fields = parseTokenRequest((request as { body?: unknown }).body);
            if (fields.grantType === "refresh_token" && fields.refreshToken) refreshToRetire = fields.refreshToken;
            const checked = checkResources(fields.resources);
            if (!checked.ok) {
                return reply.code(400).header("Cache-Control", "no-store").header("Pragma", "no-cache").send(oauthError("invalid_target", checked.description));
            }
            resourceToBind = checked.resource;
            // a refresh without `resource` keeps the audience of the grant it renews; a grant whose audience is no longer served cannot be renewed
            if (!resourceToBind && fields.grantType === "refresh_token" && fields.refreshToken && mcpAllowedResources()) {
                const inherited = await boundResourceOfRefreshToken(fields.refreshToken, request.log);
                if (inherited) {
                    if (!isBoundResourceAllowed(inherited)) {
                        return reply.code(400).header("Cache-Control", "no-store").header("Pragma", "no-cache").send(oauthError("invalid_target", "The audience of this grant is no longer served."));
                    }
                    resourceToBind = inherited;
                }
            }
        }
        // anonymous dynamic client registration: only the redirect URIs and settings we allow (docs/mcp-oauth.md)
        if (mcpPath === MCP_REGISTER_PATH && request.method === "POST") {
            const checked = validateRegistration((request as { body?: unknown }).body);
            if (!checked.ok) {
                return reply.code(400).header("Cache-Control", "no-store").send({ error: checked.error, error_description: checked.description });
            }
            (request as { body?: unknown }).body = checked.body;
        }
        // consent: a consent code may only be approved by the user it was issued to
        if (mcpPath === MCP_CONSENT_PATH && request.method === "POST") {
            const denied = await consentRefusal(request);
            if (denied) return reply.code(denied.status).send(denied.body);
        }
        const isSetActive = normalizeAuthPath(request.url) === "/api/auth/organization/set-active";
        try {
            const protocol = request.headers["x-forwarded-proto"] || request.protocol || "http";
            // IMPORTANT: Use BETTER_AUTH_URL as the host so cookies are set on the
            // backend domain. Better Auth constructs cookies based on the URL it sees;
            // if it sees the incoming Host (e.g. app.plutomis.com) when the request
            // is proxied via sitev2/nginx, cookies are set on that domain. But the
            // OAuth callback goes to backend.plutomis.com, where the cookie
            // would be missing, causing state_mismatch. Always rewrite to BETTER_AUTH_URL.
            const baseUrl = process.env.BETTER_AUTH_URL || `${protocol}://${request.headers.host || "localhost:4000"}`;
            let url = new URL(request.url, baseUrl);
            // consent is always asked (see withForcedConsent)
            if (mcpPath === MCP_AUTHORIZE_PATH && request.method === "GET") url = withScopeDefaults(withForcedConsent(url));
            // CRITICAL: Rewrite the Host header to BETTER_AUTH_URL host so Better Auth
            // sets cookies on the correct domain. Without this, cookies are set on
            // app.plutomis.com (from the X-Forwarded-Host header) but the OAuth
            // callback goes to backend.plutomis.com, where those cookies are missing.
            const betterAuthHost = new URL(baseUrl).host;
            const headers = fromNodeHeaders(request.headers);
            headers.set("Host", betterAuthHost);
            // Also remove the original forwarded host so Better Auth doesn't see it
            headers.delete("x-forwarded-host");
            headers.set("Origin", baseUrl);
            // the plugin's "continue the authorize request after sign-in" hook is not used: the web app sends the browser to authorize itself
            if (mcpPath !== MCP_AUTHORIZE_PATH) {
                const cookie = stripCookie(headers.get("cookie") ?? undefined, OIDC_LOGIN_PROMPT_COOKIE);
                if (cookie === undefined) headers.delete("cookie");
                else headers.set("cookie", cookie);
            }
            // the visitor's real address (the proxy chain only shows Cloudflare's) for the session row and Better Auth's own rate limit
            setTrustedClientIpHeader(headers, request);
            const requestInit = {
                method: request.method,
                headers,
            };
            // Access body via type assertion (Fastify extends Request with body property)
            const reqBody = (request as { body?: unknown }).body;
            if (reqBody && (request.method === "POST" || request.method === "PUT" || request.method === "PATCH")) {
                requestInit.body = typeof reqBody === "string" ? reqBody : JSON.stringify(reqBody);
            }
            const req = new Request(url.toString(), requestInit);
            const response = await auth.handler(req);
            reply.status(response.status);
            response.headers.forEach((value, key) => {
                // the mcp plugin answers register/authorize with "Access-Control-Allow-Origin: *"; CORS for these paths is decided by plugins/cors.ts
                if (mcpPath.startsWith("/api/auth/mcp/") && key.toLowerCase().startsWith("access-control-")) return;
                reply.header(key, value);
            });
            let bodyText = response.body ? await response.text() : null;
            if (isSetActive && response.ok) {
                bodyText = slimSetActiveBody(bodyText);
                reply.removeHeader("content-length");
            }
            // RFC 6749 section 5: error statuses of the token endpoint (body untouched), and no caching of any answer
            if (mcpPath === MCP_TOKEN_PATH && request.method === "POST") {
                const status = tokenResponseStatus(response.status, bodyText);
                if (status !== response.status) reply.status(status);
                reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");
                // a client that authenticated with HTTP Basic and got invalid_client must be told the scheme (RFC 6749 section 5.2)
                if (response.status === 401 && oauthErrorCode(bodyText) === "invalid_client" && /^basic\s/i.test(String(request.headers.authorization ?? ""))) {
                    reply.header("WWW-Authenticate", 'Basic realm="plutomis"');
                }
            }
            // bind the accepted audience to the token row the plugin just wrote (best effort: skipped when migration 203 is not applied)
            if (resourceToBind && response.ok && bodyText) {
                try {
                    const issued = JSON.parse(bodyText)?.access_token;
                    if (typeof issued === "string" && issued) await bindResourceToAccessToken(issued, resourceToBind, request.log);
                }
                catch {
                    // an unreadable token answer is the plugin's business
                }
            }
            // refresh-token rotation (OAuth 2.1, required by Claude's directory review): the plugin issues a new pair but leaves the old refresh token
            // valid, so once the new one is out the old one is retired (see auth/mcp-refresh-rotation.ts)
            if (refreshToRetire && response.ok && bodyText) {
                try {
                    const next = JSON.parse(bodyText);
                    if (typeof next?.access_token === "string" && typeof next?.refresh_token === "string") {
                        await retireRotatedRefreshToken(refreshToRetire, next.refresh_token, request.log);
                    }
                }
                catch {
                    // an unreadable token answer is the plugin's business
                }
            }
            // ── PostHog: capture sign-in events ─────────────────────────────────
            // We only emit on 2xx responses; failed logins stay anonymous.
            if (response.ok && request.method === "POST" && typeof request.url === "string") {
                const path = new URL(request.url, "http://x").pathname;
                const isSignIn = path.includes("/sign-in") || path.includes("/signin") || path.includes("/callback/");
                if (isSignIn) {
                    try {
                        const parsed = bodyText ? JSON.parse(bodyText) : null;
                        const userId = parsed?.user?.id ?? parsed?.session?.userId;
                        if (userId) {
                            const via = path.includes("/callback/") ? "google_oauth" : "password";
                            fastify.posthog.capture({
                                distinctId: userId,
                                event: "user.signed_in",
                                properties: { via },
                            });
                        }
                    }
                    catch {
                        // Best-effort — never block the auth response.
                    }
                }
            }
            return reply.send(bodyText);
        }
        catch (error) {
            request.log.error({ err: error }, "Better Auth handler exception");
            const errorMessage = error instanceof Error ? error.message : String(error);
            return reply.status(500).send({
                success: false,
                error: { code: "server_error", message: errorMessage },
            });
        }
    });
};
export default authRoutes;
export { authRoutes };
