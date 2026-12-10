/**
 * SSRF-safe fetch of a web page or PDF for SOP import.
 *
 * What it enforces, in this order, for the first request and for every redirect hop:
 *   - https only, port 443 only, no credentials in the URL, a real host name (no bare IPs in private ranges, no localhost,
 *     no .local / .internal / .localhost names);
 *   - the host name is resolved here and EVERY address it resolves to must be public (loopback, private, link-local, the
 *     cloud metadata address 169.254.169.254, CGNAT, multicast, documentation and IPv4 mapped or translated forms of those
 *     are all refused). One private answer among public ones refuses the whole host;
 *   - the connection is then made to the address that was just checked (the lookup is pinned), with the original host name
 *     for SNI and certificate checks, so a second DNS answer cannot send the request somewhere else (DNS rebinding);
 *   - at most 3 redirects, each one re-checked as above (a redirect to http, to a private host or to a private address fails);
 *   - at most 5 MB of body (counted after decompression), 10 seconds for the whole thing;
 *   - only text/html, text/plain and application/pdf bodies are accepted.
 * The transport is injectable so tests can prove each refusal without a network.
 */
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { ImportError } from "./convert.js";
import { isBlockedIp } from "../../../lib/ip-address.js";

export const FETCH_MAX_BYTES = 5 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 10_000;
export const FETCH_MAX_REDIRECTS = 3;
export const ALLOWED_CONTENT_TYPES = ["text/html", "text/plain", "application/pdf"] as const;

// Address classification lives in lib/ip-address.ts (shared with lib/public-fetch.ts); re-exported for existing callers.
export { isBlockedIp };

const BLOCKED_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/i;

export type UrlCheck = { url: URL; host: string };

/** Syntax checks that need no network. Throws ImportError 400 with a plain message. */
export function checkUrlSyntax(raw: string): UrlCheck {
    let url: URL;
    try {
        url = new URL(String(raw ?? "").trim());
    } catch {
        throw new ImportError(400, "invalid_url", "That does not look like a web address.");
    }
    if (url.protocol !== "https:") throw new ImportError(400, "url_not_https", "Only https links can be imported.");
    if (url.username || url.password) throw new ImportError(400, "invalid_url", "Links with a username or password are not allowed.");
    if (url.port && url.port !== "443") throw new ImportError(400, "invalid_url", "Only the standard https port is allowed.");
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    if (!host) throw new ImportError(400, "invalid_url", "That does not look like a web address.");
    if (net.isIP(host)) {
        if (isBlockedIp(host)) throw new ImportError(400, "url_blocked", "That address is not allowed.");
    } else {
        if (BLOCKED_NAME.test(host) || !host.includes(".") || host.length > 253) throw new ImportError(400, "url_blocked", "That address is not allowed.");
        // numeric tricks like 2130706433 or 0x7f.1 are normalized by URL() into an IP above; anything still numeric-only is odd
        if (/^[0-9.x]+$/i.test(host)) throw new ImportError(400, "url_blocked", "That address is not allowed.");
    }
    return { url, host };
}

// ---------------------------------------------------------------------------
// Resolve and fetch
// ---------------------------------------------------------------------------

export type Resolved = { address: string; family: 4 | 6 };
export type Resolver = (host: string) => Promise<Resolved[]>;
export type TransportRequest = { url: URL; address: string; family: 4 | 6; headers: Record<string, string>; timeoutMs: number; signal: AbortSignal };
export type TransportResponse = { status: number; headers: Record<string, string | string[] | undefined>; body: AsyncIterable<Uint8Array | Buffer> };
export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export const systemResolver: Resolver = async (host) => {
    const rows = await dns.promises.lookup(host, { all: true, verbatim: true });
    return rows.map((r) => ({ address: r.address, family: (r.family === 6 ? 6 : 4) as 4 | 6 }));
};

/** The real transport: https.request with the lookup pinned to the address that passed the check. */
export const httpsTransport: Transport = (req) =>
    new Promise((resolve, reject) => {
        const r = https.request(
            {
                protocol: "https:", host: req.url.hostname.replace(/^\[|\]$/g, ""), port: 443, method: "GET", path: `${req.url.pathname}${req.url.search}`,
                headers: { ...req.headers, host: req.url.host }, servername: net.isIP(req.url.hostname) ? undefined : req.url.hostname, timeout: req.timeoutMs, agent: false,
                lookup: ((_h: string, opts: any, cb: any) => {
                    if (opts && opts.all) cb(null, [{ address: req.address, family: req.family }]);
                    else cb(null, req.address, req.family);
                }) as any,
            },
            (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers as any, body: res }),
        );
        r.on("timeout", () => r.destroy(new Error("timeout")));
        r.on("error", reject);
        req.signal.addEventListener("abort", () => r.destroy(new Error("aborted")), { once: true });
        r.end();
    });

async function* limited(body: AsyncIterable<Uint8Array | Buffer>, encoding: string, max: number, signal: AbortSignal): AsyncGenerator<Buffer> {
    let source: AsyncIterable<Uint8Array | Buffer> = body;
    const enc = encoding.toLowerCase().trim();
    if (enc && enc !== "identity") {
        const make = enc === "gzip" || enc === "x-gzip" ? zlib.createGunzip() : enc === "deflate" ? zlib.createInflate() : enc === "br" ? zlib.createBrotliDecompress() : null;
        if (!make) throw new ImportError(422, "fetch_failed", "The page uses an encoding that cannot be read.");
        const src = Readable.from(body as any);
        src.on("error", (e) => make.destroy(e));
        make.on("close", () => src.destroy());
        src.pipe(make);
        source = make;
    }
    let total = 0;
    for await (const chunk of source) {
        if (signal.aborted) throw new ImportError(422, "fetch_timeout", "The page took too long to load.");
        total += chunk.length;
        if (total > max) throw new ImportError(422, "fetch_too_large", "The page is larger than 5 MB.");
        yield Buffer.from(chunk);
    }
}

export type FetchedPage = { finalUrl: string; contentType: "text/html" | "text/plain" | "application/pdf"; bytes: Buffer; redirects: number; charset: string | null };

export type FetchOptions = { resolver?: Resolver; transport?: Transport; maxBytes?: number; timeoutMs?: number; maxRedirects?: number };

const headerOf = (h: TransportResponse["headers"], name: string): string => {
    const v = h[name] ?? h[name.toLowerCase()];
    return Array.isArray(v) ? String(v[0] ?? "") : String(v ?? "");
};

/** Resolves the host and returns the one address to connect to, or throws when ANY answer is not public. */
export async function resolvePublic(host: string, resolver: Resolver): Promise<Resolved> {
    if (net.isIP(host)) {
        if (isBlockedIp(host)) throw new ImportError(400, "url_blocked", "That address is not allowed.");
        return { address: host, family: net.isIPv6(host) ? 6 : 4 };
    }
    let rows: Resolved[];
    try {
        rows = await resolver(host);
    } catch {
        throw new ImportError(422, "fetch_failed", "That address could not be found.");
    }
    if (rows.length === 0) throw new ImportError(422, "fetch_failed", "That address could not be found.");
    if (rows.some((r) => isBlockedIp(r.address))) throw new ImportError(400, "url_blocked", "That address is not allowed.");
    return rows[0]!;
}

export async function fetchPublicPage(rawUrl: string, opts: FetchOptions = {}): Promise<FetchedPage> {
    const resolver = opts.resolver ?? systemResolver;
    const transport = opts.transport ?? httpsTransport;
    const maxBytes = opts.maxBytes ?? FETCH_MAX_BYTES;
    const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
    const maxRedirects = opts.maxRedirects ?? FETCH_MAX_REDIRECTS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
        let current = checkUrlSyntax(rawUrl).url;
        for (let hop = 0; ; hop++) {
            const { url, host } = checkUrlSyntax(current.toString());
            const target = await resolvePublic(host, resolver);
            let res: TransportResponse;
            try {
                res = await transport({
                    url, address: target.address, family: target.family, timeoutMs, signal: controller.signal,
                    headers: { "user-agent": "PlutomisImport/1.0 (+https://plutomis.com)", accept: "text/html,text/plain,application/pdf;q=0.9,*/*;q=0.1", "accept-encoding": "gzip, deflate, br" },
                });
            } catch (err: any) {
                if (err instanceof ImportError) throw err;
                if (controller.signal.aborted || /timeout|aborted/i.test(String(err?.message))) throw new ImportError(422, "fetch_timeout", "The page took too long to load.");
                throw new ImportError(422, "fetch_failed", "The page could not be loaded.");
            }
            if (res.status >= 300 && res.status < 400 && headerOf(res.headers, "location")) {
                // drain nothing: the body of a redirect is never read
                (res.body as any)?.destroy?.();
                if (hop >= maxRedirects) throw new ImportError(422, "too_many_redirects", "The link redirects too many times.");
                try {
                    current = new URL(headerOf(res.headers, "location"), url);
                } catch {
                    throw new ImportError(422, "fetch_failed", "The link redirects to an invalid address.");
                }
                continue;
            }
            if (res.status < 200 || res.status >= 300) {
                (res.body as any)?.destroy?.();
                throw new ImportError(422, "fetch_failed", res.status === 404 ? "That page was not found." : res.status === 401 || res.status === 403 ? "That page needs a login or does not allow imports." : "The page could not be loaded.");
            }
            const ctHeader = headerOf(res.headers, "content-type");
            const ct = ctHeader.split(";")[0]!.trim().toLowerCase();
            if (!(ALLOWED_CONTENT_TYPES as readonly string[]).includes(ct)) {
                (res.body as any)?.destroy?.();
                throw new ImportError(422, "unsupported_content_type", "Only web pages, plain text and PDF files can be imported from a link.");
            }
            const declared = Number(headerOf(res.headers, "content-length"));
            if (Number.isFinite(declared) && declared > maxBytes && !headerOf(res.headers, "content-encoding")) {
                (res.body as any)?.destroy?.();
                throw new ImportError(422, "fetch_too_large", "The page is larger than 5 MB.");
            }
            const chunks: Buffer[] = [];
            try {
                for await (const c of limited(res.body, headerOf(res.headers, "content-encoding"), maxBytes, controller.signal)) chunks.push(c);
            } catch (err: any) {
                if (err instanceof ImportError) throw err;
                if (controller.signal.aborted) throw new ImportError(422, "fetch_timeout", "The page took too long to load.");
                throw new ImportError(422, "fetch_failed", "The page could not be loaded.");
            }
            const charset = /charset=([^;\s]+)/i.exec(ctHeader)?.[1]?.replace(/["']/g, "").toLowerCase() ?? null;
            return { finalUrl: url.toString(), contentType: ct as FetchedPage["contentType"], bytes: Buffer.concat(chunks), redirects: hop, charset };
        }
    } finally {
        clearTimeout(timer);
    }
}

/** The part of a URL that may be stored: scheme, host and path. Never a query string or fragment (they can carry tokens). */
export function storableUrl(raw: string): string {
    try {
        const u = new URL(raw);
        return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 500);
    } catch {
        return "";
    }
}

/** Decodes page bytes with the declared charset when it is a common one, UTF-8 otherwise. */
export function decodeBody(bytes: Buffer, charset: string | null): string {
    try {
        if (charset && !/^utf-?8$/.test(charset)) return new TextDecoder(charset).decode(bytes);
    } catch { /* unknown label: fall through to UTF-8 */ }
    return bytes.toString("utf8");
}
