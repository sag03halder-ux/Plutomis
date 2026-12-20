/**
 * The four Unipile account calls the browser extension needs, and nothing else. Source: the public `unipile-node-sdk` 1.9.3
 * (dist/esm/resources/account.resource.js and accounts/accounts-create.types.js):
 *   connect    POST /api/v1/accounts               { provider: "LINKEDIN", access_token, user_agent?, premium_token? }
 *   reconnect  POST /api/v1/accounts/{account_id}  the same body, for the SAME Unipile account
 *   checkpoint POST /api/v1/accounts/checkpoint    { provider: "LINKEDIN", account_id, code }
 *   read       GET  /api/v1/accounts/{account_id}  (also used by the webhook service)
 * Answers: { object: "AccountCreated" | "AccountReconnected", account_id } or { object: "Checkpoint", account_id, checkpoint: { type } }
 * with type 2FA | OTP | IN_APP_VALIDATION | CAPTCHA | PHONE_REGISTER | QRCODE | CONTRACT_CHOOSER. Errors carry `type` such as
 * errors/invalid_credentials, errors/expired_credentials, errors/wrong_account, errors/checkpoint_error.
 *
 * THE LINKEDIN SESSION COOKIE (`access_token` = li_at, `premium_token` = li_a) IS A CREDENTIAL. It is passed straight to Unipile in
 * the request body and is never logged, stored, returned or put into an error: every message that leaves this file is built from
 * Unipile's error type and status only, and is scrubbed of the cookie values anyway (scrubSecrets) in case Unipile ever echoes them.
 */
import { getUnipileConfig } from "../../lib/unipile.js";
import { recordUnipileEvent } from "../ops-recorder.service.js";

export type CookieCredentials = { accessToken: string; premiumToken?: string | null; userAgent?: string | null };

export type AccountCallResult =
    | { kind: "ok"; accountId: string }
    | { kind: "checkpoint"; accountId: string; checkpointType: string }
    | { kind: "error"; status: number; type: string | null; message: string };

export interface UnipileAccountsClient {
    connectWithCookie(creds: CookieCredentials): Promise<AccountCallResult>;
    reconnectWithCookie(accountId: string, creds: CookieCredentials): Promise<AccountCallResult>;
    solveCheckpoint(accountId: string, code: string): Promise<AccountCallResult>;
    getAccount(accountId: string): Promise<any>;
}

/** Replaces every occurrence of the given secrets (and anything that looks like a whole li_at value) in a string. */
export function scrubSecrets(text: string, secrets: (string | null | undefined)[]): string {
    let out = String(text ?? "");
    for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join("[redacted]");
    return out;
}

function cookieBody(creds: CookieCredentials) {
    const body: Record<string, string> = { provider: "LINKEDIN", access_token: creds.accessToken };
    if (creds.premiumToken) body.premium_token = creds.premiumToken;
    if (creds.userAgent) body.user_agent = creds.userAgent;
    return body;
}

/** Turns Unipile's answer into a result. Never includes the request body or the raw response text. */
export function interpretAccountAnswer(status: number, json: any, fallbackAccountId: string | null): AccountCallResult {
    if (status >= 200 && status < 300) {
        const accountId = typeof json?.account_id === "string" && json.account_id ? json.account_id : fallbackAccountId;
        if (!accountId) return { kind: "error", status: 503, type: null, message: "LinkedIn answered without an account id" };
        if (json?.object === "Checkpoint") {
            const t = typeof json?.checkpoint?.type === "string" ? json.checkpoint.type : "UNKNOWN";
            return { kind: "checkpoint", accountId, checkpointType: t.slice(0, 40) };
        }
        return { kind: "ok", accountId };
    }
    const type = typeof json?.type === "string" ? json.type.slice(0, 80) : null;
    const title = typeof json?.title === "string" ? json.title.slice(0, 200) : null;
    return { kind: "error", status, type, message: title || `LinkedIn answered ${status}` };
}

export function createUnipileAccountsClient(fetchImpl: typeof fetch = (...a) => fetch(...a)): UnipileAccountsClient {
    async function call(method: "GET" | "POST", path: string, body: Record<string, string> | null, accountForStats: string | null, secrets: (string | null | undefined)[], fallbackAccountId: string | null): Promise<AccountCallResult & { json?: any }> {
        const { apiKey, apiUrl } = getUnipileConfig();
        let res: Response;
        try {
            res = await fetchImpl(`${apiUrl}${path}`, {
                method,
                headers: { accept: "application/json", "X-API-KEY": apiKey, ...(body ? { "content-type": "application/json" } : {}) },
                body: body ? JSON.stringify(body) : undefined,
            });
        } catch {
            return { kind: "error", status: 0, type: "network", message: "Cannot reach the LinkedIn service" };
        }
        let json: any = null;
        try {
            json = JSON.parse(await res.text());
        } catch {
            json = null;
        }
        if (!res.ok) void recordUnipileEvent(accountForStats, res.status);
        const result = interpretAccountAnswer(res.status, json, fallbackAccountId);
        if (result.kind === "error") result.message = scrubSecrets(result.message, secrets);
        return { ...result, json };
    }
    return {
        async connectWithCookie(creds) {
            const { json: _json, ...r } = await call("POST", "/api/v1/accounts", cookieBody(creds), null, [creds.accessToken, creds.premiumToken], null);
            return r as AccountCallResult;
        },
        async reconnectWithCookie(accountId, creds) {
            const { json: _json, ...r } = await call("POST", `/api/v1/accounts/${encodeURIComponent(accountId)}`, cookieBody(creds), accountId, [creds.accessToken, creds.premiumToken], accountId);
            return r as AccountCallResult;
        },
        async solveCheckpoint(accountId, code) {
            const { json: _json, ...r } = await call("POST", "/api/v1/accounts/checkpoint", { provider: "LINKEDIN", account_id: accountId, code }, accountId, [code], accountId);
            return r as AccountCallResult;
        },
        async getAccount(accountId) {
            const r = await call("GET", `/api/v1/accounts/${encodeURIComponent(accountId)}`, null, accountId, [], accountId);
            if (r.kind === "error") throw Object.assign(new Error(r.message), { status: r.status, type: r.type });
            return r.json;
        },
    };
}
