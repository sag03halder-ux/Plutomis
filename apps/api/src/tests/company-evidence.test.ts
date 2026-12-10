import { describe, expect, it } from "vitest";
import { extractEvidence, type SearchResult } from "../lib/company-evidence.js";

const co = { name: "Core America", domain: "coreamerica.com" };
const r = (url: string, content: string, title = ""): SearchResult => ({ url, title, content });

describe("extractEvidence", () => {
    it("takes a revenue figure from a company-profile page that names the company", () => {
        const e = extractEvidence(co, [r("https://www.prospeo.io/c/core-america-revenue", "Core America has revenue of $22,000,000, estimated from its headcount.", "Core America Revenue")]);
        expect(e).toEqual([{ kind: "revenue", text: "Reported $22,000,000 revenue (Prospeo)", source: "Prospeo", url: "https://www.prospeo.io/c/core-america-revenue" }]);
    });
    it("takes a funding figure from news as well as profile pages", () => {
        const e = extractEvidence({ name: "DYPER", domain: "dyper.com" }, [
            r("https://tracxn.com/d/companies/dyper", "Dyper has raised a total funding of $29.2M over 4 rounds."),
            r("https://news.example.com/dyper", "DYPER announced seed funding of $3M last year."),
        ]);
        expect(e).toEqual([{ kind: "funding", text: "$29.2M (Tracxn)", source: "Tracxn", url: "https://tracxn.com/d/companies/dyper" }]);
        const news = extractEvidence({ name: "DYPER", domain: "dyper.com" }, [r("https://news.example.com/dyper", "DYPER announced seed funding of $3M last year.")]);
        expect(news[0]).toMatchObject({ kind: "funding", text: "$3M (news.example.com)" });
    });
    it("ignores revenue from sites that are not company-profile sites", () => {
        const e = extractEvidence({ name: "DYPER", domain: "dyper.com" }, [r("https://en.wikipedia.org/wiki/Diaper", "Dyper now accounts for more than $10 billion in annual revenue at Procter & Gamble.")]);
        expect(e.filter((x) => x.kind === "revenue")).toEqual([]);
    });
    it("ignores results that are not about this company", () => {
        expect(extractEvidence(co, [r("https://www.fool.com/a", "Allegion Revenue Tops $1 Billion in Q2", "Allegion revenue")])).toEqual([]);
        expect(extractEvidence(co, [r("https://zoominfo.com/c/x", "Acme Inc has revenue of $5M.")])).toEqual([]);
    });
    it("does not read a salary or a price as revenue", () => {
        for (const text of ["Sales reps at Core America earn $100000 a year.", "Core America sales manager salary $90000.", "Core America: $70000 for sales jobs."]) {
            expect(extractEvidence(co, [r("https://zoominfo.com/c/core-america", text)]).filter((x) => x.kind === "revenue"), text).toEqual([]);
        }
        expect(extractEvidence(co, [r("https://zoominfo.com/c/core-america", "Core America reported annual sales of $12M.")])[0]).toMatchObject({ kind: "revenue", text: "Reported $12M revenue (ZoomInfo)" });
    });
    it("ignores money that is not revenue or funding", () => {
        expect(extractEvidence(co, [r("https://zoominfo.com/c/core-america", "Core America pays sales reps $70000 annually. Core America raised the price to $5.98.")]).filter((x) => x.kind === "revenue")).toEqual([]);
        expect(extractEvidence(co, [r("https://zoominfo.com/c/core-america", "Core America is a company in Texas.")])).toEqual([]);
    });
    it("finds the company by its site when the name is not in the text", () => {
        const e = extractEvidence({ name: "Hey Seven", domain: "heyseven.ai" }, [r("https://growjo.com/company/Hey_Seven", "heyseven.ai has revenue of $2M")]);
        expect(e[0]).toMatchObject({ kind: "revenue", source: "Growjo" });
    });
    it("matches profile sites by subdomain and returns nothing without a name or a site", () => {
        expect(extractEvidence(co, [r("https://app.zoominfo.com/c/core-america", "Core America has revenue of $4.2M")])[0]).toMatchObject({ source: "ZoomInfo" });
        expect(extractEvidence({ name: null, domain: null }, [r("https://zoominfo.com/c/x", "revenue of $4.2M")])).toEqual([]);
        expect(extractEvidence(co, [r("not a url", "Core America revenue $4.2M")])).toEqual([]);
        expect(extractEvidence(co, [])).toEqual([]);
    });
    it("gives at most one revenue and one funding line, the first found", () => {
        const e = extractEvidence(co, [
            r("https://zoominfo.com/c/core-america", "Core America revenue of $4.2M"), r("https://growjo.com/c/core-america", "Core America revenue of $9M"),
            r("https://tracxn.com/c/core-america", "Core America raised $1M seed funding"), r("https://crunchbase.com/c/core-america", "Core America raised $7M"),
        ]);
        expect(e.map((x) => `${x.kind}:${x.source}`)).toEqual(["revenue:ZoomInfo", "funding:Tracxn"]);
    });
});
