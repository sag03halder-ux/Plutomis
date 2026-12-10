/**
 * HTTPS calls to a provider's token or health endpoint, guarded like lib/public-fetch.ts but able to POST (public-fetch is GET only):
 * https only, default port only, no credentials in the URL, every address the name resolves to must be public (checked at connect
 * time, so a name that changes its answer cannot slip through), NO redirects (a redirect would carry the client secret or the token
 * to another host), a size limit and a hard deadline. Never logs a body.
 *
 * The URLs come from our own environment or from an adapter, not from a user, so this is defence in depth: a mistyped or hijacked
 * INTEGRATION_<NAME>_TOKEN_URL cannot reach the internal network.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isPublicIp } from "../../lib/ip-address.js";

export interface HttpRequestInput {
    url: string;
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
    signal?: AbortSignal;
}

export interface HttpResult {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
}

/** The function adapters call. Tests inject a fake. */
export type HttpFn = (input: HttpRequestInput) => Promise<HttpResult>;

export interface HttpPolicy {
    guard: (ip: string) => boolean;
    httpsOnly: boolean;
    defaultPortOnly: boolean;
}

export const STRICT_POLICY: HttpPolicy = { guard: isPublicIp, httpsOnly: true, defaultPortOnly: true };

function guardedLookup(guard: (ip: string) => boolean) {
    return (hostname: string, options: any, callback: any) => {
        dns.lookup(hostname, { all: true, family: options?.family ?? 0 }, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses.length || addresses.some((a) => !guard(a.address))) return callback(new Error("address not allowed"));
            if (options?.all) return callback(null, addresses);
            callback(null, addresses[0].address, addresses[0].family);
        });
    };
}

export class HttpRefusedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "HttpRefusedError";
    }
}

/** Checks the URL against the policy. Throws HttpRefusedError. */
export function assertAllowedUrl(rawUrl: string, policy: HttpPolicy = STRICT_POLICY): URL {
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw new HttpRefusedError("invalid url"); }
    if (policy.httpsOnly ? url.protocol !== "https:" : url.protocol !== "https:" && url.protocol !== "http:") throw new HttpRefusedError("scheme not allowed");
    if (policy.defaultPortOnly && url.port) throw new HttpRefusedError("port not allowed");
    if (url.username || url.password) throw new HttpRefusedError("credentials in url not allowed");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !policy.guard(host)) throw new HttpRefusedError("address not allowed");
    return url;
}

export function createHttp(policy: HttpPolicy = STRICT_POLICY): HttpFn {
    return (input) =>
        new Promise<HttpResult>((resolve, reject) => {
            let url: URL;
            try { url = assertAllowedUrl(input.url, policy); } catch (e) { return reject(e); }
            const timeoutMs = input.timeoutMs ?? 15_000;
            const maxBytes = input.maxBytes ?? 256_000;
            const lib = url.protocol === "https:" ? https : http;
            let settled = false;
            const finish = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(deadline); input.signal?.removeEventListener("abort", onAbort); fn(); } };
            const headers: Record<string, string> = { accept: "application/json", "accept-encoding": "identity", ...(input.headers ?? {}) };
            if (input.body !== undefined) headers["content-length"] = String(Buffer.byteLength(input.body));
            const req = lib.request(url, { method: input.method ?? "GET", lookup: guardedLookup(policy.guard) as any, headers }, (res) => {
                const status = res.statusCode ?? 0;
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (c: Buffer) => { size += c.length; chunks.push(c); if (size > maxBytes) res.destroy(new Error("response too large")); });
                res.on("end", () => finish(() => resolve({ status, headers: res.headers as any, body: Buffer.concat(chunks).toString("utf8") })));
                res.on("error", (e) => finish(() => reject(e)));
                res.on("aborted", () => finish(() => reject(new Error("aborted"))));
            });
            const deadline = setTimeout(() => { req.destroy(new Error("timeout")); finish(() => reject(new Error("timeout"))); }, timeoutMs);
            const onAbort = () => { req.destroy(new Error("aborted")); finish(() => reject(new Error("aborted"))); };
            if (input.signal) { if (input.signal.aborted) return onAbort(); input.signal.addEventListener("abort", onAbort); }
            req.on("error", (e) => finish(() => reject(e)));
            if (input.body !== undefined) req.write(input.body);
            req.end();
        });
}

/** The strict, production HTTP function. */
export const publicHttp: HttpFn = createHttp(STRICT_POLICY);

/** Seconds (`120`) or an HTTP date, as a delay in ms; null when absent or unparseable. Capped at 24 hours. */
export function parseRetryAfterMs(value: unknown, now: number = Date.now()): number | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw === undefined || raw === null) return null;
    const s = String(raw).trim();
    if (!s) return null;
    let ms: number;
    if (/^\d+(\.\d+)?$/.test(s)) ms = Math.round(Number(s) * 1000);
    else {
        const at = Date.parse(s);
        if (Number.isNaN(at)) return null;
        ms = at - now;
    }
    return Math.min(Math.max(ms, 0), 24 * 3600_000);
}
