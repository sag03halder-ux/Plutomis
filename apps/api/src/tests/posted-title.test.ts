import { describe, expect, it } from "vitest";
import { cleanPostedTitle } from "../lib/posted-title.js";

const title = (raw: string) => cleanPostedTitle(raw)?.title ?? null;

// titles taken from real postings on public job boards
describe("cleanPostedTitle", () => {
    it("drops gender tags, brackets, locations, flags and team names", () => {
        expect(title("Senior Sales Development Representative - German Speaking (Remote)")).toBe("Senior Sales Development Representative");
        expect(title("Account Manager — New Business & Closing (m/f/d)")).toBe("Account Manager");
        expect(title("(Senior) Google Ads Manager – AI-First Performance Marketing (m/w/d) · Remote")).toBe("Google Ads Manager");
        expect(title("Strategic Account Executive (Eastern Europe)")).toBe("Strategic Account Executive");
        expect(title("Account Executive (AE) | DACH (d/f/m)")).toBe("Account Executive");
        expect(title("Key Account Manager 🇫🇷")).toBe("Key Account Manager");
        expect(title("Account Executive (all genders)")).toBe("Account Executive");
        expect(title("Founding Sales Development Representative / Founding SDR (m/w/d)")).toBe("Founding Sales Development Representative / Founding SDR");
    });
    it("drops trailing locations but keeps commas that belong to the title", () => {
        expect(title("GTM Lead, UK - SMB/MM/Enterprise")).toBe("GTM Lead");
        expect(title("Director, Business Development - EMEA")).toBe("Director, Business Development");
        expect(title("Enterprise Account Executive, Switzerland")).toBe("Enterprise Account Executive");
        expect(title("Sales Engineer MENA")).toBe("Sales Engineer");
        expect(title("Account Executive - France")).toBe("Account Executive");
        expect(title("Remote Sales Representative")).toBe("Sales Representative");
        expect(title("Enterprise Account Executive I - Prague/Poland")).toBe("Enterprise Account Executive I");
    });
    it("drops requisition codes and keeps level words", () => {
        expect(title("Customer Success Manager #12345")).toBe("Customer Success Manager");
        expect(title("Sales Operations Analyst REQ-48211")).toBe("Sales Operations Analyst");
        expect(title("Senior Product Marketing Manager")).toBe("Senior Product Marketing Manager");
    });
    it("drops workload percentages, stray stars, HTML entities and the German :in ending", () => {
        expect(title("Senior SEA Manager:in (w/m/d)")).toBe("Senior SEA Manager");
        expect(title("Senior Business Analyst* – Wealth Management")).toBe("Senior Business Analyst");
        expect(title("HR-Leitung 100% (m/w/d)")).toBe("HR-Leitung");
        expect(title("IT System Engineer (w/m/d), 80–100 %")).toBe("IT System Engineer");
        expect(title("Recruiting &amp; HR Operations Manager")).toBe("Recruiting & HR Operations Manager");
        expect(title("Admin Assistant")).toBe("Admin Assistant");
    });
    it("writes inverted titles the usual way so one role counts once", () => {
        expect(title("Manager, Customer Success")).toBe("Customer Success Manager");
        expect(title("Manager, Sales Development")).toBe("Sales Development Manager");
        expect(title("Account Executive, Mid-Market")).toBe("Mid-Market Account Executive");
        expect(title("Account Executive, Enterprise")).toBe("Enterprise Account Executive");
        expect(title("Specialist, Revenue Operations")).toBe("Revenue Operations Specialist");
        // not flipped: the part after the comma is a specialty or a different kind of qualifier
        expect(title("Director, Business Development")).toBe("Director, Business Development");
        expect(title("Software Engineer, Backend")).toBe("Software Engineer, Backend");
        expect(title("Account Executive, Startups")).toBe("Account Executive, Startups");
        expect(title("Manager, Sales, EMEA")).toBe("Sales Manager");                       // the location goes first, then the flip
    });
    it("returns null for things that are not a role", () => {
        for (const bad of ["Future Opportunities", "General Application", "Talent Community", "We're hiring!", "Initiativbewerbung", "Apply now", "", "   ", null, undefined, 7,
            "Account Executive, French, Italy and Middle East Markets for the EMEA region team"]) {
            expect(cleanPostedTitle(bad), String(bad)).toBeNull();
        }
    });
});
