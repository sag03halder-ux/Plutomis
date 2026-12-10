import { describe, expect, it, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { COVER_PRESETS, LINK_KINDS, PAGE_ACCENTS, isSafeHttpsUrl, pageImageKindParam, pageImageQuery, publicPageBookBody, putPageBody, slugProblem } from "../lib/booking-page-schemas.js";
import { parseManageToken, signManageToken } from "../services/booking/manage-token.js";

beforeAll(() => {
    process.env.BOOKING_TOKEN_SECRET = "unit-test-secret-unit-test-secret";
});

describe("slugProblem", () => {
    it("accepts plain slugs and rejects reserved, short, long and malformed ones", () => {
        expect(slugProblem("ana-silva")).toBeNull();
        expect(slugProblem("a1b")).toBeNull();
        for (const bad of ["ab", "api", "admin", "Ana", "ana_silva", "ana--silva", "-ana", "ana-", "x".repeat(49), "ana silva", "bkl_token"]) expect(slugProblem(bad), bad).not.toBeNull();
    });
});

describe("putPageBody", () => {
    it("takes only the page fields, an accent from the token list, and lowercases the slug", () => {
        const ok = putPageBody.safeParse({ slug: " Ana-Silva ", accent: "amber", is_enabled: true, meeting_type_ids: [randomUUID()] });
        expect(ok.success).toBe(true);
        if (ok.success) expect(ok.data.slug).toBe("ana-silva");
        expect(putPageBody.safeParse({ accent: "#fff" }).success).toBe(false);
        expect(putPageBody.safeParse({ color: "red" }).success).toBe(false);
        expect(putPageBody.safeParse({ title: "x".repeat(121) }).success).toBe(false);
        expect(PAGE_ACCENTS).toEqual(["primary", "green", "amber", "slate"]);
    });
});

describe("publicPageBookBody", () => {
    const base = { meeting_type: "intro-call", slot_token: "s".repeat(30), starts_at: "2026-11-05T10:00:00Z", attendee_name: "Vera", attendee_email: " Vera@Example.COM ", attendee_timezone: "Europe/Berlin", idempotency_key: "k".repeat(12) };
    it("normalises the email and demands a real IANA zone", () => {
        const r = publicPageBookBody.safeParse(base);
        expect(r.success && r.data.attendee_email).toBe("vera@example.com");
        expect(publicPageBookBody.safeParse({ ...base, attendee_timezone: "Etc/GMT+5" }).success).toBe(false);
        expect(publicPageBookBody.safeParse({ ...base, attendee_email: "nope" }).success).toBe(false);
        expect(publicPageBookBody.safeParse({ ...base, lead_id: randomUUID() }).success).toBe(false);
        expect(publicPageBookBody.safeParse({ ...base, starts_at: "2026-11-05T10:00" }).success).toBe(false);
    });
});

describe("manage token", () => {
    it("round trips, is opaque, and refuses tampering, expiry and other lengths", () => {
        const id = randomUUID();
        const exp = Date.now() + 86_400_000;
        const t = signManageToken(id, exp);
        expect(t).toHaveLength(67);
        expect(t).not.toContain(id.slice(0, 8));
        expect(parseManageToken(t)).toEqual({ bookingId: id, expiresAtMs: exp });
        expect(signManageToken(id, exp)).not.toBe(t);
        const flipped = t.slice(0, 30) + (t[30] === "A" ? "B" : "A") + t.slice(31);
        expect(parseManageToken(flipped)).toBeNull();
        expect(parseManageToken(t, exp + 1)).toBeNull();
        expect(parseManageToken(t + "A")).toBeNull();
        expect(parseManageToken(id)).toBeNull();
        expect(parseManageToken(undefined)).toBeNull();
    });
});

describe("putPageBody profile fields (migration 96)", () => {
    const link = (url: string, kind = "website") => ({ links: [{ kind, url }] });
    it("accepts a headline, an about text, a built-in cover and up to four https links", () => {
        const ok = putPageBody.safeParse({ headline: " Founder at Northwind ", about: "Two\nlines", cover_preset: "blobs", links: LINK_KINDS.slice(0, 4).map((kind) => ({ kind, url: "https://example.com/a?b=c#d" })) });
        expect(ok.success).toBe(true);
        if (ok.success) expect(ok.data.headline).toBe("Founder at Northwind");
        for (const preset of COVER_PRESETS) expect(putPageBody.safeParse({ cover_preset: preset }).success).toBe(true);
        expect(COVER_PRESETS).toEqual(["waves", "grid", "dots", "blobs", "rays", "plain"]);
        expect(LINK_KINDS).toEqual(["linkedin", "website", "x", "youtube", "other"]);
    });
    it("takes null and empty text as clearing", () => {
        const r = putPageBody.safeParse({ headline: "", about: "  ", cover_preset: null, links: [] });
        expect(r.success && r.data).toMatchObject({ headline: null, about: null, cover_preset: null, links: [] });
        expect(putPageBody.safeParse({ headline: null, about: null }).success).toBe(true);
    });
    it("caps lengths: headline 160 on one line, about 2000, links 4", () => {
        expect(putPageBody.safeParse({ headline: "x".repeat(160) }).success).toBe(true);
        expect(putPageBody.safeParse({ headline: "x".repeat(161) }).success).toBe(false);
        expect(putPageBody.safeParse({ headline: "two\nlines" }).success).toBe(false);
        expect(putPageBody.safeParse({ about: "x".repeat(2000) }).success).toBe(true);
        expect(putPageBody.safeParse({ about: "x".repeat(2001) }).success).toBe(false);
        expect(putPageBody.safeParse({ links: Array.from({ length: 5 }, () => ({ kind: "other", url: "https://example.com" })) }).success).toBe(false);
    });
    it("links are https only, 300 characters at most, of a known kind, with no other keys", () => {
        expect(putPageBody.safeParse(link("https://example.com/" + "a".repeat(270))).success).toBe(true);
        expect(putPageBody.safeParse(link("https://example.com/" + "a".repeat(290))).success).toBe(false);
        for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "http://example.com", "//example.com", "example.com", "ftp://example.com", "https://", "https://localhost", "https://user:pw@example.com", "https://exa mple.com", "https://example.com/\nfoo", " javascript:https://example.com", "https://example.com/<script>", 'https://example.com/"onclick=', "https:\\example.com", ""]) {
            expect(putPageBody.safeParse(link(bad)).success, JSON.stringify(bad)).toBe(false);
            expect(isSafeHttpsUrl(bad), JSON.stringify(bad)).toBe(false);
        }
        expect(putPageBody.safeParse(link("https://example.com", "tiktok")).success).toBe(false);
        expect(putPageBody.safeParse({ links: [{ kind: "x", url: "https://x.com/a", rel: "me" }] }).success).toBe(false);
        expect(putPageBody.safeParse({ links: [{ kind: "x" }] }).success).toBe(false);
    });
    it("rejects a cover preset outside the list and any attempt to set keys, versions or ids", () => {
        expect(putPageBody.safeParse({ cover_preset: "confetti" }).success).toBe(false);
        expect(putPageBody.safeParse({ cover_preset: "<svg>" }).success).toBe(false);
        for (const k of ["photo_key", "cover_key", "logo_key", "photo_v", "cover_v", "logo_v", "photo_url", "links_json", "id"]) expect(putPageBody.safeParse({ [k]: "x" }).success, k).toBe(false);
    });
});

describe("image route params", () => {
    it("kind is photo, cover or logo; the query takes only user_id, workspace_id and a version", () => {
        for (const k of ["photo", "cover", "logo"]) expect(pageImageKindParam.safeParse(k).success).toBe(true);
        for (const k of ["avatar", "Photo", "photo.png", "../photo", ""]) expect(pageImageKindParam.safeParse(k).success).toBe(false);
        expect(pageImageQuery.safeParse({ user_id: "u1", version: "3" }).success).toBe(true);
        expect(pageImageQuery.safeParse({ version: "0" }).success).toBe(false);
        expect(pageImageQuery.safeParse({ key: "x" }).success).toBe(false);
    });
});
