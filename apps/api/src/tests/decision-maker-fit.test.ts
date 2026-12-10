import { describe, expect, it } from "vitest";
import { decisionMakerFit, functionsOf, isHiddenMember, looksLikeJobSeeker, namesOtherCompany, titleSegment } from "../lib/decision-maker-fit.js";
import { parseIcp } from "../lib/icp.js";

const icp = parseIcp({ job_keywords: ["sales director"] })!;
const fit = (headline: string, job: string | null = "Sales Director", name = "Pat Doe") => decisionMakerFit({ name, headline }, icp, job);

// headlines taken from a real preview run on LinkedIn data
describe("decisionMakerFit: the wrong directors that got through before", () => {
    it("drops a Director of Engineering at a company hiring a sales director", () => {
        expect(fit("Director of Engineering")).toEqual({ rank: 0, reason: "wrong_function" });
    });
    it("drops a Director of Human Resources", () => {
        expect(fit("Bilingual Human Resources Professional Director of Human Resources")).toEqual({ rank: 0, reason: "wrong_function" });
    });
    it("drops a Director of Onboarding & Technology", () => {
        expect(fit("Director of Onboarding & Technology @ Aleph Ventures")).toEqual({ rank: 0, reason: "wrong_function" });
    });
    it("drops people who say they are looking for work, even with an Owner word in the headline", () => {
        expect(fit("Criminal Justice graduate | Small Business Owner | Administrative & Client Support Professional | Aspiring Federal Investigator")).toEqual({ rank: 0, reason: "job_seeker" });
    });
    it("drops a Chief Engineer: a chief title, but not an officer who buys sales tools", () => {
        expect(fit("Chief Engineer at OriGen.AI | AI + Physics for Complex Systems")).toEqual({ rank: 0, reason: "wrong_function" });
    });
    it("drops a hidden profile", () => {
        expect(fit("Director of Sales and Marketing", "Sales Director", "LinkedIn Member")).toEqual({ rank: 0, reason: "hidden_profile" });
    });
});

describe("decisionMakerFit: who is kept", () => {
    it("keeps owners and chief officers whatever the job is", () => {
        expect(fit("Founder & CEO at CRED iQ", "Senior Sales Director").rank).toBe(4);
        expect(fit("Chief Commercial Officer (CCO) @ CRED iQ", "Senior Sales Director").rank).toBe(4);
        expect(fit("Owner at Mobilo Homes", "Senior Account Executive (Head of Sales track)").rank).toBe(4);
    });
    it("keeps a director or VP of the same function, above a generic one", () => {
        const sales = fit("Vice President of Business Development Enablement at eDist", "Global Director of Sales");
        const plain = fit("Director at Acme", "Global Director of Sales");
        expect(sales.rank).toBe(3.5);
        expect(plain.rank).toBe(2);
        expect(fit("Director of Sales at Acme").rank).toBe(2.5);
    });
    it("is not strict when it cannot tell: a job with no clear function, or a title with none", () => {
        expect(fit("Director of Engineering", "Practice Manager").rank).toBe(2);
        expect(fit("Managing Director").rank).toBeGreaterThan(0);
    });
    it("takes a title from the section that holds it, not from the company or tagline after it", () => {
        expect(fit("Helping teams scale | Director of Sales at Acme | Former engineer").rank).toBe(2.5);
        expect(titleSegment("Director of Sales at Acme | Engineering fan", icp)).toBe("Director of Sales");
    });
    it("trusts titles the user chose", () => {
        const chosen = parseIcp({ job_keywords: ["sales director"], decision_maker_titles: ["Director"] })!;
        expect(decisionMakerFit({ name: "A B", headline: "Director of Engineering" }, chosen, "Sales Director").rank).toBe(3);
    });
    it("still refuses people who are not decision makers at all", () => {
        expect(fit("Account Executive at Acme")).toEqual({ rank: 0, reason: "not_decision_maker" });
        expect(fit("Chief of Staff")).toEqual({ rank: 0, reason: "not_decision_maker" });
    });
});

describe("helpers", () => {
    it("reads functions out of titles", () => {
        expect([...functionsOf("Senior Director of Sales Operations")].sort()).toEqual(["operations", "sales"]);
        expect(functionsOf("Territory Director (West Region)").has("sales")).toBe(true);
        expect(functionsOf("Managing Director").size).toBe(0);
        expect(functionsOf(null).size).toBe(0);
    });
    it("spots job seekers and hidden members", () => {
        expect(looksLikeJobSeeker("Open to work | VP Sales")).toBe(true);
        expect(looksLikeJobSeeker("Founder, building the graduate school of design")).toBe(true);
        expect(looksLikeJobSeeker("VP Sales at Acme")).toBe(false);
        expect(isHiddenMember(" LinkedIn Member ")).toBe(true);
        expect(isHiddenMember("Linda Member")).toBe(false);
    });
});

describe("namesOtherCompany: right title, wrong company", () => {
    const at = (headline: string, name: string, domain: string | null = null) => namesOtherCompany(headline, icp, { name, domain });
    it("flags headlines that name a different employer (real headlines from the dev run)", () => {
        expect(at("Founder/CEO @ Blooma", "Clinically AI")).toBe(true);
        expect(at("Owner/Partner at Condor Pipeline Services, LLC", "Eleven Eleven")).toBe(true);
        expect(at("Founder of Cone Appétit | Editor | Content Writer | SEO/AEO Strategist", "Graphite")).toBe(true);
    });
    it("does not flag the same company under another spelling, or a headline with no employer", () => {
        expect(at("Senior Vice President at SheetLabels.com", "SheetLabels.com | SLI")).toBe(false);
        expect(at("Director of Growth @ Graphite | SEO, AEO, CRO", "Graphite")).toBe(false);
        expect(at("President/Chief Operating Officer at Lion Real Estate Group", "Lion Real Estate Group")).toBe(false);
        expect(at("CEO at GraphiteConnect", "Graphite")).toBe(false);
        expect(at("CEO at Acme Labs", "Safe Co", "acmelabs.com")).toBe(false);           // the domain counts too
        expect(at("VP Sales", "Acme")).toBe(false);
        expect(at("Founder & CEO", "Acme")).toBe(false);
    });
    it("does not read a sentence as an employer", () => {
        expect(at("Head of Research, COO Best Practice Institute and Most Loved Workplace. Helping companies place people at the center of their business strategy.", "Best Practice Institute")).toBe(false);
        expect(at("CEO helping teams work at scale", "Acme")).toBe(false);
    });
    it("makes the fit verdict 0, for owners too, and says why", () => {
        const company = { name: "Clinically AI", domain: null };
        expect(decisionMakerFit({ name: "A B", headline: "Founder/CEO @ Blooma" }, icp, "Sales Director", company)).toEqual({ rank: 0, reason: "other_company" });
        expect(decisionMakerFit({ name: "A B", headline: "CEO at Clinically AI" }, icp, "Sales Director", company).rank).toBe(4);
        expect(decisionMakerFit({ name: "A B", headline: "Founder/CEO @ Blooma" }, icp, "Sales Director").rank).toBe(4);   // no company given: nothing to compare
    });
});


describe("chosen titles: the most senior first (2026-11-18, Shipday)", () => {
    // the founder's own ICP titles; Shipday was found hiring a Marketing Lead
    const icp = parseIcp({ job_keywords: ["lead generation"], decision_maker_titles: ["Agency Owner", "Founder", "Consultant", "Sales Consultant", "Marketing Consultant", "Business Consultant"] })!;
    const shipday = { name: "Shipday", domain: "shipday.com" };
    const people = [
        { name: "Mark Ostler", headline: "Revenue Performance and Growth Strategy Consultant | Ad Spend, Funnels, and Attribution | SMB Businesses" },
        { name: "John Hollingshaus", headline: "COO/CFO - Operations/Supply Chain/Finance Executive, Consultant and Investor" },
        { name: "Moin Ahmed", headline: "Co-founder & CEO at Shipday" },
    ];

    it("the co-founder and CEO outranks a chief officer, who outranks a consultant", () => {
        const ranks = Object.fromEntries(people.map((p) => [p.name, decisionMakerFit(p, icp, "Marketing Lead", shipday).rank]));
        expect(ranks).toEqual({ "Mark Ostler": 3, "John Hollingshaus": 4, "Moin Ahmed": 4.5 });
        // the engine's order (daily-leads.engine.ts): rank first, then LinkedIn's order. Mark was listed first and used to be taken first.
        const order = people
            .map((p, i) => ({ p, i, r: decisionMakerFit(p, icp, "Marketing Lead", shipday).rank }))
            .filter((x) => x.r > 0)
            .sort((a, b) => b.r - a.r || a.i - b.i)
            .map((x) => x.p.name);
        expect(order).toEqual(["Moin Ahmed", "John Hollingshaus", "Mark Ostler"]);
    });

    it("every chosen title still fits (3 or more), and only the title part of the headline counts for seniority", () => {
        const r = (headline: string) => decisionMakerFit({ name: "A B", headline }, icp, "Marketing Lead", shipday).rank;
        expect(r("Agency Owner at Shipday")).toBe(4.5);
        expect(r("Founder, Shipday")).toBe(4.5);
        expect(r("Business Consultant")).toBe(3);
        expect(r("Sales Consultant to CEOs and Founders")).toBe(3);
        expect(r("Marketing Consultant | ex-CEO of a startup")).toBe(3);
        expect(r("Head of Growth, Marketing Consultant")).toBe(3.5);
        expect(r("Executive Assistant to the Founder")).toBe(3);
        expect(r("Senior Vice President, Consultant")).toBe(3.5);
        expect(r("Account Executive at Shipday")).toBe(0); // not a chosen title
    });
});
