/**
 * Fetches a page from the public internet for a server-side job whose address comes from outside: a company's LinkedIn "website"
 * (daily leads), a custom RSS feed a workspace member typed in, and every article link inside a feed (Trends). Anyone can point
 * those at something inside our network (Loki, Prometheus, the API's /metrics, the docker gateway, cloud metadata), so the fetch
 * only talks to public addresses: every address a name resolves to is checked at connection time (so a name that changes its
 * answer cannot slip through), literal addresses are checked in every spelling (lib/ip-address.ts), redirects are followed by
 * hand and checked at each step, only http(s) and default ports are used, and the body is cut off at a size limit.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isPublicIp } from "./ip-address.js";

/** True for an address on the public internet. Refuses private, loopback, link-local, CGNAT, reserved, test, multicast and IPv4-mapped or embedded forms of those. */
export function isPublicAddress(rawIp: string): boolean {
    return isPublicIp(rawIp);
}

export interface FetchedPage {
    status: number;
    html: string;
    finalUrl: string;
}

/** A fetched body of any accepted type (fetchPublicText). */
export interface FetchedText {
    status: number;
    body: string;
    finalUrl: string;
    contentType: string;
}

export interface PublicFetchOptions {
    /** Per request (each redirect hop has its own): the whole response must arrive within this many ms. */
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    /** The Accept header. Defaults to HTML. */
    accept?: string;
    userAgent?: string;
    /** Which response Content-Types are accepted. Defaults to HTML/XML. */
    contentTypes?: RegExp;
}

type Guard = (ip: string) => boolean;

/** What a fetch may talk to. The default is the only one production uses; tests pass a looser one to reach a local server. */
export interface FetchPolicy {
    guard: Guard;
    defaultPortsOnly: boolean;
}
const STRICT: FetchPolicy = { guard: isPublicAddress, defaultPortsOnly: true };

const DEFAULT_USER_AGENT = "Mozilla/5.0 (compatible; PlutomisBot/1.0)";
const HTML_ACCEPT = "text/html,application/xhtml+xml";
const HTML_TYPES = /html|xml/i;

function guardedLookup(guard: Guard) {
    return (hostname: string, options: any, callback: any) => {
        dns.lookup(hostname, { all: true, family: options?.family ?? 0 }, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses.length || addresses.some((a) => !guard(a.address))) return callback(new Error("address not allowed"));
            if (options?.all) return callback(null, addresses);
            callback(null, addresses[0].address, addresses[0].family);
        });
    };
}

type Resolved = { timeoutMs: number; maxBytes: number; maxRedirects: number; accept: string; userAgent: string; contentTypes: RegExp };

function requestOnce(url: URL, opts: Resolved, guard: Guard): Promise<{ status: number; location: string | null; body: string; contentType: string }> {
    return new Promise((resolve, reject) => {
        const lib = url.protocol === "https:" ? https : http;
        let settled = false;
        const finish = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(deadline); fn(); } };
        const req = lib.request(
            url,
            {
                method: "GET",
                lookup: guardedLookup(guard) as any,
                headers: { "user-agent": opts.userAgent, accept: opts.accept, "accept-encoding": "identity" },
                timeout: opts.timeoutMs,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                const location = typeof res.headers.location === "string" ? res.headers.location : null;
                const contentType = String(res.headers["content-type"] ?? "");
                if (status >= 300 && status < 400) { res.resume(); return finish(() => resolve({ status, location, body: "", contentType })); }
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    chunks.push(chunk);
                    if (size >= opts.maxBytes) { res.destroy(); }
                });
                const done = () => finish(() => resolve({ status, location, body: Buffer.concat(chunks).subarray(0, opts.maxBytes).toString("utf8"), contentType }));
                res.on("end", done);
                res.on("close", done);
                res.on("error", done);
            },
        );
        // a server that sends a byte now and then never trips the idle timeout above; this one ends the request outright
        const deadline = setTimeout(() => { req.destroy(new Error("timeout")); finish(() => reject(new Error("timeout"))); }, opts.timeoutMs);
        req.on("timeout", () => req.destroy(new Error("timeout")));
        req.on("error", (err) => finish(() => reject(err)));
        req.end();
    });
}

/**
 * The body of a public http(s) address, or null when it cannot be had safely: bad scheme or address (in the URL, in what the name
 * resolves to, or after any redirect), a port, credentials, an unaccepted Content-Type, an error status, too many redirects, a
 * timeout. Never throws. An address without a scheme is read as https.
 */
export async function fetchPublicText(rawUrl: string, options: PublicFetchOptions = {}, policy: FetchPolicy = STRICT): Promise<FetchedText | null> {
    const { guard } = policy;
    const opts: Resolved = {
        timeoutMs: options.timeoutMs ?? 6000,
        maxBytes: options.maxBytes ?? 400_000,
        maxRedirects: options.maxRedirects ?? 3,
        accept: options.accept ?? HTML_ACCEPT,
        userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
        contentTypes: options.contentTypes ?? HTML_TYPES,
    };
    const raw = String(rawUrl ?? "").trim();
    if (!raw) return null;
    let url: URL;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
    try {
        for (let hop = 0; hop <= opts.maxRedirects; hop++) {
            if (url.protocol !== "http:" && url.protocol !== "https:") return null;
            if (policy.defaultPortsOnly && url.port) return null;                 // default ports only
            if (url.username || url.password) return null;
            const host = url.hostname.replace(/^\[|\]$/g, "");
            if (isIP(host) && !guard(host)) return null;                          // a literal address skips the name lookup, so check it here
            const res = await requestOnce(url, opts, guard);
            if (res.status >= 300 && res.status < 400) {
                if (!res.location) return null;
                url = new URL(res.location, url);
                continue;
            }
            if (res.status < 200 || res.status >= 300) return null;
            if (!opts.contentTypes.test(res.contentType)) return null;
            return { status: res.status, body: res.body, finalUrl: url.toString(), contentType: res.contentType };
        }
    } catch {
        return null;
    }
    return null;
}

/** The HTML of a public page, or null when it cannot be had safely (see fetchPublicText). Never throws. */
export async function fetchPublicHtml(rawUrl: string, options: PublicFetchOptions = {}, policy: FetchPolicy = STRICT): Promise<FetchedPage | null> {
    const page = await fetchPublicText(rawUrl, options, policy);
    return page ? { status: page.status, html: page.body, finalUrl: page.finalUrl } : null;
}

export interface PublicPostOptions {
    /** The whole exchange must finish within this many ms. */
    timeoutMs?: number;
    /** How much of the response body to keep (a short sample for logs and delivery history). */
    maxResponseBytes?: number;
    headers?: Record<string, string>;
}

export interface PublicPostResult {
    /** True for a 2xx answer. A redirect (3xx) is NEVER followed and counts as a failure. */
    ok: boolean;
    /** The HTTP status, or null when no answer came (refused address, DNS, TLS, timeout). */
    status: number | null;
    /** A short reason when not ok and no status, or a note such as "redirect not followed". Never contains the request body. */
    error: string | null;
    /** The first bytes of the response body, for a person debugging their receiver. */
    body: string;
}

/** Outbound webhooks may use any port, but only on public addresses (checked at connection time, every hop of every name). */
const POST_POLICY: FetchPolicy = { guard: isPublicAddress, defaultPortsOnly: false };

/**
 * POSTs a body to a public http(s) address with the same address guard as fetchPublicText: every address the name resolves to is checked when the
 * socket connects, literal addresses in every spelling, no credentials in the URL. Redirects are not followed (a 3xx is reported as a failure): a
 * receiver that redirects has to be fixed, and following would let it bounce us anywhere. Never throws.
 */
export async function postPublicJson(rawUrl: string, body: string, options: PublicPostOptions = {}, policy: FetchPolicy = POST_POLICY): Promise<PublicPostResult> {
    const fail = (error: string, status: number | null = null, text = ""): PublicPostResult => ({ ok: false, status, error, body: text });
    let url: URL;
    try { url = new URL(String(rawUrl ?? "").trim()); } catch { return fail("invalid url"); }
    if (url.protocol !== "http:" && url.protocol !== "https:") return fail("only http(s) addresses are allowed");
    if (policy.defaultPortsOnly && url.port) return fail("only default ports are allowed");
    if (url.username || url.password) return fail("credentials in the url are not allowed");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !policy.guard(host)) return fail("address not allowed");
    const timeoutMs = options.timeoutMs ?? 10_000;
    const maxBytes = options.maxResponseBytes ?? 2048;
    const payload = Buffer.from(body, "utf8");
    return new Promise<PublicPostResult>((resolve) => {
        let settled = false;
        const finish = (r: PublicPostResult) => { if (!settled) { settled = true; clearTimeout(deadline); resolve(r); } };
        const lib = url.protocol === "https:" ? https : http;
        const req = lib.request(
            url,
            {
                method: "POST",
                lookup: guardedLookup(policy.guard) as any,
                headers: { ...(options.headers ?? {}), "content-length": String(payload.length), "accept-encoding": "identity" },
                timeout: timeoutMs,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                const chunks: Buffer[] = [];
                let size = 0;
                const done = () => {
                    const text = Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8");
                    if (status >= 200 && status < 300) return finish({ ok: true, status, error: null, body: text });
                    if (status >= 300 && status < 400) return finish(fail("redirect not followed", status, text));
                    finish(fail(`receiver answered ${status}`, status, text));
                };
                res.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size <= maxBytes) chunks.push(chunk);
                    else res.destroy();
                });
                res.on("end", done);
                res.on("close", done);
                res.on("error", done);
            },
        );
        const deadline = setTimeout(() => { req.destroy(new Error("timeout")); finish(fail("timeout")); }, timeoutMs);
        req.on("timeout", () => req.destroy(new Error("timeout")));
        req.on("error", (err: any) => finish(fail(err?.message === "address not allowed" ? "address not allowed" : String(err?.code ?? err?.message ?? "connection failed").slice(0, 120))));
        req.end(payload);
    });
}
