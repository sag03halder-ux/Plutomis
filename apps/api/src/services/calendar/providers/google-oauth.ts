/**
 * Google OAuth 2.0 endpoints used by the connector: the authorisation URL (code flow + PKCE), the token endpoint (code
 * exchange and refresh) and revocation. Plain `fetch`, no Google SDK. Nothing in here logs a token, a code or a body.
 */
import { createHash, randomBytes } from "node:crypto";
import { ProviderError } from "../provider.js";
import type { CalendarConfig } from "../config.js";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export type FetchLike = (input: string, init?: any) => Promise<Response>;
export const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

export interface TokenResponse {
    accessToken: string;
    expiresInSeconds: number;
    refreshToken: string | null;
    scopes: string[];
}

/** Thrown for `invalid_grant`: the refresh token or authorisation code is no longer usable. Callers decide what that means. */
export class GoogleGrantError extends Error {
    constructor(message = "invalid_grant") {
        super(message);
        this.name = "GoogleGrantError";
    }
}

export const base64url = (b: Buffer) => b.toString("base64url");

export function newPkcePair(): { verifier: string; challenge: string } {
    const verifier = base64url(randomBytes(48)); // 64 chars, inside the 43..128 range of RFC 7636
    return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

export function buildAuthorizationUrl(cfg: CalendarConfig, input: { state: string; codeChallenge: string; scopes?: string[] }): string {
    const params = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: "code",
        scope: (input.scopes ?? cfg.scopes).join(" "),
        state: input.state,
        code_challenge: input.codeChallenge,
        code_challenge_method: "S256",
        access_type: "offline", // returns a refresh token
        prompt: "consent", // and forces a new one when the user has already granted access
        include_granted_scopes: "true",
    });
    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

async function readJson(res: Response): Promise<any> {
    try {
        return await res.json();
    } catch {
        return null;
    }
}

/**
 * POST to the token endpoint. `invalid_grant` throws GoogleGrantError; a 5xx or a network failure is a retryable
 * `transient` ProviderError; every other 4xx (bad client id or secret, bad redirect URI) is a non-retryable `invalid`.
 */
export async function requestToken(fetchImpl: FetchLike, params: Record<string, string>): Promise<TokenResponse> {
    let res: Response | undefined;
    let networkDetail = "";
    // A network failure before any answer means Google never saw the request, so the one-time code is still unused and one retry is safe.
    for (let attempt = 0; attempt < 2 && !res; attempt++) {
        try {
            res = await fetchImpl(GOOGLE_TOKEN_URL, {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
                body: new URLSearchParams(params).toString(),
                signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15_000) : undefined,
            });
        } catch (err: any) {
            networkDetail = String(err?.cause?.code ?? err?.code ?? err?.name ?? "network_error").slice(0, 60);
            if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
        }
    }
    if (!res) {
        // the underlying cause (ETIMEDOUT, ECONNRESET, ENOTFOUND, EAI_AGAIN, an abort) is kept for the log; the person sees the generic message
        throw Object.assign(new ProviderError("transient", "Could not reach Google's token endpoint", true), { detail: networkDetail });
    }
    const body = await readJson(res);
    if (!res.ok) {
        const code = typeof body?.error === "string" ? body.error : "";
        if (code === "invalid_grant") throw new GoogleGrantError();
        if (res.status >= 500 || res.status === 429) throw new ProviderError("transient", `Google's token endpoint answered ${res.status}`, true);
        throw new ProviderError("invalid", `Google rejected the token request (${res.status}${code ? ` ${code}` : ""})`, false);
    }
    if (!body || typeof body.access_token !== "string") throw new ProviderError("transient", "Google's token endpoint returned an unexpected answer", true);
    return {
        accessToken: body.access_token,
        expiresInSeconds: Number(body.expires_in) > 0 ? Number(body.expires_in) : 3600,
        refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
        scopes: typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : [],
    };
}

export function exchangeAuthorizationCode(fetchImpl: FetchLike, cfg: CalendarConfig, input: { code: string; codeVerifier: string }): Promise<TokenResponse> {
    return requestToken(fetchImpl, {
        grant_type: "authorization_code",
        code: input.code,
        code_verifier: input.codeVerifier,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: cfg.redirectUri,
    });
}

export function refreshAccessToken(fetchImpl: FetchLike, cfg: CalendarConfig, refreshToken: string): Promise<TokenResponse> {
    return requestToken(fetchImpl, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
    });
}

/** Best effort: true when Google confirmed the revocation. Never throws. */
export async function revokeGoogleToken(fetchImpl: FetchLike, token: string): Promise<boolean> {
    try {
        const res = await fetchImpl(GOOGLE_REVOKE_URL, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token }).toString(),
        });
        return res.ok;
    } catch {
        return false;
    }
}
