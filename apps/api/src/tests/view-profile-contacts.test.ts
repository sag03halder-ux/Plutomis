/** view-profile keeps the emails, websites and company website LinkedIn gives us (it used to drop them). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), increment: vi.fn(), fetchProfile: vi.fn(), company: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../lib/unipile.js", () => ({ fetchLinkedInProfile: mocks.fetchProfile, unipileFetch: vi.fn() }));
vi.mock("../services/linkedin-company.service.js", () => ({ getCompanyWebsite: mocks.company }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-1", row: { id: "acc-1", daily_metrics: null, weekly_connection_limit: 100 } }),
}));

import { viewProfile } from "../services/view-profile.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const lead = (over = {}) => ({ id: "lead-1", status: "initialized", process_step: "profile_view", lead_sheet_id: "s1", campaign_id: "c1", assigned_account_id: "acc-1", email: null, ...over });
const run = () => viewProfile(null, { lead_id: "lead-1", profile_id: "p1", account_id: "acc-1" }, log);
const mainUpdate = () => mocks.execute.mock.calls.find(([sql]) => /UPDATE leads SET profile_id = \?/.test(sql));
const contactUpdate = () => mocks.execute.mock.calls.find(([sql]) => /contact_emails = COALESCE/.test(sql));
// the main update's email is the 8th placeholder: profile_id, profile_url, name, headline, current_company, location, picture, EMAIL
const savedEmail = () => mainUpdate()![1][7];

const connectedProfile = (over = {}) => ({
    provider_id: "prov-1", is_relationship: true,
    contact_info: { emails: ["jane@gmail.com", "jane@fox.agency"] },
    websites: ["fox.agency", "https://linktr.ee/jane", "https://jane-writes.dev"],
    work_experience: [{ company: "Fox", company_id: "777", position: "CEO", start: "2021-03", end: null }],
    ...over,
});

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    Object.values(log).forEach((f) => f.mockReset());
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.increment.mockResolvedValue({ success: true });
    mocks.query.mockResolvedValue([]);
    mocks.company.mockImplementation(async (id: string) => ({ "777": { website: "https://fox.agency", domain: "fox.agency" }, "888": { website: "https://side-project.io", domain: "side-project.io" } } as any)[id] ?? null);
});

// UPDATE parameters: [contact_emails, id,id, website,website, id,id, primary,primary, id,id, source,source, company_id, active_roles, secondary, email_source, lead_id]
const P = { emails: 0, mainId: 1, website: 3, primary: 7, source: 11, roles: 14, secondary: 15, emailSource: 16 };

describe("viewProfile keeps the contact details", () => {
    it("saves the email from contact_info.emails, preferring the one on the company's own domain", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile());
        await run();
        expect(savedEmail()).toBe("jane@fox.agency");
    });

    it("primary domain = the latest role's company site; every other domain goes into one secondary string", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile());
        await run();
        const [, p] = contactUpdate()!;
        expect(JSON.parse(p[P.emails])).toEqual(["jane@gmail.com", "jane@fox.agency"]);
        expect([p[P.mainId], p[P.website], p[P.primary], p[P.source], p[P.emailSource]]).toEqual(["777", "https://fox.agency", "fox.agency", "company", "linkedin"]);
        expect(p[P.secondary]).toBe("jane-writes.dev"); // the email and listed site on fox.agency are the primary; the link hub is dropped
        expect(mocks.company).toHaveBeenCalledWith("777", "uni-1", log);
    });

    it("when the role's site is unknown, the business email domain is the primary", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile({ work_experience: [{ company: "Unknown Ltd", company_id: "404", start: "2021-03", end: null }] }));
        await run();
        const [, p] = contactUpdate()!;
        expect([p[P.primary], p[P.source]]).toEqual(["fox.agency", "email"]);
        expect(p[P.secondary]).toBe("jane-writes.dev");
        expect(p[P.website]).toBeNull();
    });

    it("with no role site and no email: a listed website, then the creator website", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile({ contact_info: {}, work_experience: [], websites: ["https://blog.me.dev"], creator_website: { url: "https://me.studio" } }));
        await run();
        let [, p] = contactUpdate()!;
        expect([p[P.primary], p[P.source], p[P.secondary]]).toEqual(["blog.me.dev", "website", "me.studio"]);
        mocks.execute.mockClear();
        mocks.fetchProfile.mockResolvedValue(connectedProfile({ contact_info: {}, work_experience: [], websites: [], creator_website: { url: "https://me.studio" } }));
        await run();
        [, p] = contactUpdate()!;
        expect([p[P.primary], p[P.source], p[P.secondary]]).toEqual(["me.studio", "creator", null]);
    });

    it("text mentions (About, job description) are not used", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile({ contact_info: {}, work_experience: [], websites: [], summary: "see mention-only.io", }));
        await run();
        const call = contactUpdate();
        expect(call![1][P.primary]).toBeNull();
        expect(JSON.stringify(call![1])).not.toContain("mention-only.io");
    });

    it("a person with two current roles: both are stored, the latest start is the main one, the other's site is secondary", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile({
            work_experience: [
                { company: "Side Project", company_id: "888", position: "Founder", start: "2022-05", end: null },
                { company: "Fox", company_id: "777", position: "CEO", start: "2023-09", end: null },
            ],
        }));
        await run();
        const [, p] = contactUpdate()!;
        expect([p[P.mainId], p[P.primary], p[P.source]]).toEqual(["777", "fox.agency", "company"]);
        expect(JSON.parse(p[P.roles]).map((r: any) => [r.company, r.domain])).toEqual([["Fox", "fox.agency"], ["Side Project", "side-project.io"]]);
        expect(p[P.secondary]).toBe("jane-writes.dev, side-project.io");
        expect(mocks.company).toHaveBeenCalledTimes(2);
    });

    it("an older job's company is never looked up or stored", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile({
            work_experience: [
                { company: "Fox", company_id: "777", start: "2021-03", end: null },
                { company: "Old Employer", company_id: "999", start: "2015-01", end: "2018-06" },
            ],
        }));
        await run();
        expect(mocks.company.mock.calls.map((c) => c[0])).toEqual(["777"]);
        const [, p] = contactUpdate()!;
        expect(JSON.parse(p[P.roles]).map((r: any) => r.company_id)).toEqual(["777"]);
        expect(JSON.stringify(p)).not.toContain("999");
    });

    it("never overwrites an email the lead already has", async () => {
        mocks.queryOne.mockResolvedValue(lead({ email: "kept@own.com" }));
        mocks.fetchProfile.mockResolvedValue(connectedProfile());
        await run();
        expect(savedEmail()).toBe("kept@own.com");
        expect(contactUpdate()![1][P.emailSource]).toBeNull();
    });

    it("a profile we are not connected to (no emails) still saves its roles and domains, and leaves earlier emails alone", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile({ is_relationship: false, contact_info: {} }));
        await run();
        const [, p] = contactUpdate()!;
        expect(p[P.emails]).toBeNull();
        expect(p[P.primary]).toBe("fox.agency");
        expect(savedEmail()).toBeNull();
    });

    it("a failure saving the contact details never breaks the profile view", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        mocks.fetchProfile.mockResolvedValue(connectedProfile());
        mocks.execute.mockImplementation(async (sql: string) => {
            if (/contact_emails = COALESCE/.test(sql)) throw new Error("Unknown column 'primary_domain'");
            return { affectedRows: 1 };
        });
        const result = await run();
        expect(result).toMatchObject({ success: true });
        expect(log.warn).toHaveBeenCalled();
    });
});
