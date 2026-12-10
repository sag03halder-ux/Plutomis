/**
 * Pure helpers of the first-party tracking ingest (lib/tracking.ts): registered-domain rules, IP truncation, URL minimisation,
 * attribution touches, privacy signals, bots and the environment switches.
 */
import { describe, expect, it } from "vitest";
import {
    buildTouch, claimsModernBrowser, classifyUserAgent, cleanTitle, cleanValue, earlierTouch, hostAllowed, hostOfOrigin, isBotUserAgent, isTrackingPublicPath, laterTouch, newSiteKey, normaliseDomainEntry,
    privacySignal, sanitizeReferrer, sanitizeUrl, SITE_KEY_RE, trackingIngestEnabled, trackingLimits, trackingPublicUrl, truncateIp, identifyBody, hitBody,
} from "../lib/tracking.js";

describe("registered domains", () => {
    it("normalises what a user types", () => {
        expect(normaliseDomainEntry("https://WWW.Example.com/pricing?x=1")).toBe("www.example.com");
        expect(normaliseDomainEntry("example.com:8080/path")).toBe("example.com");
        expect(normaliseDomainEntry("*.Example.com")).toBe("*.example.com");
        expect(normaliseDomainEntry("localhost")).toBe("localhost");
        for (const bad of ["", "*", "*.com", "com", "192.168.0.1", "exa mple.com", "javascript:alert(1)", 42, null, "a".repeat(300) + ".com"]) expect(normaliseDomainEntry(bad as any), String(bad)).toBeNull();
    });
    it("matches the apex and www, wildcard subdomains only, and nothing that merely ends the same way", () => {
        expect(hostAllowed("example.com", ["example.com"])).toBe(true);
        expect(hostAllowed("www.example.com", ["example.com"])).toBe(true);
        expect(hostAllowed("example.com", ["www.example.com"])).toBe(true);
        expect(hostAllowed("shop.example.com", ["example.com"])).toBe(false);
        expect(hostAllowed("shop.example.com", ["*.example.com"])).toBe(true);
        expect(hostAllowed("a.b.example.com", ["*.example.com"])).toBe(true);
        expect(hostAllowed("example.com", ["*.example.com"])).toBe(false);
        expect(hostAllowed("evilexample.com", ["example.com"])).toBe(false);
        expect(hostAllowed("example.com.evil.io", ["example.com"])).toBe(false);
        expect(hostAllowed("evil.io", ["*.example.com"])).toBe(false);
        expect(hostAllowed(null, ["example.com"])).toBe(false);
        expect(hostAllowed("example.com", [])).toBe(false);
    });
    it("reads the host of an Origin or Referer, http and https only", () => {
        expect(hostOfOrigin("https://Shop.Example.com")).toBe("shop.example.com");
        expect(hostOfOrigin("https://example.com/a/b?c")).toBe("example.com");
        for (const bad of ["null", "", "file:///etc/passwd", "chrome-extension://abc", "not a url", undefined]) expect(hostOfOrigin(bad as any)).toBeNull();
    });
    it("site keys are pk_ plus 32 hex and unique", () => {
        const a = newSiteKey();
        expect(a).toMatch(SITE_KEY_RE);
        expect(newSiteKey()).not.toBe(a);
        expect(SITE_KEY_RE.test("pk_short")).toBe(false);
    });
});

describe("IP truncation", () => {
    it("keeps /24 for IPv4 and /48 for IPv6, and never the full address", () => {
        expect(truncateIp("203.0.113.57")).toBe("203.0.113.0");
        expect(truncateIp("::ffff:198.51.100.23")).toBe("198.51.100.0");
        expect(truncateIp("2001:db8:abcd:12:34:56:78:9a")).toBe("2001:0db8:abcd::");
        expect(truncateIp("2001:db8::1")).toBe("2001:0db8:0000::");
        expect(truncateIp("::1")).toBe("0000:0000:0000::");
        for (const bad of ["not-an-ip", "", null, undefined, 5, "999.1.1.1"]) expect(truncateIp(bad as any)).toBeNull();
    });
});

describe("URLs are minimised", () => {
    it("keeps origin, path and only the tracking parameters; drops the fragment, credentials and every other value", () => {
        const u = sanitizeUrl("https://user:pw@example.com/p/q?utm_source=News&email=a%40b.co&token=s3cret&gclid=G1&utm_campaign=spring#section")!;
        expect(u).toBe("https://example.com/p/q?utm_source=News&utm_campaign=spring&gclid=G1");
        expect(u).not.toMatch(/email|token|s3cret|user|pw|section/);
        expect(sanitizeUrl("https://example.com/")).toBe("https://example.com/");
        for (const bad of ["javascript:alert(1)", "ftp://x.com/", "nope", 5, "https://e.com/" + "a".repeat(3000)]) expect(sanitizeUrl(bad as any)).toBeNull();
    });
    it("a referrer keeps origin and path only", () => {
        expect(sanitizeReferrer("https://www.google.com/search?q=secret+thing#x")).toBe("https://www.google.com/search");
        expect(sanitizeReferrer("")).toBeNull();
        expect(sanitizeReferrer("android-app://com.x")).toBeNull();
    });
});

describe("stored values are sanitised", () => {
    it("tracking values keep printable characters only, without <>\"' and at most 200 characters", () => {
        expect(cleanValue(`<script>alert("x")</script>'a'`)).toBe("scriptalert(x)/scripta");
        expect(cleanValue("a\u0000b\u0007c\u202ed\n")).toBe("abcd");
        expect(cleanValue("x".repeat(500))).toHaveLength(200);
        expect(cleanValue("  <>  ")).toBeNull();
        expect(cleanValue(5 as any)).toBeNull();
    });
    it("titles lose angle brackets and control characters but keep quotes", () => {
        expect(cleanTitle(`<b>Bob's "Shop"</b>\u0000`)).toBe(`bBob's "Shop"/b`);
        expect(cleanTitle("t".repeat(900))).toHaveLength(300);
        expect(cleanTitle("<>")).toBeNull();
    });
    it("utm and click-id values are cleaned in the touch and in the stored URL", () => {
        const { touch } = buildTouch({ url: `https://e.com/?utm_source=a<b>c&utm_campaign=%22x%27y&gclid=${"g".repeat(400)}&utm_term=t%00u` });
        expect(touch.source).toBe("abc");
        expect(touch.campaign).toBe("xy");
        expect(touch.term).toBe("tu");
        expect(touch.gclid).toHaveLength(200);
        expect(JSON.stringify(touch)).not.toMatch(/[<>]/);
        expect(sanitizeUrl(`https://e.com/?utm_source=<i>x</i>&utm_medium=%22q`)).toBe("https://e.com/?utm_source=ix%2Fi&utm_medium=q");
    });
});

describe("attribution touches", () => {
    const now = new Date("2026-03-01T10:00:00Z");
    const t = (url: string, referrer?: string) => buildTouch({ url, referrer, now });
    it("utm parameters win", () => {
        const { touch, hasSignal } = t("https://example.com/lp?utm_source=LinkedIn&utm_medium=Paid&utm_campaign=Q1&utm_term=crm&utm_content=a&gclid=g&li_fat_id=l", "https://google.com/");
        expect(hasSignal).toBe(true);
        expect(touch).toMatchObject({ source: "linkedin", medium: "paid", campaign: "Q1", term: "crm", content: "a", gclid: "g", li_fat_id: "l", at: now.toISOString() });
    });
    it("a utm_source without a medium is (not set)", () => {
        expect(t("https://example.com/?utm_source=newsletter").touch.medium).toBe("(not set)");
    });
    it("click ids stand in for missing utm parameters", () => {
        expect(t("https://example.com/?gclid=abc").touch).toMatchObject({ source: "google", medium: "cpc", gclid: "abc" });
        expect(t("https://example.com/?fbclid=abc").touch).toMatchObject({ source: "facebook", medium: "paid_social" });
        expect(t("https://example.com/?li_fat_id=abc").touch).toMatchObject({ source: "linkedin", medium: "paid_social" });
    });
    it("classifies referrers: search is organic, social is social, others are referral", () => {
        expect(t("https://example.com/", "https://www.google.com/").touch).toMatchObject({ source: "google", medium: "organic" });
        expect(t("https://example.com/", "https://www.google.co.uk/search").touch).toMatchObject({ source: "google", medium: "organic" });
        expect(t("https://example.com/", "https://duckduckgo.com/").touch).toMatchObject({ source: "duckduckgo", medium: "organic" });
        expect(t("https://example.com/", "https://t.co/abc").touch).toMatchObject({ source: "twitter", medium: "social" });
        expect(t("https://example.com/", "https://blog.partner.io/post").touch).toMatchObject({ source: "blog.partner.io", medium: "referral", referrer_host: "blog.partner.io" });
    });
    it("direct and same-site navigation carry no signal", () => {
        const direct = t("https://example.com/");
        expect(direct.hasSignal).toBe(false);
        expect(direct.touch).toMatchObject({ source: "(direct)", medium: "(none)", referrer_host: null });
        expect(t("https://www.example.com/b", "https://example.com/a").hasSignal).toBe(false);
    });
    it("picks the earlier first touch and the later last touch", () => {
        const a = { ...t("https://example.com/").touch, at: "2026-01-01T00:00:00.000Z" };
        const b = { ...t("https://example.com/?utm_source=x").touch, at: "2026-02-01T00:00:00.000Z" };
        expect(earlierTouch(a, b)).toBe(a);
        expect(earlierTouch(null, b)).toBe(b);
        expect(laterTouch(a, b)).toBe(b);
        expect(laterTouch(a, null)).toBe(a);
    });
});

describe("privacy and abuse signals", () => {
    it("Do-Not-Track and Global Privacy Control", () => {
        expect(privacySignal({ dnt: "1" })).toBe(true);
        expect(privacySignal({ "sec-gpc": "1" })).toBe(true);
        expect(privacySignal({ dnt: "0" })).toBe(false);
        expect(privacySignal({})).toBe(false);
        expect(privacySignal(undefined)).toBe(false);
    });
    it("bots and missing user agents are dropped; real browsers are not", () => {
        expect(isBotUserAgent("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
        expect(isBotUserAgent("HeadlessChrome/120")).toBe(true);
        expect(isBotUserAgent("curl/8.4")).toBe(true);
        expect(isBotUserAgent("")).toBe(true);
        expect(isBotUserAgent(undefined)).toBe(true);
        expect(isBotUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")).toBe(false);
    });
    it("stores a coarse device and browser, not the user agent", () => {
        expect(classifyUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1")).toEqual({ device: "mobile", browser: "safari" });
        expect(classifyUserAgent("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0")).toEqual({ device: "desktop", browser: "edge" });
        expect(classifyUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit Safari").device).toBe("tablet");
    });
});

describe("tripwire", () => {
    it("recognises user agents that claim a recent mainstream browser", () => {
        expect(claimsModernBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")).toBe(true);
        expect(claimsModernBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0")).toBe(true);
        expect(claimsModernBrowser("Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0")).toBe(true);
        expect(claimsModernBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toBe(true);
        expect(claimsModernBrowser("Mozilla/5.0 (Windows NT 6.1) AppleWebKit/537.36 Chrome/49.0 Safari/537.36")).toBe(false);
        expect(claimsModernBrowser("python-requests/2.31")).toBe(false);
        expect(claimsModernBrowser(undefined)).toBe(false);
    });
});

describe("configuration", () => {
    it("ingest is off unless TRACKING_INGEST_ENABLED is exactly true", () => {
        expect(trackingIngestEnabled({})).toBe(false);
        for (const v of ["1", "TRUE", "yes", "", "false"]) expect(trackingIngestEnabled({ TRACKING_INGEST_ENABLED: v })).toBe(false);
        expect(trackingIngestEnabled({ TRACKING_INGEST_ENABLED: "true" })).toBe(true);
    });
    it("limits have defaults and are clamped", () => {
        expect(trackingLimits({})).toEqual({ maxBodyBytes: 8192, hitsPerMinute: 300, identifyPerMinute: 20, sitePerMinute: 6000, siteIdentifyPerMinute: 120, ipPerMinute: 600, maxNewPeoplePerDay: 500, maxNewPeoplePerIpPerDay: 50, maxSpilledPeoplePerDay: 2000, hitRetentionDays: 180 });
        expect(trackingLimits({ TRACKING_MAX_BODY_BYTES: "999999999", TRACKING_HIT_RATE_PER_MIN: "0", TRACKING_HIT_RETENTION_DAYS: "abc" })).toMatchObject({ maxBodyBytes: 65536, hitsPerMinute: 1, hitRetentionDays: 180 });
    });
    it("the public base URL comes from config only", () => {
        expect(trackingPublicUrl({})).toBeNull();
        expect(trackingPublicUrl({ TRACKING_PUBLIC_URL: "https://api.example.test/" })).toBe("https://api.example.test");
        expect(trackingPublicUrl({ TRACKING_PUBLIC_URL: "javascript:1" })).toBeNull();
    });
    it("recognises the public path prefix", () => {
        expect(isTrackingPublicPath("/api/v1/t/script.js")).toBe(true);
        expect(isTrackingPublicPath("/api/v1/t/pk_x/hit?x=1")).toBe(true);
        expect(isTrackingPublicPath("/api/v1/tracking/sites")).toBe(false);
        expect(isTrackingPublicPath("/api/v1/crm/people")).toBe(false);
    });
});

describe("body schemas", () => {
    const ids = { vid: "a".repeat(24), sid: "b".repeat(24) };
    it("hit: ids and url required, extra keys stripped", () => {
        expect(hitBody.safeParse({ ...ids, url: "https://e.com/" }).success).toBe(true);
        expect(hitBody.safeParse({ vid: "short", sid: ids.sid, url: "https://e.com/" }).success).toBe(false);
        expect(hitBody.safeParse({ ...ids }).success).toBe(false);
        expect((hitBody.parse({ ...ids, url: "https://e.com/", evil: 1 }) as any).evil).toBeUndefined();
    });
    it("identify: only the whitelisted traits survive", () => {
        const parsed = identifyBody.parse({ ...ids, type: "form", email: "a@b.co", traits: { name: "Ann", password: "x", ssn: "1", company: "Acme" }, form: { id: "f", secret: "x" } });
        expect(parsed.traits).toEqual({ name: "Ann", company: "Acme" });
        expect(parsed.form).toEqual({ id: "f" });
        expect(identifyBody.safeParse({ ...ids, type: "other", email: "a@b.co" }).success).toBe(false);
    });
});
