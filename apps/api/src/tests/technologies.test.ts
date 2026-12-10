import { describe, expect, it } from "vitest";
import { findTechnologies, TECHNOLOGY_COUNT } from "../lib/technologies.js";

const names = (text: unknown, limit?: number) => findTechnologies(text, limit).map((t) => t.name);

describe("findTechnologies", () => {
    it("finds well-known tools by their usual spelling, once each, in order of first mention", () => {
        expect(names("You will own HubSpot and Salesforce. Experience with HubSpot workflows is a plus.")).toEqual(["HubSpot", "Salesforce"]);
    });
    it("reads aliases as the canonical tool, and the longer name before the shorter one", () => {
        expect(names("We run on SFDC and Salesforce.com")).toEqual(["Salesforce"]);
        expect(names("Dynamics 365 or Microsoft Dynamics experience")).toEqual(["Microsoft Dynamics"]);
        expect(names("Google Cloud Platform and GCP")).toEqual(["Google Cloud"]);
        expect(names("Microsoft Dynamics 365 for finance")).toEqual(["Microsoft Dynamics 365"]);
    });
    it("matches names with punctuation and at the end of a sentence", () => {
        expect(names("Stack: Node.js, C++, C#, .NET and Next.js. We also use Zendesk.")).toEqual(["Node.js", "C++", "C#", ".NET", "Next.js", "Zendesk"]);
    });
    it("does not match inside another word or in other capitalisation", () => {
        expect(names("Salesforcehub, MySalesforce, hubspot, HUBSPOT, Slacker, SAPLING")).toEqual([]);
        expect(names("The Zoominfo team")).toEqual([]);
    });
    it("leaves out names that are ordinary words", () => {
        expect(names("Put it in a box. Drift off. Segment the market. Apollo missions. Clay pots. Canvas bags. Copper wire.")).toEqual([]);
        expect(names("Outreach to prospects. Front-end work. Excel at it. Spark ideas. Swift response. Lever. Toast. Square. Heap. Ramp up. Buffer. Attentive. Recharge. Epic story. Clover. Gong. Sanity. Sentry.")).toEqual([]);
        expect(names("Outreach.io, Gong.io, Copper CRM, Front App, Apache Spark, Epic EHR, Toast POS")).toEqual(["Outreach.io", "Gong.io", "Copper CRM", "Front App", "Apache Spark", "Epic EHR", "Toast POS"]);
    });
    it("gives a category for each, and respects the limit", () => {
        expect(findTechnologies("Snowflake and dbt and Tableau")).toEqual([
            { name: "Snowflake", category: "Data warehouse" }, { name: "dbt", category: "Data transformation" }, { name: "Tableau", category: "BI" },
        ]);
        expect(names("HubSpot Salesforce Slack Notion Asana Jira Zendesk Stripe Shopify Tableau Looker Snowflake Datadog", 5)).toHaveLength(5);
    });
    it("returns nothing for text that is empty or not text", () => {
        for (const v of ["", "   ", null, undefined, 42, {}, []]) expect(findTechnologies(v)).toEqual([]);
    });
    it("has a real dictionary behind it", () => {
        expect(TECHNOLOGY_COUNT).toBeGreaterThan(250);
    });
});
