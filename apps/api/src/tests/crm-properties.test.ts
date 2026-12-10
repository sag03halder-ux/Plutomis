/**
 * Custom property rules: value type validation per data type, the sensitive-label blocklist, links, limits.
 */
import { describe, expect, it } from "vitest";
import { CRM_LIMITS, isSafeLink, keyFromLabel, readStoredValue, sensitiveMatch, validatePropertyValue } from "../lib/crm-properties.js";

const def = (data_type: any) => ({ id: "d1", data_type });
const ctx = { optionIds: new Set(["o1", "o2", "o3"]), memberIds: new Set(["u1"]) };

describe("validatePropertyValue", () => {
    it.each([
        ["text", "hello", { column: "text", text: "hello" }],
        ["text", 5, false],
        ["text", "x".repeat(CRM_LIMITS.maxTextLength + 1), false],
        ["number", 12.5, { column: "num", num: 12.5 }],
        ["number", "12", false],
        ["number", Number.NaN, false],
        ["number", Infinity, false],
        ["number", 1e16, false],
        ["boolean", true, { column: "bool", bool: true }],
        ["boolean", "true", false],
        ["boolean", 1, false],
        ["date", "2026-02-28", { column: "date", date: "2026-02-28" }],
        ["date", "2026-02-30", false],
        ["date", "28/02/2026", false],
        ["date", "2026-2-3", false],
        ["link", "https://acme.com/x", { column: "text", text: "https://acme.com/x" }],
        ["link", "javascript:alert(1)", false],
        ["link", "data:text/html,hi", false],
        ["link", "acme.com", false],
        ["select", "o1", { column: "text", text: "o1" }],
        ["select", "other-workspace-option", false],
        ["multi_select", ["o1", "o2", "o1"], { column: "json", json: ["o1", "o2"] }],
        ["multi_select", ["o1", "nope"], false],
        ["multi_select", "o1", false],
        ["multi_select", [], { column: "clear" }],
        ["user", "u1", { column: "text", text: "u1" }],
        ["user", "stranger", false],
    ] as const)("%s %j", (type, value, expected) => {
        const res = validatePropertyValue(def(type), value, ctx);
        if (expected === false) expect(res.ok).toBe(false);
        else expect(res).toEqual({ ok: true, value: expected });
    });

    it("null, undefined and the empty string clear the value for any type", () => {
        for (const t of ["text", "number", "boolean", "date", "select", "multi_select", "link", "user"]) {
            for (const v of [null, undefined, ""]) expect(validatePropertyValue(def(t), v, ctx)).toEqual({ ok: true, value: { column: "clear" } });
        }
    });

    it("at most 50 options in a multi select", () => {
        const many = Array.from({ length: 51 }, (_, i) => `o${i}`);
        const res = validatePropertyValue(def("multi_select"), many, { optionIds: new Set(many) });
        expect(res.ok).toBe(false);
    });
});

describe("isSafeLink", () => {
    it("accepts http and https only and caps the length", () => {
        expect(isSafeLink("http://a.io")).toBe(true);
        expect(isSafeLink("ftp://a.io")).toBe(false);
        expect(isSafeLink(`https://a.io/${"x".repeat(CRM_LIMITS.maxLinkLength)}`)).toBe(false);
    });
});

describe("sensitive labels", () => {
    it.each([
        "Religion", "Political party", "Health status", "Medical conditions", "Marital status", "Family", "Number of children",
        "Sexual orientation", "Ethnicity", "Race", "Trade union member", "family_status", "Voting history",
    ])("refuses %s", (label) => {
        expect(sensitiveMatch(label)).not.toBeNull();
    });
    it.each(["Fit score", "Industry", "Budget", "Renewal date", "Lead source", "Healthcare vertical?", "Racecar sponsor"])("allows %s", (label) => {
        // "Healthcare" and "Racecar" are different words from health and race
        expect(sensitiveMatch(label)).toBeNull();
    });
    it("checks the key as well as the label", () => {
        expect(sensitiveMatch("Notes", "religion_notes")).toBe("religion");
    });
});

describe("keyFromLabel", () => {
    it.each([
        ["Fit score", "fit_score"],
        ["  Año fiscal ", "ano_fiscal"],
        ["!!!", "property"],
    ])("%s -> %s", (label, key) => expect(keyFromLabel(label)).toBe(key));
});

describe("readStoredValue", () => {
    it("returns the typed value per data type", () => {
        const row = { value_text: "o1", value_num: 2, value_date: new Date("2026-03-01T00:00:00Z"), value_bool: 1, value_json: '["a","b"]' };
        expect(readStoredValue({ data_type: "select" }, row)).toBe("o1");
        expect(readStoredValue({ data_type: "number" }, row)).toBe(2);
        expect(readStoredValue({ data_type: "boolean" }, row)).toBe(true);
        expect(readStoredValue({ data_type: "date" }, row)).toBe("2026-03-01");
        expect(readStoredValue({ data_type: "multi_select" }, row)).toEqual(["a", "b"]);
        expect(readStoredValue({ data_type: "multi_select" }, { ...row, value_json: "not json" })).toEqual([]);
    });
});
