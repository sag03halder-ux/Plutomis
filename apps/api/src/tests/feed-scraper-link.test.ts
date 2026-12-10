import { describe, it, expect } from "vitest";
import { extractLink } from "../services/trends/system-feed-scraper.service.js";

describe("extractLink", () => {
    it("reads a plain string", () => {
        expect(extractLink(" https://a.test/x ")).toBe("https://a.test/x");
    });
    it("reads an Atom href attribute", () => {
        expect(extractLink({ "@_href": "https://a.test/atom" })).toBe("https://a.test/atom");
    });
    it("reads a CDATA link (aibusiness.com style), not '[object Object]'", () => {
        expect(extractLink({ ___cdata: "https://a.test/cdata" })).toBe("https://a.test/cdata");
    });
    it("reads an attributed text node", () => {
        expect(extractLink({ "#text": "https://a.test/text", "@_isPermaLink": "false" })).toBe("https://a.test/text");
    });
    it("returns empty for an object it cannot read", () => {
        expect(extractLink({ foo: 1 })).toBe("");
        expect(extractLink(undefined)).toBe("");
    });
});
