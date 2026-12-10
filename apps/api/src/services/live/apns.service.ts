/**
 * The APNs sender for Live Activities (HTTP/2, token based authentication). Spec: docs/LIVE_ACTIVITIES.md section 3.
 *
 *  - Env: APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY (the .p8 contents; literal "\n" is accepted), APNS_BUNDLE_ID (default com.plutomis.app), APNS_ENV (production or sandbox).
 *  - The provider token is an ES256 JWT (header { alg, kid }, claims { iss: team id, iat }) cached for 40 minutes (Apple wants 20 to 60 minutes).
 *  - The transport is injectable: tests pass a fake, production uses node:http2 with one session per host that is dropped when it fails.
 *  - Never throws. 410 and 400 BadDeviceToken mean "revoke"; 429 means "drop this tick"; 403 is logged (a bad key or team id, an alert for the owner).
 *  - Logs carry status codes and counts only, never a content state or a title.
 */
import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import http2 from "node:http2";
import { buildApnsRequest, DEFAULT_BUNDLE_ID, type LiveEvent } from "../../lib/live-activities.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };

export type ApnsTransportRequest = { host: string; path: string; headers: Record<string, string>; body: string };
export type ApnsTransport = (req: ApnsTransportRequest) => Promise<{ status: number; body: string }>;

export const APNS_HOST = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" } as const;
const TOKEN_TTL_MS = 40 * 60_000;

export type ApnsConfig = { keyId: string; teamId: string; privateKey: string; bundleId: string; host: string };

export function readApnsConfig(env: NodeJS.ProcessEnv = process.env): ApnsConfig | null {
    const keyId = env.APNS_KEY_ID?.trim();
    const teamId = env.APNS_TEAM_ID?.trim();
    const privateKey = env.APNS_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
    if (!keyId || !teamId || !privateKey) return null;
    const sandbox = String(env.APNS_ENV ?? "production").trim().toLowerCase() === "sandbox";
    return { keyId, teamId, privateKey, bundleId: env.APNS_BUNDLE_ID?.trim() || DEFAULT_BUNDLE_ID, host: sandbox ? APNS_HOST.sandbox : APNS_HOST.production };
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** ES256 JWT. The signature is the raw r||s form JWT wants (ieee-p1363), not DER. */
export function createProviderToken(cfg: Pick<ApnsConfig, "keyId" | "teamId" | "privateKey">, nowSec: number): string {
    const header = b64url(JSON.stringify({ alg: "ES256", kid: cfg.keyId }));
    const claims = b64url(JSON.stringify({ iss: cfg.teamId, iat: nowSec }));
    const data = `${header}.${claims}`;
    const sig = cryptoSign("sha256", Buffer.from(data), { key: createPrivateKey(cfg.privateKey), dsaEncoding: "ieee-p1363" });
    return `${data}.${b64url(sig)}`;
}

let cached: { key: string; token: string; at: number } | null = null;
export function resetApnsTokenCache() {
    cached = null;
}
function providerToken(cfg: ApnsConfig, now: number): string {
    const key = `${cfg.keyId}:${cfg.teamId}`;
    if (cached && cached.key === key && now - cached.at < TOKEN_TTL_MS) return cached.token;
    const token = createProviderToken(cfg, Math.floor(now / 1000));
    cached = { key, token, at: now };
    return token;
}

// ---- transport -----------------------------------------------------------------------------------------------------------------------

type Http2Connect = typeof http2.connect;
/** One HTTP/2 session per host, reused between pushes and forgotten when it closes or errors. `connect` is injectable for tests. */
export function createHttp2Transport(connect: Http2Connect = http2.connect, timeoutMs = 10_000): ApnsTransport {
    const sessions = new Map<string, any>();
    const session = (host: string) => {
        const existing = sessions.get(host);
        if (existing && !existing.closed && !existing.destroyed) return existing;
        const s: any = connect(host);
        const drop = () => {
            if (sessions.get(host) === s) sessions.delete(host);
        };
        s.on("error", drop);
        s.on("close", drop);
        s.on("goaway", drop);
        sessions.set(host, s);
        return s;
    };
    return ({ host, path, headers, body }) =>
        new Promise((resolve, reject) => {
            let settled = false;
            const done = (fn: () => void) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    fn();
                }
            };
            const timer = setTimeout(() => done(() => reject(new Error("APNs request timed out"))), timeoutMs);
            try {
                const req = session(host).request({ ":method": "POST", ":path": path, ...headers });
                let status = 0;
                let text = "";
                req.setEncoding?.("utf8");
                req.on("response", (h: any) => {
                    status = Number(h[":status"] ?? 0);
                });
                req.on("data", (c: string) => {
                    text += c;
                });
                req.on("end", () => done(() => resolve({ status, body: text })));
                req.on("error", (err: Error) => done(() => reject(err)));
                req.end(body);
            } catch (err) {
                done(() => reject(err));
            }
        });
}

let defaultTransport: ApnsTransport | null = null;
const lazyTransport: ApnsTransport = (r) => (defaultTransport ??= createHttp2Transport())(r);

// ---- send ------------------------------------------------------------------------------------------------------------------------------

export type ApnsDeps = { transport?: ApnsTransport; log?: Log; env?: NodeJS.ProcessEnv; now?: number };
export type ApnsResult = { status: "sent" | "revoke" | "dropped" | "error" | "unconfigured" | "too_large"; httpStatus?: number; reason?: string };

/** Sends one event to one token (the push-to-start token for a start, the activity's update token otherwise). */
export async function sendApnsLiveActivity(token: string, ev: LiveEvent, deps: ApnsDeps = {}): Promise<ApnsResult> {
    const cfg = readApnsConfig(deps.env ?? process.env);
    if (!cfg) return { status: "unconfigured" };
    const now = deps.now ?? Date.now();
    const built = buildApnsRequest(ev, { bundleId: cfg.bundleId, nowSec: Math.floor(now / 1000) });
    if (!built) return { status: "too_large" };
    try {
        const res = await (deps.transport ?? lazyTransport)({
            host: cfg.host,
            path: `/3/device/${token}`,
            headers: { ...built.headers, authorization: `bearer ${providerToken(cfg, now)}`, "content-type": "application/json" },
            body: JSON.stringify(built.body),
        });
        if (res.status === 200) return { status: "sent", httpStatus: 200 };
        let reason = "";
        try {
            reason = String(JSON.parse(res.body || "{}")?.reason ?? "");
        } catch {
            /* an empty or non JSON body */
        }
        if (res.status === 410 || (res.status === 400 && reason === "BadDeviceToken")) return { status: "revoke", httpStatus: res.status, reason };
        if (res.status === 429) {
            deps.log?.warn?.({ status: 429 }, "[LIVE] APNs rate limit, tick dropped");
            return { status: "dropped", httpStatus: 429, reason };
        }
        if (res.status === 403) {
            cached = null; // the next send signs a fresh token, in case the key was rotated
            deps.log?.error?.({ status: 403, reason }, "[LIVE] APNs refused the provider token (check APNS_KEY_ID, APNS_TEAM_ID and the key)");
        } else {
            deps.log?.warn?.({ status: res.status, reason }, "[LIVE] APNs refused a Live Activity push");
        }
        return { status: "error", httpStatus: res.status, reason };
    } catch (err: any) {
        deps.log?.warn?.({ err: err?.message }, "[LIVE] APNs request failed");
        return { status: "error", reason: "network" };
    }
}
