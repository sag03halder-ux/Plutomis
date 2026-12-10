/**
 * Pure helpers of the first-party tracking ingest (migration 222): configuration, the registered-domain rules, IP
 * truncation, user-agent classification, URL minimisation and the attribution "touch". No database, no Fastify.
 *
 * Privacy rules enforced here:
 *   - an IP address is only ever stored truncated (IPv4 /24, IPv6 /48): truncateIp
 *   - a stored URL keeps origin + path and ONLY the utm / click-id parameters, so a query string like ?email=... is dropped: sanitizeUrl
 *   - a referrer keeps origin + path only: sanitizeReferrer
 */
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";

// ------------------------------------------------------------------------------------------------ configuration

/** Ingest (the public collect routes and the script) is off unless TRACKING_INGEST_ENABLED is exactly "true". */
export const trackingIngestEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.TRACKING_INGEST_ENABLED === "true";

const intEnv = (v: string | undefined, fallback: number, min: number, max: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(Math.max(Math.trunc(n), min), max) : fallback;
};

export type TrackingLimits = {
    /** largest accepted request body, in bytes */
    maxBodyBytes: number;
    /** requests per minute per IP and site key, for page hits */
    hitsPerMinute: number;
    /** requests per minute per IP and site key, for identify and form events (a tighter limit) */
    identifyPerMinute: number;
    /** requests per minute for one site from every address together */
    sitePerMinute: number;
    /** identify and form events per minute for one site from every address together (each can create a CRM person) */
    siteIdentifyPerMinute: number;
    /** requests per minute from one IP across every site key and every public tracking route except the cacheable script (a key-independent bucket) */
    ipPerMinute: number;
    /** people a site may CREATE through tracking in 24 hours; matching an existing person is not limited */
    maxNewPeoplePerDay: number;
    /** new people one source IP (truncated) may create through a site in 24 hours before further ones are created hidden */
    maxNewPeoplePerIpPerDay: number;
    /** hidden (spilled) people a site may accumulate in 24 hours; past it identifies are dropped, so the spill is bounded too */
    maxSpilledPeoplePerDay: number;
    /** raw page hits older than this many days are deleted by pruneTrackingHits */
    hitRetentionDays: number;
};

export function trackingLimits(env: NodeJS.ProcessEnv = process.env): TrackingLimits {
    return {
        maxBodyBytes: intEnv(env.TRACKING_MAX_BODY_BYTES, 8 * 1024, 512, 64 * 1024),
        hitsPerMinute: intEnv(env.TRACKING_HIT_RATE_PER_MIN, 300, 1, 10_000),
        identifyPerMinute: intEnv(env.TRACKING_IDENTIFY_RATE_PER_MIN, 20, 1, 1_000),
        sitePerMinute: intEnv(env.TRACKING_SITE_RATE_PER_MIN, 6000, 10, 1_000_000),
        siteIdentifyPerMinute: intEnv(env.TRACKING_SITE_IDENTIFY_PER_MIN, 120, 1, 100_000),
        ipPerMinute: intEnv(env.TRACKING_IP_RATE_PER_MIN, 600, 1, 100_000),
        maxNewPeoplePerDay: intEnv(env.TRACKING_MAX_NEW_PEOPLE_PER_DAY, 500, 0, 1_000_000),
        maxNewPeoplePerIpPerDay: intEnv(env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY, 50, 0, 100_000),
        maxSpilledPeoplePerDay: intEnv(env.TRACKING_MAX_SPILLED_PEOPLE_PER_DAY, 2000, 0, 10_000_000),
        hitRetentionDays: intEnv(env.TRACKING_HIT_RETENTION_DAYS, 180, 7, 3650),
    };
}

/** Base URL customers' visitors reach the API on (TRACKING_PUBLIC_URL), no trailing slash. Null when unset. */
export function trackingPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
    const v = (env.TRACKING_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
    if (!v) return null;
    try {
        const u = new URL(v);
        return u.protocol === "https:" || u.protocol === "http:" ? `${u.origin}${u.pathname.replace(/\/+$/, "")}` : null;
    } catch {
        return null;
    }
}

/** The path prefix of the public (unauthenticated) routes. plugins/cors.ts answers these from any origin without credentials. */
export const TRACKING_PUBLIC_PREFIX = "/api/v1/t/";
export const isTrackingPublicPath = (url: unknown): boolean => typeof url === "string" && url.split("?")[0]!.toLowerCase().startsWith(TRACKING_PUBLIC_PREFIX);

// ------------------------------------------------------------------------------------------------ site keys and domains

export const SITE_KEY_RE = /^pk_[a-f0-9]{32}$/;
/** A public site key: "pk_" plus 32 hex characters. It identifies the site and authorises nothing else, so it is safe in page source. */
export const newSiteKey = (): string => `pk_${randomBytes(16).toString("hex")}`;

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_RE = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

/**
 * A registered domain from whatever the user typed: "https://www.Example.com/path" -> "www.example.com".
 * Accepts "localhost", a hostname with at least two labels, or "*.example.com" (any subdomain). Returns null otherwise.
 */
export function normaliseDomainEntry(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let v = raw.trim().toLowerCase();
    if (!v || v.length > 255) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(v)) {
        try {
            v = new URL(v).hostname;
        } catch {
            return null;
        }
    } else {
        v = v.split(/[/?#]/)[0]!.replace(/:\d+$/, "");
    }
    v = v.replace(/\.$/, "");
    if (v === "localhost") return v;
    const wildcard = v.startsWith("*.");
    const host = wildcard ? v.slice(2) : v;
    if (!HOST_RE.test(host) || isIP(host) !== 0) return null;
    return wildcard ? `*.${host}` : host;
}

const bare = (h: string) => (h.startsWith("www.") ? h.slice(4) : h);

/**
 * Whether a page host belongs to the registered domains. "example.com" matches example.com and www.example.com; "*.example.com" matches any
 * subdomain (not the bare domain); anything else, including a different port-less host or a look-alike suffix, does not.
 */
export function hostAllowed(host: string | null | undefined, domains: readonly string[]): boolean {
    if (!host) return false;
    const h = host.toLowerCase().replace(/\.$/, "");
    for (const d of domains) {
        if (d.startsWith("*.")) {
            const base = d.slice(2);
            if (h.length > base.length + 1 && h.endsWith(`.${base}`)) return true;
        } else if (bare(h) === bare(d)) {
            return true;
        }
    }
    return false;
}

/** The hostname of an Origin or Referer header value (http and https only), or null. */
export function hostOfOrigin(value: unknown): string | null {
    if (typeof value !== "string" || !value || value === "null") return null;
    try {
        const u = new URL(value);
        return u.protocol === "https:" || u.protocol === "http:" ? u.hostname.toLowerCase() : null;
    } catch {
        return null;
    }
}

// ------------------------------------------------------------------------------------------------ privacy: IP, user agent

function expandIpv6(ip: string): string[] | null {
    let s = ip.toLowerCase().split("%")[0]!;
    if (s.includes(".")) {
        // embedded IPv4 tail (::ffff:1.2.3.4): convert the tail to two hextets
        const i = s.lastIndexOf(":");
        const v4 = s.slice(i + 1).split(".").map(Number);
        if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        s = `${s.slice(0, i + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
    }
    const halves = s.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(":") : [];
    const tail = halves.length === 2 && halves[1] ? halves[1]!.split(":") : [];
    const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
    if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
    const all = [...head, ...Array(fill).fill("0"), ...tail];
    return all.length === 8 && all.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? all.map((g) => g.padStart(4, "0")) : null;
}

/** IPv4 -> first three octets + ".0" (/24); IPv6 -> first three groups + "::" (/48); an IPv4-mapped IPv6 address is treated as IPv4. Null when not an IP. */
export function truncateIp(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let ip = raw.trim();
    if (ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
    const kind = isIP(ip);
    if (kind === 4) {
        const p = ip.split(".");
        return `${p[0]}.${p[1]}.${p[2]}.0`;
    }
    if (kind === 6) {
        const g = expandIpv6(ip);
        if (!g) return null;
        return `${g[0]}:${g[1]}:${g[2]}::`;
    }
    return null;
}

const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|uptime|curl\/|wget|python-requests|httpclient|facebookexternalhit|phantom|puppeteer|playwright|selenium/i;
export const isBotUserAgent = (ua: unknown): boolean => typeof ua !== "string" || ua.trim() === "" || BOT_RE.test(ua);

/** A coarse device class and browser family instead of the raw user agent string. */
export function classifyUserAgent(ua: unknown): { device: "desktop" | "mobile" | "tablet"; browser: string } {
    const s = typeof ua === "string" ? ua : "";
    const device = /ipad|tablet|kindle|silk/i.test(s) || (/android/i.test(s) && !/mobile/i.test(s)) ? "tablet" : /mobi|iphone|ipod|android/i.test(s) ? "mobile" : "desktop";
    const browser = /edg(e|a|ios)?\//i.test(s) ? "edge" : /opr\/|opera/i.test(s) ? "opera" : /firefox|fxios/i.test(s) ? "firefox" : /chrome|crios/i.test(s) ? "chrome" : /safari/i.test(s) ? "safari" : "other";
    return { device, browser };
}

/** True when the user agent claims a recent Chrome, Edge, Firefox or Safari: those always send Sec-Fetch-Site, so a missing header is a tell. */
export function claimsModernBrowser(ua: unknown): boolean {
    if (typeof ua !== "string") return false;
    const v = /(?:Chrome|Edg|Firefox|CriOS|FxiOS)\/(\d+)/.exec(ua) ?? /Version\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//.exec(ua);
    return !!v && Number(v[1]) >= (/Version\//.test(ua) && !/Chrome|Edg/.test(ua) ? 15 : 100);
}

/** True when the request carries a Do-Not-Track or Global Privacy Control signal. */
export function privacySignal(headers: Record<string, unknown> | undefined): boolean {
    const h = headers ?? {};
    const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);
    return String(one(h["dnt"]) ?? "").trim() === "1" || String(one(h["sec-gpc"]) ?? "").trim() === "1";
}

// ------------------------------------------------------------------------------------------------ URLs and touches

/**
 * A tracking value (utm_*, click id, page title) as it is stored: printable characters only (no control, bidi-override or zero-width characters), no `<>"'` (so a value
 * can never carry markup into a UI that forgets to escape it), trimmed, at most `max` characters. Null when nothing is left.
 */
export function cleanValue(v: unknown, max = 200): string | null {
    if (typeof v !== "string") return null;
    // eslint-disable-next-line no-control-regex
    let out = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, "").replace(/[<>"']/g, "");
    out = out.trim().slice(0, max).trim();
    return out || null;
}

/** A page title as it is stored: no control characters, no angle brackets, at most 300 characters. Quotes stay (titles are prose). */
export function cleanTitle(v: unknown): string | null {
    if (typeof v !== "string") return null;
    // eslint-disable-next-line no-control-regex
    const out = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff<>]/g, "").trim().slice(0, 300).trim();
    return out || null;
}

export const TRACKED_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid", "li_fat_id"] as const;
const clip = (v: string | null | undefined, n: number): string | null => {
    if (typeof v !== "string") return null;
    const t = v.trim();
    return t ? t.slice(0, n) : null;
};

/** origin + path + only the tracked parameters (no fragment, no credentials, no other query values). Null when not an http(s) URL. */
export function sanitizeUrl(raw: unknown): string | null {
    if (typeof raw !== "string" || raw.length > 2048) return null;
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        return null;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const keep = new URLSearchParams();
    for (const k of TRACKED_PARAMS) {
        const v = cleanValue(u.searchParams.get(k));
        if (v) keep.set(k, v);
    }
    const q = keep.toString();
    return `${u.origin}${u.pathname}${q ? `?${q}` : ""}`.slice(0, 1000);
}

/** origin + path only. Null when not an http(s) URL. */
export function sanitizeReferrer(raw: unknown): string | null {
    if (typeof raw !== "string" || !raw || raw.length > 2048) return null;
    try {
        const u = new URL(raw);
        return u.protocol === "https:" || u.protocol === "http:" ? `${u.origin}${u.pathname}`.slice(0, 1000) : null;
    } catch {
        return null;
    }
}

export type Touch = {
    source: string;
    medium: string;
    campaign: string | null;
    term: string | null;
    content: string | null;
    gclid: string | null;
    fbclid: string | null;
    li_fat_id: string | null;
    /** hostname of the referrer, null for a direct visit */
    referrer_host: string | null;
    landing_url: string | null;
    at: string;
};

const SEARCH = ["google", "bing", "duckduckgo", "yahoo", "baidu", "ecosia", "yandex", "brave", "startpage", "naver"];
const SOCIAL: Record<string, string> = {
    "facebook.com": "facebook", "l.facebook.com": "facebook", "m.facebook.com": "facebook", "instagram.com": "instagram", "l.instagram.com": "instagram",
    "linkedin.com": "linkedin", "lnkd.in": "linkedin", "t.co": "twitter", "twitter.com": "twitter", "x.com": "twitter", "reddit.com": "reddit",
    "youtube.com": "youtube", "pinterest.com": "pinterest", "news.ycombinator.com": "hackernews", "tiktok.com": "tiktok",
};

function referrerClass(host: string): { source: string; medium: string } {
    const h = bare(host);
    if (SOCIAL[h]) return { source: SOCIAL[h]!, medium: "social" };
    // google.com, www.google.co.uk, search.yahoo.com, duckduckgo.com: a search engine name as the registrable label
    const labels = h.split(".");
    const label = labels.slice(0, -1).filter((p) => SEARCH.includes(p)).pop();
    if (label && labels.length <= 4) return { source: label, medium: "organic" };
    return { source: h, medium: "referral" };
}

/**
 * The attribution touch of one page view. utm_source / utm_medium win; without them a click id decides (gclid -> google/cpc, fbclid ->
 * facebook/paid_social, li_fat_id -> linkedin/paid_social); without those a referrer from another host is classified (search engine -> organic,
 * known social network -> social, anything else -> referral); otherwise it is "(direct)" / "(none)".
 * `hasSignal` is false for a direct visit or navigation inside the same site: such a view never replaces the last touch.
 */
export function buildTouch(input: { url: string; referrer?: string | null; now?: Date }): { touch: Touch; hasSignal: boolean } {
    const u = new URL(input.url);
    const p = (k: string) => cleanValue(u.searchParams.get(k));
    const gclid = p("gclid"), fbclid = p("fbclid"), liFat = p("li_fat_id");
    let refHost: string | null = null;
    try {
        refHost = input.referrer ? new URL(input.referrer).hostname.toLowerCase() : null;
    } catch {
        refHost = null;
    }
    if (refHost && bare(refHost) === bare(u.hostname.toLowerCase())) refHost = null; // inside the same site

    let source = p("utm_source")?.toLowerCase() ?? null;
    let medium = p("utm_medium")?.toLowerCase() ?? null;
    let hasSignal = !!(source || medium || p("utm_campaign"));
    if (!source) {
        if (gclid) [source, medium, hasSignal] = ["google", medium ?? "cpc", true];
        else if (fbclid) [source, medium, hasSignal] = ["facebook", medium ?? "paid_social", true];
        else if (liFat) [source, medium, hasSignal] = ["linkedin", medium ?? "paid_social", true];
        else if (refHost) {
            const c = referrerClass(refHost);
            [source, medium, hasSignal] = [c.source, medium ?? c.medium, true];
        } else [source, medium] = ["(direct)", medium ?? "(none)"];
    } else if (!medium) medium = "(not set)";
    return {
        hasSignal,
        touch: {
            source: source!.slice(0, 255),
            medium: medium!.slice(0, 255),
            campaign: p("utm_campaign"),
            term: p("utm_term"),
            content: p("utm_content"),
            gclid, fbclid, li_fat_id: liFat,
            referrer_host: refHost,
            landing_url: sanitizeUrl(input.url),
            at: (input.now ?? new Date()).toISOString(),
        },
    };
}

/** Parses a stored touch; null when it is missing or malformed. */
export function parseTouch(json: unknown): Touch | null {
    if (typeof json !== "string" || !json) return null;
    try {
        const t = JSON.parse(json);
        return t && typeof t === "object" && typeof t.source === "string" && typeof t.medium === "string" && typeof t.at === "string" ? (t as Touch) : null;
    } catch {
        return null;
    }
}

/** The earlier of two first touches (either may be null). */
export const earlierTouch = (a: Touch | null, b: Touch | null): Touch | null => (!a ? b : !b ? a : Date.parse(b.at) < Date.parse(a.at) ? b : a);
/** The later of two last touches (either may be null). */
export const laterTouch = (a: Touch | null, b: Touch | null): Touch | null => (!a ? b : !b ? a : Date.parse(b.at) > Date.parse(a.at) ? b : a);

// ------------------------------------------------------------------------------------------------ request schemas

const id = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const shortText = (n: number) => z.string().max(n);

/** POST /api/v1/t/:key/hit */
export const hitBody = z.object({
    vid: id,
    sid: id,
    url: shortText(2048),
    ref: shortText(2048).optional(),
    title: shortText(300).optional(),
});

/** The only person fields identify() / a form may set: nothing else a form contains is stored. */
export const traitsSchema = z.object({
    name: shortText(200).optional(),
    first_name: shortText(100).optional(),
    last_name: shortText(100).optional(),
    company: shortText(200).optional(),
    title: shortText(200).optional(),
}).strip();

/** POST /api/v1/t/:key/identify (type "identify" from identify(), "form" from an auto-captured form submit) */
export const identifyBody = z.object({
    type: z.enum(["identify", "form"]),
    vid: id,
    sid: id,
    email: shortText(254),
    traits: traitsSchema.optional(),
    url: shortText(2048).optional(),
    ref: shortText(2048).optional(),
    /** client event id: makes a retried form submit idempotent */
    eid: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
    form: z.object({ id: shortText(100).optional(), name: shortText(100).optional(), action: shortText(300).optional() }).strip().optional(),
});

export type HitBody = z.infer<typeof hitBody>;
export type IdentifyBody = z.infer<typeof identifyBody>;
