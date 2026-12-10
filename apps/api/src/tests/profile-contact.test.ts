import { describe, expect, it } from "vitest";
import { activeRoles, candidateCompanyHosts, currentCompanyId, extractCreatorWebsite, extractListedWebsites, extractProfileEmails, extractProfileWebsites, hostOf, pickBestEmail, rankDomains } from "../lib/profile-contact.js";

describe("extractProfileEmails", () => {
    it("reads contact_info.emails, where Unipile puts them (view-profile used to read fields that do not exist)", () => {
        expect(extractProfileEmails({ contact_info: { emails: ["Jane.Doe@Acme.com", "jane@gmail.com"] } })).toEqual(["jane.doe@acme.com", "jane@gmail.com"]);
    });
    it("accepts objects, a single value, the legacy fields, and drops junk and duplicates", () => {
        expect(extractProfileEmails({ contact_info: { emails: [{ email: "a@b.io" }, "not an email", "A@B.io", null] } })).toEqual(["a@b.io"]);
        expect(extractProfileEmails({ contact_info: { emails: "solo@corp.com" } })).toEqual(["solo@corp.com"]);
        expect(extractProfileEmails({ email: "legacy@corp.com", contact_email: "legacy@corp.com" })).toEqual(["legacy@corp.com"]);
        expect(extractProfileEmails({ contact_info: {} })).toEqual([]);
        expect(extractProfileEmails(null)).toEqual([]);
    });
});

describe("pickBestEmail", () => {
    it("prefers an address on the company's own domain, then any non-free provider, then the first", () => {
        expect(pickBestEmail(["me@gmail.com", "jane@acme.com"], { domains: ["acme.com"] })).toBe("jane@acme.com");
        expect(pickBestEmail(["me@gmail.com", "jane@other.org"])).toBe("jane@other.org");
        expect(pickBestEmail(["me@gmail.com", "you@yahoo.com"])).toBe("me@gmail.com");
        expect(pickBestEmail([])).toBeNull();
    });
    it("a subdomain of the company domain counts as the company", () => {
        expect(pickBestEmail(["x@gmail.com", "j@mail.acme.com"], { domains: ["acme.com"] })).toBe("j@mail.acme.com");
    });
});

describe("websites", () => {
    it("lists the profile's websites (strings or objects) plus the creator website, with https added", () => {
        const w = extractProfileWebsites({ websites: ["fox.agency", { url: "https://www.omne.agency/about" }, "fox.agency"], creator_website: { url: "https://omne.agency" } });
        expect(w).toEqual(["https://fox.agency", "https://www.omne.agency/about", "https://omne.agency"]);
        expect(extractProfileWebsites({})).toEqual([]);
    });
    it("candidate company hosts drop LinkedIn, link hubs and social networks", () => {
        expect(candidateCompanyHosts(["https://fox.agency", "https://linktr.ee/jane", "https://calendly.com/jane", "https://www.linkedin.com/in/x", "https://x.com/jane", "https://blog.acme.com"])).toEqual(["fox.agency", "blog.acme.com"]);
    });
    it("hostOf copes with scheme-less, www and garbage", () => {
        expect(hostOf("www.Fox.agency/team")).toBe("fox.agency");
        expect(hostOf("not a url")).toBeNull();
        expect(hostOf("")).toBeNull();
        expect(hostOf(undefined)).toBeNull();
    });
});

describe("currentCompanyId", () => {
    it("takes the current role's company; a person with only past jobs has none (old employers are never used)", () => {
        expect(currentCompanyId([{ company: "Old", company_id: "1", end: "2020-01" }, { company: "Now", company_id: "2", end: null }])).toBe("2");
        expect(currentCompanyId([{ company: "Old", company_id: "1", end: "2020-01" }])).toBeNull();
        expect(currentCompanyId([{ company: "NoId" }])).toBeNull();
        expect(currentCompanyId(undefined)).toBeNull();
    });
});

describe("activeRoles", () => {
    const experience = [
        { company: "Side Co", company_id: "2", position: "Advisor", start: "2022-05", end: null },
        { company: "Main Co", company_id: "1", position: "CEO", start: "2023-09", end: null },
        { company: "Past Co", company_id: "9", position: "Intern", start: "2015-01", end: "2016-01" },
        { company: "Solo", position: "Freelance", start: "2020-01" },
    ];
    it("returns only the roles held now, the latest start first (so the main role is first)", () => {
        const roles = activeRoles(experience);
        expect(roles.map((r) => r.company)).toEqual(["Main Co", "Side Co", "Solo"]);
        expect(roles[0]).toEqual({ company: "Main Co", company_id: "1", position: "CEO", start: "2023-09" });
    });
    it("never returns a past role, so an older job's company is never looked up or stored", () => {
        expect(activeRoles(experience).some((r) => r.company_id === "9")).toBe(false);
    });
    it("copes with {year, month} starts, missing dates (kept in listed order) and junk", () => {
        const r = activeRoles([{ company: "A", company_id: "a", start: { year: 2019, month: 4 } }, { company: "B", company_id: "b", start: { year: 2024 } }, { company: "C", company_id: "c" }]);
        expect(r.map((x) => x.company)).toEqual(["B", "A", "C"]);
        expect(r[1].start).toBe("2019-04");
        expect(activeRoles(undefined)).toEqual([]);
        expect(activeRoles([null, "x"])).toEqual([]);
    });
    it("the main company id is the latest current role that has one", () => {
        expect(currentCompanyId(experience)).toBe("1");
        expect(currentCompanyId([{ company: "Solo", start: "2020-01" }, { company: "Past", company_id: "9", end: "2018-01" }])).toBeNull();
    });
});

describe("listed and creator websites", () => {
    it("keeps them apart so they can be ranked, and together for storage", () => {
        const p = { websites: ["fox.agency", { url: "https://blog.me.dev" }], creator_website: { url: "https://jane.studio" } };
        expect(extractListedWebsites(p)).toEqual(["https://fox.agency", "https://blog.me.dev"]);
        expect(extractCreatorWebsite(p)).toBe("https://jane.studio");
        expect(extractProfileWebsites(p)).toEqual(["https://fox.agency", "https://blog.me.dev", "https://jane.studio"]);
        expect(extractCreatorWebsite({})).toBeNull();
        expect(extractListedWebsites({ websites: "nope" })).toEqual([]);
    });
});

describe("rankDomains", () => {
    it("orders: latest role's site, business-email domain, listed website, creator website, then the other roles' sites", () => {
        const ranked = rankDomains({
            roleDomains: ["main.co", "side.io"],
            emails: ["me@gmail.com", "me@mailhost.com"],
            listedWebsites: ["https://listed.dev", "https://linktr.ee/me"],
            creatorWebsite: "https://creator.studio",
        });
        expect(ranked).toEqual([
            { host: "main.co", source: "company" },
            { host: "mailhost.com", source: "email" },
            { host: "listed.dev", source: "website" },
            { host: "creator.studio", source: "creator" },
            { host: "side.io", source: "other_role" },
        ]);
    });
    it("without a role site the business email domain is the primary; then a listed website; then the creator website", () => {
        expect(rankDomains({ roleDomains: [null], emails: ["a@corp.com"], listedWebsites: ["https://l.dev"] })[0]).toEqual({ host: "corp.com", source: "email" });
        expect(rankDomains({ listedWebsites: ["https://l.dev"], creatorWebsite: "https://c.studio" })[0]).toEqual({ host: "l.dev", source: "website" });
        expect(rankDomains({ creatorWebsite: "https://c.studio" })[0]).toEqual({ host: "c.studio", source: "creator" });
    });
    it("lists each domain once (the first, best source wins) and never offers link hubs, social networks or free providers", () => {
        const ranked = rankDomains({ roleDomains: ["fox.agency"], emails: ["j@fox.agency", "j@yahoo.com"], listedWebsites: ["https://www.fox.agency", "https://calendly.com/j", "https://twitter.com/j"] });
        expect(ranked).toEqual([{ host: "fox.agency", source: "company" }]);
    });
    it("is empty when nothing is known", () => {
        expect(rankDomains({})).toEqual([]);
    });
});
