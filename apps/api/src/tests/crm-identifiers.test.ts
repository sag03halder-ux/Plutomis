/**
 * Identifier normalisation for CRM identity resolution: one table per kind of identifier. Pure functions.
 */
import { describe, expect, it } from "vitest";
import {
    companyDomain,
    companyKeyFromLead,
    domainOfEmail,
    identifiersFromLead,
    isNonCompanyDomain,
    normaliseCompanyName,
    normaliseDomain,
    normaliseEmail,
    normalisePersonIdentifier,
    normalisePhone,
    parseProfileUrl,
} from "../lib/crm-identifiers.js";

const ACO = "ACoAAAJaneDoe1234567890";

describe("normaliseEmail", () => {
    it.each([
        ["Jane@Acme.COM", "jane@acme.com"],
        ["  jane@acme.com ", "jane@acme.com"],
        ["mailto:Jane@Acme.com", "jane@acme.com"],
        ["not-an-email", null],
        ["a@b", null],
        ["a b@c.com", null],
        ["", null],
        [null, null],
        [42, null],
    ])("%s -> %s", (input, expected) => {
        expect(normaliseEmail(input)).toBe(expected);
    });
    it("takes the domain of an address", () => {
        expect(domainOfEmail("Jane@Sub.Acme.com")).toBe("sub.acme.com");
        expect(domainOfEmail("nope")).toBeNull();
    });
});

describe("normalisePhone", () => {
    it.each([
        ["+1 (415) 555-0100", "+14155550100"],
        ["0044 20 7946 0958", "+442079460958"],
        ["415-555-0100", "4155550100"],
        ["12", null],
        ["abc", null],
        ["+1234567890123456789", null],
    ])("%s -> %s", (input, expected) => {
        expect(normalisePhone(input)).toBe(expected);
    });
});

describe("parseProfileUrl", () => {
    it.each([
        ["https://www.linkedin.com/in/Jane-Doe/", { kind: "linkedin_slug", value: "jane-doe" }],
        ["linkedin.com/in/jane-doe?utm_source=x", { kind: "linkedin_slug", value: "jane-doe" }],
        ["https://de.linkedin.com/in/j%C3%BCrgen-m", { kind: "linkedin_slug", value: "jürgen-m" }],
        [`https://www.linkedin.com/in/${ACO}`, { kind: "linkedin_provider_id", value: ACO }],
        ["https://www.linkedin.com/sales/lead/ACwAAAbcdefghijkl,NAME_SEARCH,x1", { kind: "sales_nav_id", value: "ACwAAAbcdefghijkl" }],
        ["https://www.linkedin.com/company/acme", null],
        ["https://example.com/in/jane", null],
        ["", null],
        [undefined, null],
    ])("%s", (input, expected) => {
        expect(parseProfileUrl(input)).toEqual(expected);
    });
});

describe("normalisePersonIdentifier", () => {
    it.each([
        ["linkedin_provider_id", ACO, ACO],
        ["linkedin_provider_id", "jane-doe", null],
        ["linkedin_slug", "Jane-Doe", "jane-doe"],
        ["linkedin_slug", "https://www.linkedin.com/in/Jane-Doe/", "jane-doe"],
        ["member_urn", "urn:li:member:12345", "urn:li:member:12345"],
        ["member_urn", "URN:LI:MEMBER:12345", "urn:li:member:12345"],
        ["member_urn", "urn:li:member:abc", null],
        ["sales_nav_id", "ACwAAAbcdefghijkl", "ACwAAAbcdefghijkl"],
        ["sales_nav_id", "short", null],
        ["email", "A@B.io", "a@b.io"],
    ] as const)("%s %s -> %s", (kind, input, expected) => {
        expect(normalisePersonIdentifier(kind, input)).toBe(expected);
    });
    it("keeps the case of provider ids (they are case sensitive)", () => {
        expect(normalisePersonIdentifier("linkedin_provider_id", ACO)).not.toBe(ACO.toLowerCase());
    });
});

describe("identifiersFromLead", () => {
    it("reads every form of id a lead carries, strongest first, de-duplicated", () => {
        const ids = identifiersFromLead({
            profile_id: ACO,
            member_urn: `urn:li:fsd_profile:${ACO}`,
            profile_url: "https://www.linkedin.com/in/Jane-Doe/",
            email: "Jane@Acme.com",
            contact_emails: JSON.stringify(["jane@acme.com", "j.doe@other.io"]),
        });
        expect(ids).toEqual([
            { kind: "linkedin_provider_id", value_norm: ACO },
            { kind: "linkedin_slug", value_norm: "jane-doe" },
            { kind: "email", value_norm: "j.doe@other.io" },
            { kind: "email", value_norm: "jane@acme.com" },
        ]);
    });
    it("treats a vanity profile_id as a slug and a LinkedIn URL in profile_id as a URL", () => {
        expect(identifiersFromLead({ profile_id: "Jane-Doe" })).toEqual([{ kind: "linkedin_slug", value_norm: "jane-doe" }]);
        expect(identifiersFromLead({ profile_id: "https://www.linkedin.com/in/jane-doe" })).toEqual([{ kind: "linkedin_slug", value_norm: "jane-doe" }]);
    });
    it("ignores numbers, blanks and junk, and reads a member urn", () => {
        expect(identifiersFromLead({ profile_id: "12345678", member_urn: "urn:li:member:42" })).toEqual([{ kind: "member_urn", value_norm: "urn:li:member:42" }]);
        expect(identifiersFromLead({ profile_id: "", member_urn: "", profile_url: "", email: "x" })).toEqual([]);
    });
    it("accepts contact_emails as a plain comma separated list", () => {
        expect(identifiersFromLead({ contact_emails: "a@x.io, B@y.io" }).map((i) => i.value_norm)).toEqual(["a@x.io", "b@y.io"]);
    });
});

describe("domains", () => {
    it.each([
        ["https://www.Acme.com/about?x=1", "acme.com"],
        ["acme.com:8080", "acme.com"],
        ["jane@Sub.Acme.com", "sub.acme.com"],
        ["http://user:pw@acme.io/", "acme.io"],
        ["localhost", null],
        ["10.0.0.1", null],
        ["not a domain", null],
    ])("normaliseDomain %s -> %s", (input, expected) => {
        expect(normaliseDomain(input)).toBe(expected);
    });
    it.each([
        ["gmail.com", true],
        ["outlook.com", true],
        ["linkedin.com", true],
        ["someone.wordpress.com", true],
        ["acme.com", false],
    ])("isNonCompanyDomain %s -> %s", (d, expected) => {
        expect(isNonCompanyDomain(d)).toBe(expected);
    });
    it("free-mail and social domains never become a company domain", () => {
        expect(companyDomain("jane@gmail.com")).toBeNull();
        expect(companyDomain("https://linkedin.com/company/acme")).toBeNull();
        expect(companyDomain("https://www.acme.com")).toBe("acme.com");
    });
});

describe("normaliseCompanyName", () => {
    it.each([
        ["Acme Inc.", "acme"],
        ["ACME, Inc", "acme"],
        ["Acme & Sons Ltd", "acme and sons"],
        ["Société Générale S.A.", "societe generale"],
        ["Inc", "inc"],
        ["A", null],
        ["", null],
    ])("%s -> %s", (input, expected) => {
        expect(normaliseCompanyName(input)).toBe(expected);
    });
});

describe("companyKeyFromLead", () => {
    it("uses the LinkedIn id and a company or email domain, plus the name as an alternative", () => {
        const key = companyKeyFromLead({ company_id: "1234", current_company: "Acme Inc.", primary_domain: "Acme.com", primary_domain_source: "company", company_website: "https://acme.com" });
        expect(key?.identifiers).toEqual([
            { kind: "linkedin_company_id", value_norm: "1234" },
            { kind: "domain", value_norm: "acme.com" },
            { kind: "name_alt", value_norm: "acme" },
        ]);
        expect(key?.name_only).toBe(false);
    });
    it("a website listed on the person's own profile or a free-mail domain is not a company domain", () => {
        expect(companyKeyFromLead({ primary_domain: "janedoe.com", primary_domain_source: "creator", current_company: "Freelance" })?.name_only).toBe(true);
        expect(companyKeyFromLead({ primary_domain: "gmail.com", primary_domain_source: "email" })).toBeNull();
        expect(companyKeyFromLead({ primary_domain: "yahoo.com", primary_domain_source: "email", current_company: "Self employed" })?.domain).toBeNull();
    });
    it("a name alone makes a name-only key; nothing at all makes none", () => {
        expect(companyKeyFromLead({ current_company: "Globex" })).toMatchObject({ name_only: true, domain: null });
        expect(companyKeyFromLead({})).toBeNull();
    });
});
