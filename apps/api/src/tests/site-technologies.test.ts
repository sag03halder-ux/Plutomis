import { describe, expect, it } from "vitest";
import { findSiteTechnologies, SITE_TECHNOLOGY_COUNT } from "../lib/site-technologies.js";

const names = (html: string) => findSiteTechnologies(html).map((t) => t.name);

describe("findSiteTechnologies", () => {
    it("finds tools by the scripts and widgets a page loads", () => {
        const html = `<script src="//js.hs-scripts.com/123.js"></script><script src="https://widget.intercom.io/widget/abc"></script>
          <script async src="https://www.googletagmanager.com/gtag/js?id=G-ABCDE12345"></script><link href="https://cdn.shopify.com/s/files/x.css">
          <script src="https://js.stripe.com/v3/"></script><img src="/wp-content/uploads/a.png">`;
        expect(names(html)).toEqual(["HubSpot", "Intercom", "Google Analytics", "Shopify", "Stripe", "WordPress"]);
    });
    it("marks every hit as seen on the website", () => {
        expect(findSiteTechnologies('<script src="https://static.hotjar.com/c/hotjar-1.js"></script>')).toEqual([{ name: "Hotjar", category: "Analytics", via: "website" }]);
    });
    it("does not match a page that only talks about a tool", () => {
        expect(names("<p>We integrate with HubSpot, Salesforce, Shopify, Intercom and Stripe. Book a Calendly call.</p>")).toEqual([]);
        expect(names("<a href='https://www.hubspot.com/'>Partner</a>")).toEqual([]);
    });
    it("returns nothing for empty or non-string input, and respects the limit", () => {
        expect(findSiteTechnologies(null)).toEqual([]);
        expect(findSiteTechnologies("")).toEqual([]);
        const many = `js.hs-scripts.com widget.intercom.io static.hotjar.com js.stripe.com cdn.shopify.com static.zdassets.com cdn.segment.com/analytics.js`;
        expect(findSiteTechnologies(many, 3)).toHaveLength(3);
    });
    it("covers a useful number of tools", () => {
        expect(SITE_TECHNOLOGY_COUNT).toBeGreaterThanOrEqual(55);
    });
});
