/**
 * Generic OAuth2 refresh-token adapter: any provider that follows RFC 6749 section 6 (POST grant_type=refresh_token to a token
 * endpoint) needs no code, only configuration.
 *
 * Enable a provider with INTEGRATIONS_OAUTH2_PROVIDERS=<name>[,<name>] and set, with NAME the upper-cased provider (`-` becomes `_`):
 *   INTEGRATION_NAME_TOKEN_URL       required, https, a public address
 *   INTEGRATION_NAME_CLIENT_ID       required
 *   INTEGRATION_NAME_CLIENT_SECRET   required for confidential clients
 *   INTEGRATION_NAME_AUTH_STYLE      "body" (default: client id and secret in the form) or "basic" (HTTP Basic header)
 *   INTEGRATION_NAME_HEALTH_URL      optional: a cheap authenticated GET; 2xx healthy, 401/403 auth failed, 429/5xx degraded
 *   INTEGRATION_NAME_REVOKE_URL      optional: RFC 7009 revocation endpoint, used best effort when someone disconnects
 *   INTEGRATION_NAME_RATE_LIMITS     optional JSON {"provider":[{"name":"1s","windowMs":1000,"limit":10}],"account":[...]}
 *
 * Error mapping (what the hub does with each):
 *   `invalid_grant` (in a 4xx, or in a 200 body as some providers do)  GrantRevokedError    -> needs_reauth
 *   network failure, timeout, 429, 5xx, unreadable answer              TransientProviderError -> retried with back-off
 *   any other 4xx (invalid_client, unauthorized_client, bad url...)    AdapterConfigError   -> our configuration, the grant is untouched
 * No body, token or secret is ever put in an error message.
 */
import { AdapterConfigError, GrantRevokedError, TransientProviderError } from "./errors.js";
import { parseRetryAfterMs, publicHttp, type HttpFn } from "./http.js";
import { MAX_WINDOW_LIMIT, validateWindows } from "./adapter.js";
import type { HealthInput, HealthResult, IntegrationAdapter, ProviderRateLimits, RefreshInput, RefreshResult } from "./adapter.js";

export { validateWindows };

export interface OAuth2Config {
    tokenUrl: string;
    clientId: string;
    clientSecret?: string;
    authStyle?: "body" | "basic";
    healthUrl?: string;
    revokeUrl?: string;
}

type AdapterLog = { warn?: (...a: any[]) => void } | undefined;

export interface OAuth2AdapterOptions {
    provider: string;
    /** where to report a malformed INTEGRATION_<NAME>_RATE_LIMITS (the plugin passes the app logger) */
    log?: AdapterLog;
    /** Read at call time so a rotated secret needs no restart. Defaults to the INTEGRATION_<NAME>_* variables. */
    config?: () => OAuth2Config | null;
    rateLimits?: ProviderRateLimits;
    http?: HttpFn;
    refreshLeadSeconds?: number;
    timeoutMs?: number;
}

export const DEFAULT_RATE_LIMITS: ProviderRateLimits = {
    provider: [{ name: "1s", windowMs: 1000, limit: 20 }],
    account: [{ name: "1s", windowMs: 1000, limit: 5 }, { name: "1d", windowMs: 86_400_000, limit: 5000 }],
};

export const envName = (provider: string) => provider.toUpperCase().replace(/[^A-Z0-9]/g, "_");

function ratesFromEnv(provider: string, log?: AdapterLog): ProviderRateLimits {
    const name = `INTEGRATION_${envName(provider)}_RATE_LIMITS`;
    const raw = process.env[name];
    if (!raw) return DEFAULT_RATE_LIMITS;
    try {
        const parsed = JSON.parse(raw);
        const p = validateWindows(parsed?.provider ?? []);
        const a = validateWindows(parsed?.account ?? []);
        if (p && a && p.length + a.length > 0) return { provider: p, account: a };
    } catch { /* fall through to the safe default */ }
    // Say so instead of silently running with limits the operator did not ask for. Names the provider and the variable, never the value.
    log?.warn?.({ provider, env: name, maxLimit: MAX_WINDOW_LIMIT }, "[integrations] rate limits in the environment are malformed or above the cap; using the default limits");
    return DEFAULT_RATE_LIMITS;
}

function configFromEnv(provider: string): OAuth2Config | null {
    const n = envName(provider);
    const tokenUrl = process.env[`INTEGRATION_${n}_TOKEN_URL`];
    const clientId = process.env[`INTEGRATION_${n}_CLIENT_ID`];
    if (!tokenUrl || !clientId) return null;
    return {
        tokenUrl,
        clientId,
        clientSecret: process.env[`INTEGRATION_${n}_CLIENT_SECRET`] || undefined,
        authStyle: process.env[`INTEGRATION_${n}_AUTH_STYLE`] === "basic" ? "basic" : "body",
        healthUrl: process.env[`INTEGRATION_${n}_HEALTH_URL`] || undefined,
        revokeUrl: process.env[`INTEGRATION_${n}_REVOKE_URL`] || undefined,
    };
}

const parseJson = (s: string): any => { try { return JSON.parse(s); } catch { return null; } };
const asPositive = (v: unknown): number | null => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

export function createOAuth2Adapter(opts: OAuth2AdapterOptions): IntegrationAdapter {
    const http = opts.http ?? publicHttp;
    const timeoutMs = opts.timeoutMs ?? 15_000;
    const getConfig = () => (opts.config ? opts.config() : configFromEnv(opts.provider));
    const needConfig = (): OAuth2Config => {
        const cfg = getConfig();
        if (!cfg) throw new AdapterConfigError(`OAuth2 client for ${opts.provider} is not configured`);
        return cfg;
    };
    const authHeaders = (cfg: OAuth2Config): Record<string, string> =>
        cfg.authStyle === "basic" ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret ?? "")}`).toString("base64")}` } : {};

    return {
        provider: opts.provider,
        rateLimits: opts.rateLimits ?? ratesFromEnv(opts.provider, opts.log),
        refreshLeadSeconds: opts.refreshLeadSeconds,

        async refresh({ refreshToken, signal }: RefreshInput): Promise<RefreshResult> {
            const cfg = needConfig();
            const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken });
            if (cfg.authStyle !== "basic") {
                form.set("client_id", cfg.clientId);
                if (cfg.clientSecret) form.set("client_secret", cfg.clientSecret);
            }
            let res;
            try {
                res = await http({
                    url: cfg.tokenUrl, method: "POST", body: form.toString(), timeoutMs, signal,
                    headers: { "content-type": "application/x-www-form-urlencoded", ...authHeaders(cfg) },
                });
            } catch (err: any) {
                if (err?.name === "HttpRefusedError") throw new AdapterConfigError(`Token URL of ${opts.provider} is not allowed (${err.message})`);
                throw new TransientProviderError(`Could not reach the token endpoint (${String(err?.cause?.code ?? err?.code ?? err?.message ?? "network").slice(0, 60)})`);
            }
            const body = parseJson(res.body);
            const code = typeof body?.error === "string" ? body.error : "";
            if (code === "invalid_grant") throw new GrantRevokedError();
            if (res.status === 429) throw new TransientProviderError("Token endpoint answered 429", parseRetryAfterMs(res.headers["retry-after"]));
            if (res.status >= 500) throw new TransientProviderError(`Token endpoint answered ${res.status}`, parseRetryAfterMs(res.headers["retry-after"]));
            if (res.status >= 300 || code) throw new AdapterConfigError(`Token endpoint rejected the request (${res.status}${code ? ` ${code.slice(0, 40)}` : ""})`);
            if (!body || typeof body.access_token !== "string" || !body.access_token) throw new TransientProviderError("Token endpoint returned an unexpected answer");
            return {
                accessToken: body.access_token,
                expiresInSeconds: asPositive(body.expires_in) ?? 3600,
                refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined,
                refreshTokenExpiresInSeconds: asPositive(body.refresh_token_expires_in ?? body.refresh_expires_in),
                scopes: typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : undefined,
            };
        },

        async healthCheck({ connection, accessToken, signal }: HealthInput): Promise<HealthResult> {
            const cfg = getConfig();
            if (!accessToken) return { status: "unhealthy", message: "no access token", authFailed: true };
            if (!cfg?.healthUrl) {
                const exp = connection.accessTokenExpiresAt;
                return exp && exp.getTime() <= Date.now() ? { status: "degraded", message: "access token expired" } : { status: "healthy", message: "no health endpoint configured" };
            }
            try {
                const res = await http({ url: cfg.healthUrl, method: "GET", headers: { authorization: `Bearer ${accessToken}` }, timeoutMs, signal });
                if (res.status >= 200 && res.status < 300) return { status: "healthy" };
                if (res.status === 401 || res.status === 403) return { status: "unhealthy", message: `provider answered ${res.status}`, authFailed: true };
                if (res.status === 429 || res.status >= 500) return { status: "degraded", message: `provider answered ${res.status}` };
                return { status: "unhealthy", message: `provider answered ${res.status}` };
            } catch (err: any) {
                return { status: "degraded", message: `health call failed (${String(err?.code ?? err?.message ?? "network").slice(0, 60)})` };
            }
        },

        async revoke({ refreshToken, accessToken, signal }): Promise<boolean> {
            const cfg = getConfig();
            const token = refreshToken ?? accessToken;
            if (!cfg?.revokeUrl || !token) return false;
            const form = new URLSearchParams({ token, token_type_hint: refreshToken ? "refresh_token" : "access_token" });
            if (cfg.authStyle !== "basic") {
                form.set("client_id", cfg.clientId);
                if (cfg.clientSecret) form.set("client_secret", cfg.clientSecret);
            }
            try {
                const res = await http({ url: cfg.revokeUrl, method: "POST", body: form.toString(), timeoutMs, signal, headers: { "content-type": "application/x-www-form-urlencoded", ...authHeaders(cfg) } });
                return res.status >= 200 && res.status < 300;
            } catch { return false; }
        },
    };
}

/** Registers a generic adapter for every name in INTEGRATIONS_OAUTH2_PROVIDERS. Returns the names. Skips malformed names. */
export function oauth2ProviderNamesFromEnv(): string[] {
    return (process.env.INTEGRATIONS_OAUTH2_PROVIDERS ?? "")
        .split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(s));
}
