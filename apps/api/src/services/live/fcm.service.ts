/**
 * The FCM sender for Android live updates (HTTP v1, data messages). Spec: docs/LIVE_ACTIVITIES.md section 4.
 *
 *  - Env: FCM_SERVICE_ACCOUNT_JSON (the service account key as JSON), optional FCM_PROJECT_ID (default: project_id of the key).
 *  - OAuth: an RS256 JWT signed with the service account key is exchanged at its token_uri for an access token (scope firebase.messaging), cached until a minute before it expires.
 *  - fetch is injectable. Never throws. UNREGISTERED, INVALID_ARGUMENT and a 404 on the token mean "revoke"; everything else is logged by status and dropped.
 */
import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import { buildFcmMessage, type LiveEvent } from "../../lib/live-activities.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };
export type FcmFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export type FcmConfig = { projectId: string; clientEmail: string; privateKey: string; tokenUri: string };

export function readFcmConfig(env: NodeJS.ProcessEnv = process.env): FcmConfig | null {
    const raw = env.FCM_SERVICE_ACCOUNT_JSON?.trim();
    if (!raw) return null;
    try {
        const j = JSON.parse(raw);
        const projectId = env.FCM_PROJECT_ID?.trim() || j.project_id;
        if (!projectId || !j.client_email || !j.private_key) return null;
        return { projectId: String(projectId), clientEmail: String(j.client_email), privateKey: String(j.private_key).replace(/\\n/g, "\n"), tokenUri: String(j.token_uri || "https://oauth2.googleapis.com/token") };
    } catch {
        return null;
    }
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function createServiceAccountAssertion(cfg: Pick<FcmConfig, "clientEmail" | "privateKey" | "tokenUri">, nowSec: number): string {
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(JSON.stringify({ iss: cfg.clientEmail, scope: FCM_SCOPE, aud: cfg.tokenUri, iat: nowSec, exp: nowSec + 3600 }));
    const data = `${header}.${claims}`;
    return `${data}.${b64url(cryptoSign("RSA-SHA256", Buffer.from(data), createPrivateKey(cfg.privateKey)))}`;
}

let cached: { key: string; token: string; expiresAt: number } | null = null;
export function resetFcmTokenCache() {
    cached = null;
}

const defaultFetch: FcmFetch = (url, init) => fetch(url, init) as any;

async function accessToken(cfg: FcmConfig, doFetch: FcmFetch, now: number, log?: Log): Promise<string | null> {
    const key = `${cfg.clientEmail}:${cfg.projectId}`;
    if (cached && cached.key === key && cached.expiresAt - 60_000 > now) return cached.token;
    try {
        const body = `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(createServiceAccountAssertion(cfg, Math.floor(now / 1000)))}`;
        const res = await doFetch(cfg.tokenUri, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j?.access_token) {
            log?.error?.({ status: res.status }, "[LIVE] could not get a Google access token for FCM (check FCM_SERVICE_ACCOUNT_JSON)");
            return null;
        }
        cached = { key, token: String(j.access_token), expiresAt: now + Number(j.expires_in ?? 3600) * 1000 };
        return cached.token;
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[LIVE] FCM token request failed");
        return null;
    }
}

export type FcmDeps = { fetchFn?: FcmFetch; log?: Log; env?: NodeJS.ProcessEnv; now?: number };
export type FcmResult = { status: "sent" | "revoke" | "error" | "unconfigured"; httpStatus?: number; reason?: string };

export async function sendFcmLiveUpdate(token: string, ev: LiveEvent, deps: FcmDeps = {}): Promise<FcmResult> {
    const cfg = readFcmConfig(deps.env ?? process.env);
    if (!cfg) return { status: "unconfigured" };
    const doFetch = deps.fetchFn ?? defaultFetch;
    const now = deps.now ?? Date.now();
    const access = await accessToken(cfg, doFetch, now, deps.log);
    if (!access) return { status: "error", reason: "auth" };
    try {
        const res = await doFetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/messages:send`, {
            method: "POST",
            headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
            body: JSON.stringify(buildFcmMessage(token, ev)),
        });
        if (res.ok) return { status: "sent", httpStatus: res.status };
        const j = await res.json().catch(() => null);
        const details: any[] = Array.isArray(j?.error?.details) ? j.error.details : [];
        const reason = String(details.find((d) => d?.errorCode)?.errorCode ?? j?.error?.status ?? "");
        if (res.status === 401) cached = null;
        if (reason === "UNREGISTERED" || reason === "INVALID_ARGUMENT" || res.status === 404) return { status: "revoke", httpStatus: res.status, reason };
        deps.log?.warn?.({ status: res.status, reason }, "[LIVE] FCM refused a live update");
        return { status: "error", httpStatus: res.status, reason };
    } catch (err: any) {
        deps.log?.warn?.({ err: err?.message }, "[LIVE] FCM request failed");
        return { status: "error", reason: "network" };
    }
}
