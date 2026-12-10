/** Channel identifier normalisers and the channel kinds in the CRM identifier module (pure). */
import { describe, expect, it } from "vitest";
import { normaliseE164, normaliseRedditUsername, normaliseXHandle, normaliseXUserId, scopedValue, splitScoped } from "../lib/channel-identifiers.js";
import { normalisePersonIdentifier, normalisePhone, PERSON_ID_KINDS, PERSON_KIND_STRENGTH, identifiersFromLead } from "../lib/crm-identifiers.js";
import { channelIdentifier } from "../services/crm/channel-identity.service.js";

describe("x handle", () => {
    it("lowercases, drops @ and profile URLs", () => {
        expect(normaliseXHandle("@Jack")).toBe("jack");
        expect(normaliseXHandle("  JACK ")).toBe("jack");
        expect(normaliseXHandle("https://twitter.com/Jack")).toBe("jack");
        expect(normaliseXHandle("https://x.com/@Jack/status/20?s=1")).toBe("jack");
        expect(normaliseXHandle("mobile.twitter.com/some_one")).toBe("some_one");
    });
    it("rejects what cannot be a handle", () => {
        for (const bad of ["", "a b", "toolonghandle_123456", "ja-ck", "https://x.com/home", "https://x.com/i/flow", 12, null, "@@"]) expect(normaliseXHandle(bad as any)).toBeNull();
    });
});

describe("x user id", () => {
    it("is the numeric id", () => {
        expect(normaliseXUserId("783214")).toBe("783214");
        expect(normaliseXUserId(783214)).toBe("783214");
        expect(normaliseXUserId("00783214")).toBe("783214");
        expect(normaliseXUserId("12a")).toBeNull();
        expect(normaliseXUserId("")).toBeNull();
    });
});

describe("reddit username", () => {
    it("strips u/, /u/, @ and profile URLs, lowercases", () => {
        expect(normaliseRedditUsername("u/Spez")).toBe("spez");
        expect(normaliseRedditUsername("/u/Spez")).toBe("spez");
        expect(normaliseRedditUsername("user/Spez")).toBe("spez");
        expect(normaliseRedditUsername("https://old.reddit.com/user/Spez/")).toBe("spez");
        expect(normaliseRedditUsername("https://www.reddit.com/u/Spez?x=1")).toBe("spez");
        expect(normaliseRedditUsername("Some-User_9")).toBe("some-user_9");
    });
    it("rejects invalid names", () => {
        for (const bad of ["", "ab", "a".repeat(21), "has space", "u/", "x@y", 5]) expect(normaliseRedditUsername(bad as any)).toBeNull();
    });
});

describe("scoped ids", () => {
    it("joins scope and id, so two pages never collide", () => {
        expect(scopedValue("1001", "55")).toBe("1001:55");
        expect(scopedValue("1002", "55")).toBe("1002:55");
        expect(scopedValue(1001, 55)).toBe("1001:55");
        expect(splitScoped("1001:55")).toEqual({ scope: "1001", id: "55" });
    });
    it("cannot be injected through the separator or letters", () => {
        expect(scopedValue("1:2", "3")).toBeNull();
        expect(scopedValue("1", "2:3")).toBeNull();
        expect(scopedValue("", "3")).toBeNull();
        expect(scopedValue("1", " ")).toBeNull();
        expect(scopedValue("page", "3")).toBeNull();
        expect(splitScoped("1:2:3")).toBeNull();
    });
});

describe("numbers above 2^53 are never turned into ids", () => {
    it("a number is accepted only as a safe integer; a longer id must arrive as a string", () => {
        const big = 17841400000000001; // not representable: this literal is already 17841400000000000
        expect(Number.isSafeInteger(big)).toBe(false);
        expect(scopedValue("1001", big)).toBeNull();
        expect(scopedValue(big, "5")).toBeNull();
        expect(scopedValue("1001", "17841400000000001")).toBe("1001:17841400000000001");
        expect(scopedValue(1001, 9007199254740991)).toBe("1001:9007199254740991");
        expect(normaliseXUserId(big)).toBeNull();
        expect(normaliseXUserId("17841400000000001")).toBe("17841400000000001");
        expect(normaliseE164(big, { assumeInternational: true })).toBeNull();
        expect(normaliseE164(14155550123, { assumeInternational: true })).toBe("+14155550123");
        expect(channelIdentifier({ kind: "instagram_id", scope: "17841", value: big })).toBeNull();
        expect(channelIdentifier({ kind: "instagram_id", scope: "17841", value: "17841400000000001" })).toEqual({ kind: "instagram_id", value_norm: "17841:17841400000000001" });
    });
});

describe("lookalike characters and trailing slashes", () => {
    it("rejects non-ASCII before lowercasing (the Kelvin sign folds to k)", () => {
        expect(normaliseXHandle("\u212Aate")).toBeNull();
        expect(normaliseXHandle("@\u212Aate")).toBeNull();
        expect(normaliseXHandle("https://x.com/\u212Aate")).toBeNull();
        expect(normaliseXHandle("kate")).toBe("kate");
        expect(normaliseXHandle("\u0130van")).toBeNull();
        expect(normaliseRedditUsername("u/\u212Aate")).toBeNull();
        expect(normaliseRedditUsername("\u212Aate_9")).toBeNull();
        expect(normaliseRedditUsername("\u017Fpez")).toBeNull();
        expect(normaliseRedditUsername("kate_9")).toBe("kate_9");
    });
    it("a trailing slash normalises", () => {
        expect(normaliseRedditUsername("u/Spez/")).toBe("spez");
        expect(normaliseRedditUsername("/u/Spez//")).toBe("spez");
        expect(normaliseXHandle("@Jack/")).toBe("jack");
        expect(normaliseXHandle("https://x.com/Jack/")).toBe("jack");
    });
});

describe("E.164", () => {
    it("normalises written and WhatsApp forms", () => {
        expect(normaliseE164("+1 (415) 555-0123")).toBe("+14155550123");
        expect(normaliseE164("0044 7911 123456")).toBe("+447911123456");
        expect(normaliseE164("14155550123", { assumeInternational: true })).toBe("+14155550123");
        expect(normaliseE164(14155550123, { assumeInternational: true })).toBe("+14155550123");
    });
    it("rejects a number it cannot place", () => {
        expect(normaliseE164("4155550123")).toBeNull();
        expect(normaliseE164("+0123456789")).toBeNull();
        expect(normaliseE164("+123")).toBeNull();
        expect(normaliseE164("+1234567890123456")).toBeNull();
        expect(normaliseE164("+1415abc5550123")).toBeNull();
        expect(normaliseE164("+1+415555012")).toBeNull();
    });
});

describe("kinds in the CRM identifier module", () => {
    it("keeps the original six first and ranks channel kinds after phone", () => {
        expect(PERSON_ID_KINDS.slice(0, 6)).toEqual(["linkedin_provider_id", "member_urn", "sales_nav_id", "linkedin_slug", "email", "phone"]);
        expect(PERSON_ID_KINDS).toEqual(expect.arrayContaining(["facebook_psid", "instagram_id", "x_user_id", "x_handle", "reddit_username"]));
        for (const k of ["facebook_psid", "instagram_id", "x_user_id", "x_handle", "reddit_username"] as const) expect(PERSON_KIND_STRENGTH[k]).toBeGreaterThan(PERSON_KIND_STRENGTH.phone);
    });
    it("existing normalisation is unchanged", () => {
        expect(normalisePhone("4155550123")).toBe("4155550123");
        expect(normalisePhone("+1 415 555 0123")).toBe("+14155550123");
        expect(normalisePersonIdentifier("email", "Jane@Acme.com")).toBe("jane@acme.com");
        expect(identifiersFromLead({ profile_id: "jane-doe", email: "J@A.com" }).map((i) => i.kind)).toEqual(["linkedin_slug", "email"]);
    });
    it("normalisePersonIdentifier routes channel kinds", () => {
        expect(normalisePersonIdentifier("x_handle", "@Jack")).toBe("jack");
        expect(normalisePersonIdentifier("reddit_username", "u/Spez")).toBe("spez");
        expect(normalisePersonIdentifier("facebook_psid", "1001:55")).toBe("1001:55");
        expect(normalisePersonIdentifier("facebook_psid", "55")).toBeNull();
    });
});

describe("channelIdentifier", () => {
    it("builds scoped ids from scope + id and refuses a scoped kind with no scope", () => {
        expect(channelIdentifier({ kind: "facebook_psid", scope: "1001", value: "55" })).toEqual({ kind: "facebook_psid", value_norm: "1001:55" });
        expect(channelIdentifier({ kind: "instagram_id", scope: 17841, value: "9" })).toEqual({ kind: "instagram_id", value_norm: "17841:9" });
        expect(channelIdentifier({ kind: "instagram_id", value: "17841:9" })).toEqual({ kind: "instagram_id", value_norm: "17841:9" });
        expect(channelIdentifier({ kind: "facebook_psid", value: "55" })).toBeNull();
        expect(channelIdentifier({ kind: "facebook_psid", scope: "10:1", value: "55" })).toBeNull();
    });
    it("a WhatsApp number is a phone in E.164, the same value a +prefixed phone gets", () => {
        expect(channelIdentifier({ kind: "phone", value: "14155550123", assume_e164: true })).toEqual({ kind: "phone", value_norm: "+14155550123" });
        expect(channelIdentifier({ kind: "phone", value: "+1 415 555 0123" })).toEqual({ kind: "phone", value_norm: "+14155550123" });
        expect(channelIdentifier({ kind: "phone", value: "123", assume_e164: true })).toBeNull();
    });
    it("covers linkedin URLs, email and handles", () => {
        expect(channelIdentifier({ kind: "linkedin_url", value: "https://www.linkedin.com/in/Jane-Doe/" })).toEqual({ kind: "linkedin_slug", value_norm: "jane-doe" });
        expect(channelIdentifier({ kind: "linkedin_url", value: "https://www.linkedin.com/in/ACoAAAJaneDoe1234567890" })).toEqual({ kind: "linkedin_provider_id", value_norm: "ACoAAAJaneDoe1234567890" });
        expect(channelIdentifier({ kind: "email", value: " Jane@Acme.COM " })).toEqual({ kind: "email", value_norm: "jane@acme.com" });
        expect(channelIdentifier({ kind: "x_handle", value: "@Jack" })).toEqual({ kind: "x_handle", value_norm: "jack" });
        expect(channelIdentifier({ kind: "reddit_username", value: "u/Spez" })).toEqual({ kind: "reddit_username", value_norm: "spez" });
        expect(channelIdentifier({ kind: "bogus" as any, value: "x" })).toBeNull();
    });
});
