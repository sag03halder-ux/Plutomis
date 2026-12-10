import { describe, expect, it } from "vitest";
import { CATALOG, CATALOG_CATEGORIES } from "../data/technology-catalog.js";
import { CATALOG_SIZE, findCatalogMatches } from "../lib/technology-catalog.js";
import { findTechnologies } from "../lib/technologies.js";

const names = (text: string, limit?: number) => findCatalogMatches(text, limit).map((m) => m.tech.name);

describe("the generated catalogue", () => {
    it("is big, has no duplicate names, and every category index is valid", () => {
        expect(CATALOG_SIZE()).toBeGreaterThan(10000);
        expect(new Set(CATALOG.map(([n]) => n)).size).toBe(CATALOG.length);
        expect(CATALOG.every(([, c]) => Number.isInteger(c) && c >= 0 && c < CATALOG_CATEGORIES.length)).toBe(true);
    });
    it("leaves out ordinary words and first names that TheirStack counts as tools (these were matched on real job posts before the filter)", () => {
        const present = new Set(CATALOG.map(([n]) => n));
        for (const word of ["Workspace", "Processing", "Streamline", "Make", "Box", "Together", "Dakota", "Exact", "Catalyst", "Charles", "Jane", "Turning", "Segment", "Clay", "Linear", "Canvas",
            "Drift", "Spring", "Provide Support", "Root Cause", "Built In", "Market Leader", "Julia", "Cassandra", "Swift", "Lever", "Sentry", "Sage"]) {
            expect(present.has(word), word).toBe(false);
        }
    });
    it("keeps well-known tools, including ones that are also English words", () => {
        const present = new Set(CATALOG.map(([n]) => n));
        for (const tool of ["Python", "Docker", "Tableau", "Slack", "Workday", "Snowflake", "Microsoft Excel", "Power BI", "Adobe Photoshop", "Google Ads", "Amazon Web Services", "Kubernetes", "HubSpot", "Discord"]) {
            expect(present.has(tool), tool).toBe(true);
        }
    });
});

describe("findCatalogMatches", () => {
    it("finds names of one and several words, with where they first appear, in order", () => {
        const text = "You know Microsoft Excel, Power BI and the Discord API.";
        const hits = findCatalogMatches(text);
        expect(hits.map((h) => h.tech.name)).toEqual(["Microsoft Excel", "Power BI", "Discord"]);
        expect(hits.map((h) => h.at)).toEqual([text.indexOf("Microsoft"), text.indexOf("Power"), text.indexOf("Discord")]);
        expect(hits[0].tech.category).toBe("Office Suites");
    });
    it("needs the exact capitalisation and whole words", () => {
        expect(names("microsoft excel, POWER BI, power bi, Dockers, Docker's")).toEqual(["Docker"]);   // "Docker's" still ends in the tool
        expect(names("excel in a team")).toEqual([]);
    });
    it("does not join words across a comma, a full stop or a bracket", () => {
        expect(names("Microsoft, Excel")).toEqual([]);
        expect(names("Microsoft. Excel")).toEqual([]);
        expect(names("(Microsoft) Excel")).toEqual([]);
        expect(names("Microsoft Excel (Power) BI")).toEqual(["Microsoft Excel"]);
    });
    it("does not match ordinary words or first names as tools", () => {
        expect(names("We Make things Together in Dakota. Workspace and Processing. Provide Support. Charles and Jane are on the Box team. Root Cause analysis.")).toEqual([]);
    });
    it("finds each tool once, respects the limit, and copes with empty or odd input", () => {
        expect(names("Docker Docker Docker Python")).toEqual(["Python", "Docker"].reverse());
        expect(names("Docker, Python, Tableau, Slack", 2)).toHaveLength(2);
        expect(findCatalogMatches("")).toEqual([]);
        expect(findCatalogMatches(null)).toEqual([]);
        expect(findCatalogMatches(42)).toEqual([]);
        expect(findCatalogMatches("x ".repeat(50000)).length).toBe(0);
    });
});

describe("findTechnologies with the catalogue", () => {
    it("adds catalogue tools after the curated ones, in order of first mention, without listing a tool twice", () => {
        expect(findTechnologies("HubSpot, Discord and Salesforce.com; Python too").map((t) => t.name)).toEqual(["HubSpot", "Discord", "Salesforce", "Python"]);
        expect(findTechnologies("Google Cloud Platform and GCP").map((t) => t.name)).toEqual(["Google Cloud"]);   // the catalogue's own name for it is the curated alias
    });
});
