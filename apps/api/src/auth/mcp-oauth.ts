/**
 * Plutomis MCP: OAuth 2.1 for AI assistants (Claude, ChatGPT) on top of Better Auth's `mcp` plugin.
 *
 * Everything here is pure (no database, no Better Auth import) so it can be tested alone. The wiring lives in
 * ./better-auth.ts (plugin), ./auth-plugin.ts (Bearer tokens), routes/auth/index.ts (guards in front of the plugin's endpoints),
 * routes/mcp-oauth/index.ts (discovery documents, consent details) and plugins/cors.ts (cross-origin rules).
 * Flow, env vars and caveats: docs/mcp-oauth.md.
 */

/** Plutomis scopes (docs/mcp-oauth.md, "Scopes"): `read` = every allow-listed route that only reads, `write` = the eight routes in MCP_WRITE_ROUTES, and it implies read. */
export const MCP_SCOPE_READ = "plutomis:read";
export const MCP_SCOPE_WRITE = "plutomis:write";
export const MCP_PLUTOMIS_SCOPES = [MCP_SCOPE_READ, MCP_SCOPE_WRITE] as const;
export type McpPlutomisScope = (typeof MCP_PLUTOMIS_SCOPES)[number];
export const MCP_SCOPES = ["openid", "profile", "email", "offline_access", ...MCP_PLUTOMIS_SCOPES] as const;
/** What a client that sends no `scope` gets: everything, so existing connections keep full access. */
export const MCP_DEFAULT_SCOPE = MCP_SCOPES.join(" ");
const DEFAULT_ACCESS_TTL_SECONDS = 60 * 60; // 1 hour
const DEFAULT_REFRESH_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const CODE_TTL_SECONDS = 600;

/** Redirect URIs a dynamically registered client may use. A trailing `*` is a prefix match on ONE path segment of [A-Za-z0-9._~-]. */
export const DEFAULT_MCP_REDIRECT_URIS = [
    // Claude (claude.ai, Claude Desktop, mobile). Anthropic says the callback may move to claude.com, so both are listed.
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
    // ChatGPT: the stable URI, and the per-connector URI used when the authorization server does not return `iss` (we do not).
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "https://chatgpt.com/connector/oauth/*",
    // ChatGPT review/test (OpenAI developer platform). NOT confirmed in OpenAI's public docs: kept because it is on our own domain list of OpenAI hosts.
    "https://platform.openai.com/apps-manage/oauth",
];

/** Browser origins that may call the register, token and metadata endpoints cross-origin (no cookies). */
export const DEFAULT_MCP_CORS_ORIGINS = ["https://chatgpt.com", "https://chat.openai.com", "https://claude.ai", "https://claude.com"];

const splitList = (value: string | undefined): string[] => String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const positiveInt = (value: string | undefined, fallback: number): number => {
    const n = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** The path as the router sees it: query and fragment cut, decoded once, lower case, no repeated or trailing slash. */
export function normalizeUrlPath(raw: unknown): string {
    if (typeof raw !== "string" || !raw) return "";
    let path = raw.split("?")[0].split("#")[0];
    try {
        path = decodeURIComponent(path);
    } catch {
        // a malformed escape is compared as it is
    }
    path = path.toLowerCase().replace(/\/{2,}/g, "/");
    return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

// ------------------------------------------------------------------ configuration

export function mcpIssuer(env: NodeJS.ProcessEnv = process.env): string {
    return (env.BETTER_AUTH_URL || "http://localhost:4000").trim().replace(/\/+$/, "");
}

/** Where the web app's pages live (first APP_URL entry, like every link the server writes), overridable with MCP_OAUTH_APP_URL. */
export function mcpAppUrl(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = (env.MCP_OAUTH_APP_URL ?? "").trim().replace(/\/+$/, "");
    if (explicit) return explicit;
    return (splitList(env.APP_URL)[0] ?? "http://localhost:3000").replace(/\/+$/, "");
}

export function mcpLoginPage(env: NodeJS.ProcessEnv = process.env): string {
    return `${mcpAppUrl(env)}/oauth/authorize`;
}

export function mcpConsentPage(env: NodeJS.ProcessEnv = process.env): string {
    return `${mcpAppUrl(env)}/oauth/consent`;
}

/**
 * The URL of the MCP server's own endpoint (what the access token is for): the `resource` of the protected-resource document.
 * MCP_RESOURCE_URL, else the first MCP_RESOURCE_URLS entry, else the issuer.
 */
export function mcpResourceUrl(env: NodeJS.ProcessEnv = process.env): string {
    const single = (env.MCP_RESOURCE_URL ?? "").trim().replace(/\/+$/, "");
    return single || splitList(env.MCP_RESOURCE_URLS)[0]?.replace(/\/+$/, "") || mcpIssuer(env);
}

// ------------------------------------------------------------------ RFC 8707 resource indicators

const MAX_RESOURCE_VALUES = 5;
const MAX_RESOURCE_LENGTH = 512;

/**
 * A `resource` value in one comparable form: an absolute http(s) URL with no fragment and no credentials, lower-case scheme and host (the
 * URL parser does that and drops a default port), query kept, trailing slash dropped. Null when it is not such a URL.
 */
export function normalizeResource(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const raw = value.trim();
    if (!raw || raw.length > MAX_RESOURCE_LENGTH || raw.includes("#")) return null;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || !url.hostname) return null;
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

/**
 * The resource values the API accepts, normalised, or null when none is configured (then `resource` is not checked at all: refusing
 * every value would break the connectors of a deployment that has not set the variable). From MCP_RESOURCE_URLS (comma list), else
 * MCP_RESOURCE_URL. The MCP spec lets a client send the bare origin or the `/mcp` endpoint URL, and ChatGPT sends exactly the metadata
 * value, so for every entry with no path or a `/mcp` path both forms are accepted.
 */
export function mcpAllowedResources(env: NodeJS.ProcessEnv = process.env): Set<string> | null {
    const entries = splitList(env.MCP_RESOURCE_URLS);
    if (entries.length === 0 && (env.MCP_RESOURCE_URL ?? "").trim()) entries.push(env.MCP_RESOURCE_URL as string);
    const out = new Set<string>();
    for (const entry of entries) {
        const n = normalizeResource(entry);
        if (!n) continue;
        out.add(n);
        const url = new URL(n);
        if ((url.pathname === "/" || url.pathname === "") && !url.search) out.add(`${url.protocol}//${url.host}/mcp`);
        if (url.pathname === "/mcp" && !url.search) out.add(`${url.protocol}//${url.host}`);
    }
    return out.size > 0 ? out : null;
}

export type ResourceCheck = { ok: true; resource: string | null } | { ok: false; description: string };

/**
 * Checks the `resource` parameter(s) of an authorize or token request (RFC 8707). Absent: accepted. Present but not on the allow-list (or
 * not a valid absolute URI): refused as `invalid_target`. Accepted: `resource` is the normalised value to bind to the token, null when
 * there is nothing to bind (none sent, or no allow-list configured).
 */
export function checkResources(values: readonly string[], env: NodeJS.ProcessEnv = process.env): ResourceCheck {
    if (values.length === 0) return { ok: true, resource: null };
    const bad = (description: string): ResourceCheck => ({ ok: false, description });
    if (values.length > MAX_RESOURCE_VALUES) return bad("Too many resource parameters.");
    const normalised = values.map(normalizeResource);
    if (normalised.some((n) => n === null)) return bad("resource must be an absolute URI without a fragment.");
    const allowed = mcpAllowedResources(env);
    if (!allowed) return { ok: true, resource: null };
    if (!normalised.every((n) => allowed.has(n as string))) return bad("The requested resource is not served by this authorization server.");
    return { ok: true, resource: normalised[0] };
}

/** True when a token bound to `stored` may be used: nothing bound, nothing configured, or the bound value is (still) on the allow-list. */
export function isBoundResourceAllowed(stored: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
    const allowed = mcpAllowedResources(env);
    if (!allowed || stored === null || stored === undefined || stored === "") return true;
    const n = normalizeResource(stored);
    return n !== null && allowed.has(n);
}

export interface TokenRequestFields { grantType: string; refreshToken: string | null; resources: string[] }

/** The fields the token guards need from a token request body: urlencoded (kept as the raw string by routes/auth) or JSON. */
export function parseTokenRequest(body: unknown): TokenRequestFields {
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    if (typeof body === "string") {
        const params = new URLSearchParams(body);
        return { grantType: params.get("grant_type") ?? "", refreshToken: params.get("refresh_token"), resources: params.getAll("resource") };
    }
    if (body && typeof body === "object" && !Array.isArray(body)) {
        const o = body as Record<string, unknown>;
        const r = o.resource;
        const resources = Array.isArray(r) ? r.map((v) => (typeof v === "string" ? v : "\u0000")) : typeof r === "string" ? [r] : r === undefined || r === null ? [] : ["\u0000"];
        return { grantType: str(o.grant_type), refreshToken: str(o.refresh_token) || null, resources };
    }
    return { grantType: "", refreshToken: null, resources: [] };
}

/** MariaDB/MySQL "unknown column" (the column from migration 203 is not there yet). */
export function isMissingColumnError(err: any): boolean {
    return err?.errno === 1054 || err?.code === "ER_BAD_FIELD_ERROR";
}

// ------------------------------------------------------------------ rate limits (per IP and path, on top of the global limiter)

export interface McpRateLimits { registerPerMinute: number; registerPerHour: number; tokenPerMinute: number }

/** MCP_RATE_REGISTER_PER_MINUTE (10), MCP_RATE_REGISTER_PER_HOUR (60), MCP_RATE_TOKEN_PER_MINUTE (60). Invalid or zero values fall back to the default. */
export function mcpRateLimits(env: NodeJS.ProcessEnv = process.env): McpRateLimits {
    return {
        registerPerMinute: positiveInt(env.MCP_RATE_REGISTER_PER_MINUTE, 10),
        registerPerHour: positiveInt(env.MCP_RATE_REGISTER_PER_HOUR, 60),
        tokenPerMinute: positiveInt(env.MCP_RATE_TOKEN_PER_MINUTE, 60),
    };
}

// ------------------------------------------------------------------ trusted client ranges (Claude's egress)

/** Anthropic's published outbound range: every Claude user's register/token/refresh call reaches us from here, so a per-IP limit would be shared by all of them. */
export const DEFAULT_MCP_TRUSTED_CIDRS = ["160.79.104.0/21"];
/** Narrowest prefix length accepted in MCP_TRUSTED_CLIENT_CIDRS: a typo such as 0.0.0.0/0 must not switch the stricter limits off for the whole internet. */
const MIN_TRUSTED_PREFIX = 8;

export interface Ipv4Range { base: number; mask: number }

/** "1.2.3.4" or "::ffff:1.2.3.4" as an unsigned 32-bit number; null for anything else (IPv6, malformed, octet over 255). */
export function parseIpv4(ip: string | null | undefined): number | null {
    const text = String(ip ?? "").trim().replace(/^::ffff:/i, "");
    const parts = text.split(".");
    if (parts.length !== 4) return null;
    let value = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const octet = Number(part);
        if (octet > 255) return null;
        value = value * 256 + octet;
    }
    return value;
}

/** "160.79.104.0/21" (or a bare address, meaning /32) as a range; null when malformed or wider than /8. */
export function parseCidr(entry: string): Ipv4Range | null {
    const [addr, prefixText, ...rest] = entry.trim().split("/");
    if (rest.length > 0) return null;
    const ip = parseIpv4(addr);
    if (ip === null) return null;
    let prefix = 32;
    if (prefixText !== undefined) {
        if (!/^\d{1,2}$/.test(prefixText)) return null;
        prefix = Number(prefixText);
    }
    if (prefix < MIN_TRUSTED_PREFIX || prefix > 32) return null;
    const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
    return { base: (ip & mask) >>> 0, mask };
}

/** MCP_TRUSTED_CLIENT_CIDRS (comma list, default the Anthropic range; "none" turns it off). Malformed entries are ignored. */
export function mcpTrustedRanges(env: NodeJS.ProcessEnv = process.env): Ipv4Range[] {
    const raw = env.MCP_TRUSTED_CLIENT_CIDRS;
    if (raw !== undefined && /^\s*(none|off)\s*$/i.test(raw)) return [];
    const listed = splitList(raw);
    return (listed.length > 0 ? listed : DEFAULT_MCP_TRUSTED_CIDRS).map(parseCidr).filter((r): r is Ipv4Range => r !== null);
}

export function isTrustedClientIp(ip: string | null | undefined, ranges: Ipv4Range[]): boolean {
    const value = parseIpv4(ip);
    return value !== null && ranges.some((r) => ((value & r.mask) >>> 0) === r.base);
}

/** MCP_RATE_TRUSTED_MULTIPLIER (default 50): how many times the per-IP register/token ceilings a trusted range gets, in its own buckets. */
export function mcpTrustedMultiplier(env: NodeJS.ProcessEnv = process.env): number {
    return positiveInt(env.MCP_RATE_TRUSTED_MULTIPLIER, 50);
}

export function mcpCorsOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
    const listed = splitList(env.MCP_OAUTH_CORS_ORIGINS).map((o) => o.replace(/\/+$/, "").toLowerCase());
    return listed.length > 0 ? listed : DEFAULT_MCP_CORS_ORIGINS;
}

export function mcpRedirectAllowList(env: NodeJS.ProcessEnv = process.env): string[] {
    const listed = splitList(env.MCP_OAUTH_REDIRECT_URIS);
    return listed.length > 0 ? listed : DEFAULT_MCP_REDIRECT_URIS;
}

/** The options handed to Better Auth's mcp plugin as `oidcConfig`. */
export function mcpOidcConfig(env: NodeJS.ProcessEnv = process.env) {
    return {
        // the plugin takes its own loginPage option; the type of oidcConfig requires it as well
        loginPage: mcpLoginPage(env),
        consentPage: mcpConsentPage(env),
        // OAuth 2.1 / MCP: every authorization request carries a PKCE challenge (S256 only; "plain" stays off).
        requirePKCE: true,
        allowPlainCodeChallengeMethod: false,
        // A client that asks for no scope gets all of them, offline_access included (the refresh token), so a connection survives the 1 hour access token.
        defaultScope: MCP_DEFAULT_SCOPE,
        // added to the plugin's own openid, profile, email and offline_access: the plugin refuses an authorize request that names any scope not listed (invalid_scope)
        scopes: [...MCP_PLUTOMIS_SCOPES],
        codeExpiresIn: CODE_TTL_SECONDS,
        accessTokenExpiresIn: positiveInt(env.MCP_OAUTH_ACCESS_TTL_SECONDS, DEFAULT_ACCESS_TTL_SECONDS),
        refreshTokenExpiresIn: positiveInt(env.MCP_OAUTH_REFRESH_TTL_SECONDS, DEFAULT_REFRESH_TTL_SECONDS),
    };
}

// ------------------------------------------------------------------ discovery documents

/** RFC 8414 document. Built here (not by the plugin) so it only advertises what the server really serves (no jwks_uri / userinfo_endpoint). */
export function buildAuthorizationServerMetadata(env: NodeJS.ProcessEnv = process.env) {
    const issuer = mcpIssuer(env);
    const base = `${issuer}/api/auth`;
    return {
        issuer,
        authorization_endpoint: `${base}/mcp/authorize`,
        token_endpoint: `${base}/mcp/token`,
        registration_endpoint: `${base}/mcp/register`,
        scopes_supported: [...MCP_SCOPES],
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
        code_challenge_methods_supported: ["S256"],
        subject_types_supported: ["public"],
    };
}

/** RFC 9728 document for the API origin. The MCP server serves its own copy at its own URL, pointing authorization_servers at the issuer. */
export function buildProtectedResourceMetadata(env: NodeJS.ProcessEnv = process.env) {
    return {
        resource: mcpResourceUrl(env),
        authorization_servers: [mcpIssuer(env)],
        scopes_supported: [...MCP_SCOPES],
        bearer_methods_supported: ["header"],
    };
}

// ------------------------------------------------------------------ redirect URIs and dynamic client registration

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True when `uri` may be registered as a redirect URI: one of the allow-list entries (exact, or a one segment `*` prefix), or an
 * http loopback address on any port and path (Claude Code and other desktop tools, RFC 8252) unless MCP_OAUTH_ALLOW_LOOPBACK=false.
 * Never: credentials in the URL, a fragment, a comma (Better Auth stores the list comma separated), or a non-http(s) scheme.
 */
export function isAllowedRedirectUri(uri: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
    if (typeof uri !== "string" || uri.length === 0 || uri.length > 500 || uri.includes(",") || uri.includes("#")) return false;
    let url: URL;
    try {
        url = new URL(uri);
    } catch {
        return false;
    }
    if (url.username || url.password) return false;
    if (url.protocol === "http:") {
        const allowLoopback = (env.MCP_OAUTH_ALLOW_LOOPBACK ?? "true").trim().toLowerCase() !== "false";
        return allowLoopback && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
    }
    if (url.protocol !== "https:") return false;
    for (const entry of mcpRedirectAllowList(env)) {
        if (entry.endsWith("*")) {
            const prefix = entry.slice(0, -1);
            if (uri.startsWith(prefix) && /^[A-Za-z0-9._~-]+$/.test(uri.slice(prefix.length))) return true;
        } else if (uri === entry) {
            return true;
        }
    }
    return false;
}

export type RegistrationResult =
    | { ok: true; body: Record<string, unknown> }
    | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string };

const ALLOWED_GRANTS = new Set(["authorization_code", "refresh_token"]);
const ALLOWED_AUTH_METHODS = new Set(["none", "client_secret_basic", "client_secret_post"]);
export const MAX_REGISTRATION_BYTES = 16 * 1024;

/** RFC 7591 request, checked before Better Auth's open registration endpoint sees it. Returns a cleaned copy of the body. */
export function validateRegistration(input: unknown, env: NodeJS.ProcessEnv = process.env): RegistrationResult {
    const bad = (error: "invalid_redirect_uri" | "invalid_client_metadata", description: string): RegistrationResult => ({ ok: false, error, description });
    if (!input || typeof input !== "object" || Array.isArray(input)) return bad("invalid_client_metadata", "The request body must be a JSON object.");
    let size = 0;
    try {
        size = JSON.stringify(input).length;
    } catch {
        return bad("invalid_client_metadata", "The request body is not valid JSON.");
    }
    if (size > MAX_REGISTRATION_BYTES) return bad("invalid_client_metadata", "The registration request is too large.");
    const body = { ...(input as Record<string, unknown>) };

    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5) return bad("invalid_redirect_uri", "redirect_uris must list between 1 and 5 URIs.");
    for (const uri of uris) {
        if (!isAllowedRedirectUri(uri, env)) return bad("invalid_redirect_uri", `redirect URI not allowed: ${String(uri).slice(0, 200)}`);
    }

    if (body.grant_types !== undefined) {
        const grants = body.grant_types;
        if (!Array.isArray(grants) || grants.length === 0 || !grants.every((g) => typeof g === "string" && ALLOWED_GRANTS.has(g)) || !grants.includes("authorization_code")) {
            return bad("invalid_client_metadata", "grant_types may only be authorization_code and refresh_token, and must include authorization_code.");
        }
    }
    if (body.response_types !== undefined) {
        const types = body.response_types;
        if (!Array.isArray(types) || types.length === 0 || !types.every((t) => t === "code")) return bad("invalid_client_metadata", "response_types may only be code.");
    }
    if (body.token_endpoint_auth_method !== undefined && !(typeof body.token_endpoint_auth_method === "string" && ALLOWED_AUTH_METHODS.has(body.token_endpoint_auth_method))) {
        return bad("invalid_client_metadata", "token_endpoint_auth_method must be none, client_secret_basic or client_secret_post.");
    }

    // client_name is shown on the consent page and is free text from an anonymous caller: bounded, no control characters.
    const rawName = typeof body.client_name === "string" ? body.client_name : "";
    // eslint-disable-next-line no-control-regex
    const name = rawName.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
    body.client_name = name || "MCP client";

    // the logo is only stored (never fetched by the server); keep it only as a plain https URL
    if (body.logo_uri !== undefined) {
        const logo = typeof body.logo_uri === "string" ? body.logo_uri : "";
        if (!/^https:\/\/[^\s]{1,480}$/.test(logo)) delete body.logo_uri;
    }
    return { ok: true, body };
}

// ------------------------------------------------------------------ guards in front of the plugin's endpoints

export const AUTH_BASE = "/api/auth";
export const MCP_AUTHORIZE_PATH = "/api/auth/mcp/authorize";
export const MCP_REGISTER_PATH = "/api/auth/mcp/register";
export const MCP_TOKEN_PATH = "/api/auth/mcp/token";
export const MCP_CONSENT_PATH = "/api/auth/oauth2/consent";
/** Better Auth mounts this one over HTTP and it returns the whole token row, refresh token included: an access token must not be able to fetch its own refresh token. */
export const MCP_GET_SESSION_PATH = "/api/auth/mcp/get-session";

/**
 * The plugin only asks for consent when the request says prompt=consent, and clients (Claude, ChatGPT) do not. Registration is open, so
 * without this a logged-in customer who opened a crafted link would hand a code to any registered redirect URI without a click.
 * The authorize request is therefore always rewritten to prompt=consent.
 */
export function withForcedConsent(url: URL): URL {
    const next = new URL(url.toString());
    next.searchParams.set("prompt", "consent");
    return next;
}

/**
 * Two small fixes to the `scope` of an authorize request, applied before the plugin sees it (a request with no `scope` is left alone: the plugin
 * then uses defaultScope, which is everything):
 * - a blank `scope=` is dropped. The plugin would read it as "no scopes at all" instead of "the default", and the token would reach nothing.
 * - a request for a Plutomis scope without `offline_access` gets `offline_access` added. Clients that take their scope from our
 *   WWW-Authenticate or protected-resource document ask for plutomis:read and plutomis:write only, and without offline_access the plugin issues no
 *   refresh token, so the connection would die after an hour. A refresh token never widens access: a refresh copies the scopes of the token it renews.
 * More than one `scope` parameter is not touched (the plugin's own handling applies, and still validates every scope).
 */
export function withScopeDefaults(url: URL): URL {
    const values = url.searchParams.getAll("scope");
    if (values.length !== 1) return url;
    const next = new URL(url.toString());
    const asked = parseScopes(values[0]);
    if (asked.length === 0) {
        next.searchParams.delete("scope");
    } else if (asked.some((s) => (MCP_PLUTOMIS_SCOPES as readonly string[]).includes(s)) && !asked.includes("offline_access")) {
        next.searchParams.set("scope", [...asked, "offline_access"].join(" "));
    }
    return next;
}

// ------------------------------------------------------------------ token endpoint answers (RFC 6749 section 5)

/** Token error codes that RFC 6749 section 5.2 (and RFC 8707 for invalid_target) answers with HTTP 400. invalid_client is the only 401 and is left as the plugin sent it. */
const TOKEN_ERROR_STATUS_400 = new Set(["invalid_request", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope", "invalid_target"]);

/** The OAuth `error` code of a JSON error body, or null when the body is not a JSON object with a string `error`. */
export function oauthErrorCode(bodyText: string | null | undefined): string | null {
    if (!bodyText) return null;
    try {
        const parsed = JSON.parse(bodyText);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.error === "string" ? parsed.error : null;
    } catch {
        return null;
    }
}

/**
 * The HTTP status for a token endpoint answer. Better Auth's mcp plugin answers most token errors (an unknown or reused code, a bad refresh token,
 * a wrong PKCE verifier) with 401; RFC 6749 section 5.2 makes those 400. Only a 4xx whose body is a JSON object with one of the codes above is
 * changed; the body is never touched. Success, invalid_client (stays 401), a 5xx and any other shape keep the status the plugin gave.
 */
export function tokenResponseStatus(status: number, bodyText: string | null | undefined): number {
    if (status < 400 || status >= 500) return status;
    const code = oauthErrorCode(bodyText);
    return code !== null && TOKEN_ERROR_STATUS_400.has(code) ? 400 : status;
}

/** Removes one cookie from a Cookie header value; returns the rest (or undefined when nothing is left). */
export function stripCookie(header: string | undefined, name: string): string | undefined {
    if (!header) return header;
    const kept = header.split(";").map((p) => p.trim()).filter((p) => p && !p.toLowerCase().startsWith(`${name.toLowerCase()}=`));
    return kept.length > 0 ? kept.join("; ") : undefined;
}

/** The plugin's after-sign-in hook (keyed on this cookie) would answer a sign-in POST with a redirect; our web app navigates to authorize itself. */
export const OIDC_LOGIN_PROMPT_COOKIE = "oidc_login_prompt";

// ------------------------------------------------------------------ what an MCP token may not reach

/** Plain string prefixes: "/api/v1/admin" also catches "/api/v1/admin-tools" on purpose. */
const MCP_DENIED_PREFIXES = ["/api/v1/admin", "/api/v1/impersonation"];

/**
 * Whole route trees an assistant token may never reach, with any method. Matched on whole path segments, so "/api/v1/ai" does not
 * catch "/api/v1/ai-credits". Grouped by why they are closed.
 */
const MCP_DENIED_TREES = [
    // money, plans and account ownership
    "/api/v1/billing", "/api/v1/appsumo", "/api/v1/ai-credits/purchases", "/api/v1/orgs", "/api/v1/org-members", "/api/v1/invitations",
    // credentials, connected mailboxes, calendars, devices and the browser extension
    "/api/v1/email-accounts", "/api/v1/email-replies", "/api/v1/inbox-email", "/api/v1/calendar", "/api/v1/meeting-notes", "/api/v1/extension",
    "/api/v1/linkedin-connect", "/api/v1/linkedin-accounts/connect-invites", "/api/v1/linkedin-accounts/connect-result", "/api/v1/linkedin-accounts/reconnect-link",
    "/api/v1/brand", "/api/v1/storage", "/api/v1/files", "/api/v1/users", "/api/v1/webhooks", "/api/v1/unipile", "/api/v1/linkedin",
    // everything that sends or acts on LinkedIn or email, or runs a job
    "/api/v1/automation", "/api/v1/actions", "/api/v1/bot", "/api/v1/agent", "/api/v1/copilot", "/api/v1/booking", "/api/v1/ml", "/api/v1/messages",
    "/api/v1/feed/run-automation", "/api/v1/chats/message", "/api/v1/chats/simulate-message", "/api/v1/chats/refresh-ids",
    "/api/v1/posts/comment", "/api/v1/posts/react-to-post", "/api/v1/posts/cancel", "/api/v1/posts/update", "/api/v1/posts/auto-import-engagers",
    "/api/v1/leads/send-connection", "/api/v1/leads/send-followup", "/api/v1/leads/send-inmail", "/api/v1/leads/endorse", "/api/v1/leads/view-profile",
    "/api/v1/leads/withdraw", "/api/v1/leads/accept-invitation", "/api/v1/leads/connect", "/api/v1/leads/check-connection", "/api/v1/leads/bulk-action",
    "/api/v1/leads/bulk-delete", "/api/v1/leads/delete-selected", "/api/v1/leads/import-connections", "/api/v1/leads/import-invitations",
    "/api/v1/leads/import-group-members", "/api/v1/leads/import-post-engagers", "/api/v1/leads/auto-import", "/api/v1/leads/auto-import-url",
    "/api/v1/leads/reset-import-status", "/api/v1/leads/csv-import", "/api/v1/leads/import-csv", "/api/v1/leads/analyze-batch", "/api/v1/leads/score-batch",
    "/api/v1/leads/analyze-profile", "/api/v1/lead-sheets/icp-suggestion",
    "/api/v1/follow-ups/reviews/:id/approve", "/api/v1/follow-ups/reviews/:id/fallback", "/api/v1/follow-ups/reviews/:id/skip",
    "/api/v1/funnels/:id/run", "/api/v1/funnels/import", "/api/v1/crm/backfill/start", "/api/v1/crm/merge", "/api/v1/crm/people/bulk-owner",
    "/api/v1/lead-sheets/:id/daily-leads/run",
];

/** The AI endpoints spend the customer's credits, so "/api/v1/ai" (and only that tree, not "/api/v1/ai-credits") is closed. */
const MCP_DENIED_EXACT_TREES = ["/api/v1/ai", "/api/v1/ai-tasks"];

/** Trees where an assistant may read but never change anything (GET, HEAD and OPTIONS only). */
const MCP_READ_ONLY_TREES = ["/api/v1/workspaces", "/api/v1/linkedin-accounts"];

/** A path segment that marks a bulk export or a simulated event, wherever it sits in the path. */
const MCP_DENIED_SEGMENT = /^(export|csv|outreach-export|simulate-.*|.+-export)$/;

/** Read-only paths inside a closed tree that stay open: the seat/plan status the assistant shows (the MCP strips the Stripe ids). */
const MCP_READ_EXCEPTIONS = ["/api/v1/billing/seats/status"];

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True when `path` is `tree` or sits under it, comparing whole segments. A `:param` segment in a rule matches any one segment. */
function underTree(path: string, tree: string): boolean {
    const p = path.split("/").filter(Boolean);
    const t = tree.split("/").filter(Boolean);
    if (p.length < t.length) return false;
    return t.every((seg, i) => (seg.startsWith(":") ? p[i].length > 0 : seg === p[i]));
}

/**
 * True for requests a connected AI assistant must never make. This is a deny-list: it fails open for a route nobody listed, so
 * a new route that sends, spends or exposes something must be added here. What it closes:
 * - the admin API and view-as-user;
 * - any DELETE, on every route;
 * - billing, plans, members, ownership, credentials, connected mailboxes, calendars, devices and the browser extension;
 * - everything that sends a message or connection request, acts on LinkedIn, spends AI credits or starts a job;
 * - exports, and any change under /workspaces, /linkedin-accounts and /me (only GET /me is open).
 * Both the raw and the decoded path are compared (the router decodes %xx), and the matched route pattern when there is one.
 */
export function isMcpDeniedRequest(req: { url?: string; routeUrl?: string; method: string }): boolean {
    const method = String(req.method || "").toUpperCase();
    const safe = SAFE_METHODS.has(method);
    const candidates = [req.url, req.routeUrl].flatMap((u) => {
        if (typeof u !== "string" || !u) return [];
        const raw = u.split("?")[0].toLowerCase().replace(/\/{2,}/g, "/");
        return [raw, normalizeUrlPath(u)];
    });
    if (method === "DELETE") return true;
    // a route opened on purpose inside a closed tree (MCP_DENY_EXCEPTIONS): only its exact method and resolved pattern
    if (typeof req.routeUrl === "string" && req.routeUrl && MCP_DENY_EXCEPTION_KEYS.has(routeKey(method === "HEAD" ? "GET" : method, req.routeUrl))) return false;
    return candidates.some((p) => {
        if (MCP_DENIED_PREFIXES.some((prefix) => p.startsWith(prefix))) return true;
        if (MCP_DENIED_TREES.some((tree) => underTree(p, tree.toLowerCase())) && !(safe && MCP_READ_EXCEPTIONS.includes(p))) return true;
        if (MCP_DENIED_EXACT_TREES.some((tree) => underTree(p, tree))) return true;
        if (!safe && MCP_READ_ONLY_TREES.some((tree) => underTree(p, tree))) return true;
        // /me holds the profile, password, push devices and account deletion: only reading the profile itself is open
        if (underTree(p, "/api/v1/me") && !(safe && p.replace(/\/+$/, "") === "/api/v1/me")) return true;
        return p.split("/").some((seg) => MCP_DENIED_SEGMENT.test(seg));
    });
}

/**
 * The ONLY routes an MCP access token may call: exactly what the Plutomis MCP server uses (method + the route pattern as declared in Fastify).
 * Anything else is refused, including every route added in the future, until it is listed here on purpose. Several reads are POSTs because the
 * backend route is a POST that only reads (funnel, chats/messages, posts/scheduled and the CRM list endpoints).
 */
export const MCP_ALLOWED_ROUTES: readonly string[] = [
    // account and workspace
    "GET /api/v1/me", "GET /api/v1/workspaces", "POST /api/v1/workspace/members/list", "GET /api/v1/search",
    "GET /api/v1/linkedin-accounts", "GET /api/v1/linkedin-accounts/:id", "GET /api/v1/dashboard/capacity", "GET /api/v1/dashboard/attention",
    // campaigns and analytics
    "GET /api/v1/campaigns", "GET /api/v1/campaigns/overview", "GET /api/v1/campaigns/:id", "GET /api/v1/campaigns/:id/stuck",
    "PUT /api/v1/campaigns/:id", "POST /api/v1/campaigns/:id/import-leads", "POST /api/v1/funnel", "POST /api/v1/analytics/dashboard",
    // leads and lists
    "GET /api/v1/leads", "GET /api/v1/leads/:id", "PATCH /api/v1/leads/:id", "POST /api/v1/leads/import",
    "GET /api/v1/lead-sheets", "GET /api/v1/lead-sheets/:id", "GET /api/v1/lists/summary",
    // inbox, posts, feed, templates, follow-ups, tasks
    "GET /api/v1/inbox/conversations", "POST /api/v1/chats/messages", "POST /api/v1/posts/scheduled", "POST /api/v1/posts/schedule", "POST /api/v1/trends/generated/list",
    "GET /api/v1/feed-automation-settings", "GET /api/v1/feed-automation-status", "GET /api/v1/feed-automation-activity",
    "GET /api/v1/message-templates", "GET /api/v1/message-templates/:id", "GET /api/v1/message-templates/:id/performance", "POST /api/v1/message-templates",
    "GET /api/v1/follow-ups/reviews", "GET /api/v1/follow-ups/reviews/count", "GET /api/v1/tasks", "GET /api/v1/tasks/:id", "POST /api/v1/tasks",
    // CRM
    "POST /api/v1/crm/people/list", "GET /api/v1/crm/people/:id", "GET /api/v1/crm/people/:id/timeline", "GET /api/v1/crm/tags", "GET /api/v1/crm/pipelines",
    "POST /api/v1/crm/deals/list", "POST /api/v1/crm/people/bulk-tag",
    // plan and usage (read only)
    "GET /api/v1/billing/seats/status", "GET /api/v1/ai-credits/summary",
    // replies in existing conversations (LinkedIn chat and email thread) and the email send status; new conversations, connection requests and InMail stay closed
    "POST /api/v1/chats/message", "GET /api/v1/inbox/email/threads", "GET /api/v1/inbox/email/threads/:id", "POST /api/v1/inbox/email/threads/:id/reply",
    "GET /api/v1/inbox/email/outbox/:id",
    // post images (JSON upload into the post-attachments bucket)
    "POST /api/v1/posts/images",
    // docs: read, create, and edit through a suggestion that is accepted (the doc keeps the version from before it)
    "GET /api/v1/docs/tree", "GET /api/v1/docs/:id", "GET /api/v1/docs/:id/export", "POST /api/v1/docs", "POST /api/v1/docs/:id/suggestions",
    "POST /api/v1/docs/:id/suggestions/:suggestionId/accept",
    // meeting notes and their proposed next actions
    "GET /api/v1/meeting-notes/notes", "GET /api/v1/meeting-notes/notes/:id", "GET /api/v1/meeting-notes/notes/:id/actions",
    "POST /api/v1/meeting-notes/notes/:id/actions/:actionId/approve",
    // meetings and calendar (read only)
    "GET /api/v1/booking/bookings", "GET /api/v1/booking/bookings/:id", "GET /api/v1/calendar/external-events",
    // files (read only), canvases (read only), team chat, playbook approvals (read only)
    "GET /api/v1/files", "GET /api/v1/files/:id/text", "GET /api/v1/canvases", "GET /api/v1/canvases/:id",
    "GET /api/v1/comms/conversations", "GET /api/v1/comms/conversations/:id/messages", "POST /api/v1/comms/conversations/:id/messages",
    "GET /api/v1/playbooks/overview", "GET /api/v1/playbooks/approvals",
    // CRM companies and deals
    "POST /api/v1/crm/companies/list", "GET /api/v1/crm/companies/:id", "GET /api/v1/crm/deals/:id", "PATCH /api/v1/crm/people/:id",
    "PATCH /api/v1/crm/companies/:id", "POST /api/v1/crm/deals", "PATCH /api/v1/crm/deals/:id", "POST /api/v1/crm/deals/:id/move",
];

/** "get /api/v1/leads/:LeadId/" -> "GET /api/v1/leads/:p": method upper-cased, path lower-cased, every `:param` segment one placeholder. */
function routeKey(method: string, pattern: string): string {
    const path = normalizeUrlPath(pattern).split("/").map((seg) => (seg.startsWith(":") ? ":p" : seg)).join("/");
    return `${method.toUpperCase()} ${path}`;
}
const MCP_ALLOWED_KEYS = new Set(MCP_ALLOWED_ROUTES.map((r) => routeKey(r.slice(0, r.indexOf(" ")), r.slice(r.indexOf(" ") + 1))));

/**
 * Allow-listed routes that sit inside a tree or path segment the deny-list closes, opened one by one on purpose. They are matched only on the
 * method and the route pattern the router resolved (never on the raw URL), so every other route in those trees stays closed. Checked below to be
 * on the allow-list, so an exception cannot open a route the allow-list does not admit.
 */
export const MCP_DENY_EXCEPTIONS: readonly string[] = [
    "POST /api/v1/chats/message",
    "GET /api/v1/docs/:id/export",
    "GET /api/v1/meeting-notes/notes", "GET /api/v1/meeting-notes/notes/:id", "GET /api/v1/meeting-notes/notes/:id/actions",
    "POST /api/v1/meeting-notes/notes/:id/actions/:actionId/approve",
    "GET /api/v1/booking/bookings", "GET /api/v1/booking/bookings/:id", "GET /api/v1/calendar/external-events",
    "GET /api/v1/files", "GET /api/v1/files/:id/text",
];
const MCP_DENY_EXCEPTION_KEYS = new Set(MCP_DENY_EXCEPTIONS.map((r) => routeKey(r.slice(0, r.indexOf(" ")), r.slice(r.indexOf(" ") + 1))));
for (const key of MCP_DENY_EXCEPTION_KEYS) {
    if (!MCP_ALLOWED_KEYS.has(key)) throw new Error(`MCP_DENY_EXCEPTIONS lists a route that is not on MCP_ALLOWED_ROUTES: ${key}`);
}

/**
 * True when an MCP token may call this route. It looks only at the route pattern the router resolved (`request.routeOptions.url`), never at
 * the raw URL, so an encoded or oddly written path cannot be read as a different route. No resolved route (a 404) is refused. HEAD is a GET.
 */
export function isMcpAllowedRequest(req: { method: string; routeUrl?: string }): boolean {
    if (typeof req.routeUrl !== "string" || !req.routeUrl) return false;
    const method = String(req.method || "").toUpperCase();
    return MCP_ALLOWED_KEYS.has(routeKey(method === "HEAD" ? "GET" : method, req.routeUrl));
}

/**
 * The routes of MCP_ALLOWED_ROUTES that change data and so need `plutomis:write`. Every other allow-listed route (including the POST endpoints that
 * only read: /funnel, /chats/messages, /posts/scheduled, /analytics/dashboard, /trends/generated/list, /workspace/members/list and the CRM list endpoints) needs
 * `plutomis:read`. Checked below, when the module loads, to be a subset of MCP_ALLOWED_ROUTES, so a write route cannot be listed here and forgotten there.
 */
export const MCP_WRITE_ROUTES: readonly string[] = [
    "PUT /api/v1/campaigns/:id", "POST /api/v1/campaigns/:id/import-leads", "PATCH /api/v1/leads/:id", "POST /api/v1/leads/import",
    "POST /api/v1/posts/schedule", "POST /api/v1/message-templates", "POST /api/v1/tasks", "POST /api/v1/crm/people/bulk-tag",
    "POST /api/v1/chats/message", "POST /api/v1/inbox/email/threads/:id/reply", "POST /api/v1/posts/images", "POST /api/v1/docs",
    "POST /api/v1/docs/:id/suggestions", "POST /api/v1/docs/:id/suggestions/:suggestionId/accept", "POST /api/v1/meeting-notes/notes/:id/actions/:actionId/approve",
    "POST /api/v1/comms/conversations/:id/messages", "PATCH /api/v1/crm/people/:id", "PATCH /api/v1/crm/companies/:id", "POST /api/v1/crm/deals",
    "PATCH /api/v1/crm/deals/:id", "POST /api/v1/crm/deals/:id/move",
];
const keyOfEntry = (entry: string) => routeKey(entry.slice(0, entry.indexOf(" ")), entry.slice(entry.indexOf(" ") + 1));
const MCP_WRITE_KEYS = new Set(MCP_WRITE_ROUTES.map(keyOfEntry));
for (const key of MCP_WRITE_KEYS) {
    if (!MCP_ALLOWED_KEYS.has(key)) throw new Error(`MCP_WRITE_ROUTES lists a route that is not on MCP_ALLOWED_ROUTES: ${key}`);
}

/**
 * The scope a token needs for this request: `plutomis:write` for the routes in MCP_WRITE_ROUTES, `plutomis:read` for every other allow-listed
 * route, null when the route is not on the allow-list (or none was resolved). Same matching as isMcpAllowedRequest: only the route pattern.
 */
export function mcpRequiredScope(method: string, routeUrl: unknown): McpPlutomisScope | null {
    if (typeof routeUrl !== "string" || !routeUrl) return null;
    const m = String(method || "").toUpperCase();
    const key = routeKey(m === "HEAD" ? "GET" : m, routeUrl);
    if (!MCP_ALLOWED_KEYS.has(key)) return null;
    return MCP_WRITE_KEYS.has(key) ? MCP_SCOPE_WRITE : MCP_SCOPE_READ;
}

/**
 * Whether the scopes a token holds cover `required`. `plutomis:write` implies read (a token that can change things can also see them);
 * `plutomis:read` alone never covers a write route; a token with neither (the OIDC scopes only, as issued before scopes existed) covers nothing.
 */
export function mcpScopeSatisfies(granted: readonly string[], required: McpPlutomisScope): boolean {
    if (granted.includes(MCP_SCOPE_WRITE)) return true;
    return required === MCP_SCOPE_READ && granted.includes(MCP_SCOPE_READ);
}

/** "write" (can change things, and read), "read", or "none" (no Plutomis scope: the token reaches nothing). */
export function mcpAccessLevel(scopes: readonly string[]): "write" | "read" | "none" {
    if (scopes.includes(MCP_SCOPE_WRITE)) return "write";
    return scopes.includes(MCP_SCOPE_READ) ? "read" : "none";
}

/** Plain-language text for the consent page (no jargon). Source of truth for the web app. */
export const MCP_SCOPE_TEXT = {
    read: "See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM",
    write: "Act for you when you confirm in the chat: reply to messages and emails, publish posts, edit docs, update campaigns, tasks and the CRM",
    identity: "Your name and email",
    offline: "Stay connected until you disconnect it",
} as const;

/** The lines the consent page lists for the requested scopes. The pure OIDC scopes collapse into one line, or none when only `openid` is asked. */
export function describeScopes(scopes: readonly string[]): { access: "write" | "read" | "none"; canChange: boolean; permissions: string[] } {
    const access = mcpAccessLevel(scopes);
    const permissions: string[] = [];
    if (access !== "none") permissions.push(MCP_SCOPE_TEXT.read);
    if (access === "write") permissions.push(MCP_SCOPE_TEXT.write);
    if (scopes.includes("profile") || scopes.includes("email")) permissions.push(MCP_SCOPE_TEXT.identity);
    if (scopes.includes("offline_access")) permissions.push(MCP_SCOPE_TEXT.offline);
    return { access, canChange: access === "write", permissions };
}

/** `Authorization: Bearer <token>` -> the token, else null. The scheme is case-insensitive (RFC 7235); the token must be one clean word. */
export function extractBearerToken(header: unknown): string | null {
    if (typeof header !== "string") return null;
    const m = /^Bearer[ \t]+([A-Za-z0-9._~+/=-]{8,512})$/i.exec(header.trim());
    return m ? m[1] : null;
}

/** Host of the first redirect URI: the person's real signal of where a code goes (the client name is free text from an anonymous caller). */
export function redirectHost(redirectUrls: unknown): string | null {
    const first = String(redirectUrls ?? "").split(",")[0];
    try {
        return new URL(first).host;
    } catch {
        return null;
    }
}

/** "openid profile" -> ["openid","profile"] */
export function parseScopes(scopes: unknown): string[] {
    return typeof scopes === "string" ? scopes.split(/\s+/).filter(Boolean) : [];
}

// ------------------------------------------------------------------ CORS

export type McpCorsKind = "metadata" | "oauth" | null;

/** Which cross-origin rule a path gets: discovery documents (GET, any origin), register and token (POST, the listed assistant origins), else none. */
export function mcpCorsKind(rawUrl: unknown): McpCorsKind {
    const path = normalizeUrlPath(rawUrl);
    if (path.startsWith("/.well-known/") || path.startsWith("/api/auth/.well-known/")) return "metadata";
    if (path === MCP_REGISTER_PATH || path === MCP_TOKEN_PATH) return "oauth";
    return null;
}
