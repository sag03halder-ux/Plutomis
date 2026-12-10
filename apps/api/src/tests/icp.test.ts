import { describe, expect, it } from "vitest";
import { decisionMakerQuery, decisionMakerRank, icpMismatch, isDecisionMaker, parseIcp } from "../lib/icp.js";

const base = { job_keywords: ["head of sales"] };

describe("parseIcp", () => {
    it("accepts an object or its JSON text and fills the defaults", () => {
        const icp = parseIcp(base)!;
        expect(icp.daily_target).toBe(14);
        expect(icp.max_people_per_company).toBe(2);
        expect(parseIcp(JSON.stringify({ ...base, daily_target: 5 }))!.daily_target).toBe(5);
    });
    it("rejects what cannot be used instead of guessing", () => {
        for (const bad of [null, undefined, "", "{not json", {}, { job_keywords: [] }, { job_keywords: ["x"] }, { job_keywords: ["a b", "c d", "e f", "g h", "i j", "k l"] },
            { ...base, daily_target: 0 }, { ...base, daily_target: 51 }, { ...base, daily_target: 2.5 }, { ...base, headcount_min: 50, headcount_max: 10 },
            { ...base, headcount_min: 0 }, { ...base, max_people_per_company: 4 }]) {
            expect(parseIcp(bad)).toBeNull();
        }
    });
    it("allows only a minimum, only a maximum, or both", () => {
        expect(parseIcp({ ...base, headcount_min: 10 })).not.toBeNull();
        expect(parseIcp({ ...base, headcount_max: 200 })).not.toBeNull();
        expect(parseIcp({ ...base, headcount_min: 10, headcount_max: 10 })).not.toBeNull();
    });
});

describe("icpMismatch", () => {
    const icp = parseIcp({ ...base, headcount_min: 10, headcount_max: 200, industries: ["software", "marketing"] })!;
    it("passes a company inside the headcount and industry", () => {
        expect(icpMismatch({ employee_count: 60, industry: "Software Development" }, icp)).toBeNull();
        expect(icpMismatch({ employee_count: 10, industry: "Marketing Services" }, icp)).toBeNull();
        expect(icpMismatch({ employee_count: 200, industry: "marketing" }, icp)).toBeNull();
    });
    it("names the reason when it does not fit", () => {
        expect(icpMismatch({ employee_count: 9, industry: "Software" }, icp)).toBe("headcount");
        expect(icpMismatch({ employee_count: 201, industry: "Software" }, icp)).toBe("headcount");
        expect(icpMismatch({ employee_count: null, industry: "Software" }, icp)).toBe("no_headcount");
        expect(icpMismatch({ employee_count: 60, industry: "Construction" }, icp)).toBe("industry");
        expect(icpMismatch({ employee_count: 60, industry: null }, icp)).toBe("industry");
    });
    it("does not ask for what the ICP does not limit", () => {
        const open = parseIcp(base)!;
        expect(icpMismatch({ employee_count: null, industry: null }, open)).toBeNull();
        expect(icpMismatch({ employee_count: 1, industry: "anything" }, parseIcp({ ...base, industries: ["any"] })!)).toBeNull();
    });
});

describe("decision makers", () => {
    const icp = parseIcp(base)!;
    it("recognises owner and executive titles as whole words", () => {
        for (const h of ["CEO at Acme", "Founder & CEO", "Co-Founder, Acme", "VP of Sales | Acme", "Head of Growth", "Marketing Director at X", "Managing Director", "Owner", "President of Acme", "Chief Revenue Officer"]) {
            expect(isDecisionMaker(h, icp), h).toBe(true);
        }
    });
    it("does not match inside other words or on other roles", () => {
        for (const h of ["Directory Assistant", "Ceoanne Smith", "Software Engineer", "Sales Representative", "Office Manager", "", "   ", undefined, null, 42]) {
            expect(isDecisionMaker(h as any, icp), String(h)).toBe(false);
        }
    });
    it("uses the ICP's own titles when it has them", () => {
        const custom = parseIcp({ ...base, decision_maker_titles: ["Procurement Manager"] })!;
        expect(isDecisionMaker("Procurement Manager at X", custom)).toBe(true);
        expect(isDecisionMaker("CEO at X", custom)).toBe(false);
    });
    it("writes the titles as a short query of single words, which is what LinkedIn answers (quotes, long chains and multi-word titles returned nobody)", () => {
        expect(decisionMakerQuery(parseIcp(base)!)).toBe("CEO OR Founder OR Owner OR President OR VP OR Director");
        const q = decisionMakerQuery(parseIcp({ ...base, decision_maker_titles: ["Procurement Manager", "Head of", "Co-Founder", "Managing Director", "head of", "Chief"] })!);
        expect(q).toBe("Manager OR Head OR Founder OR Director OR Chief");   // one word per title, the repeat dropped
        for (const query of [q, decisionMakerQuery(parseIcp(base)!)]) {
            expect(query).not.toContain('"');
            expect(query.split(" OR ").length).toBeLessThanOrEqual(6);
            for (const term of query.split(" OR ")) expect(term).not.toMatch(/\s/);
        }
    });
    it("never asks for more than six words, however many titles there are", () => {
        const titles = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"];
        expect(decisionMakerQuery(parseIcp({ ...base, decision_maker_titles: titles.slice(0, 8) })!).split(" OR ")).toHaveLength(6);
    });
});

describe("decisionMakerRank", () => {
    const icp = parseIcp(base)!;
    it("puts owners and chief officers above VPs and heads, and those above plain directors", () => {
        for (const h of ["Founder & CEO at Acme", "Co-Founder, Acme", "Owner", "President at Blacksmith Agency", "Chief Operating Officer and Co-Founder", "Chief Commercial Officer (CCO) @ X", "Managing Partner"]) expect(decisionMakerRank(h, icp), h).toBe(4);
        for (const h of ["VP of Marketing at Gray Swan", "Vice President, Sales", "Senior Vice-President", "Head of Growth"]) expect(decisionMakerRank(h, icp), h).toBe(3);
        expect(decisionMakerRank("Founder and Vice President", icp)).toBe(4);   // a founder is still a founder
        for (const h of ["Director of Sales @ Blacksmith Agency", "Strategy Director at Deep Blue"]) expect(decisionMakerRank(h, icp), h).toBe(2);
    });
    it("does not count roles that only carry a title word", () => {
        for (const h of ["Chief of Staff @ Deep Blue Sports", "Product Owner · Scrum Master · Engineering Manager", "Executive Assistant to the CEO", "Marketing Intern", "Student, Director of a club", "Data Analyst, Director's office", "Sales Coordinator | Director liaison", "Software Engineer"]) expect(decisionMakerRank(h, icp), h).toBe(0);
    });
    it("trusts the titles the user chose and excludes nothing then", () => {
        const custom = parseIcp({ ...base, decision_maker_titles: ["Procurement Manager", "Analyst"] })!;
        expect(decisionMakerRank("Procurement Manager at X", custom)).toBe(3);
        expect(decisionMakerRank("Senior Analyst", custom)).toBe(3);
        expect(decisionMakerRank("CEO at X", custom)).toBe(0);
    });
});
