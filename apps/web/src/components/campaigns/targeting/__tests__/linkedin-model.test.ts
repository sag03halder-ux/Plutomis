import { describe, expect, it } from "vitest";
import { keywordTexts, safeParseJSON, searchFanOut, setFilterSummary, type Filters, type Keyword } from "../linkedin/linkedin-model";

const item = (id: string) => ({ id, name: id, urn: id });

describe("linkedin-model", () => {
  it("reads saved JSON or objects and falls back", () => {
    expect(safeParseJSON('[{"a":1}]', [])).toEqual([{ a: 1 }]);
    expect(safeParseJSON("{broken", ["x"])).toEqual(["x"]);
    expect(safeParseJSON(undefined, {})).toEqual({});
    expect(safeParseJSON({ k: 1 }, {})).toEqual({ k: 1 });
  });
  it("splits keywords by kind, trimmed, without empty ones", () => {
    const k: Keyword[] = [{ type: "include", text: " ceo " }, { type: "exclude", text: "spam" }, { type: "include", text: "  " }];
    expect(keywordTexts(k, "include")).toEqual(["ceo"]);
    expect(keywordTexts(k, "exclude")).toEqual(["spam"]);
  });
  it("counts how many searches an auto import fans out into", () => {
    const one: Keyword[] = [{ type: "include", text: "a" }];
    const two: Keyword[] = [{ type: "include", text: "a" }, { type: "include", text: "b" }];
    expect(searchFanOut(one, {})).toBeNull();
    expect(searchFanOut(two, {})).toBe(2);
    expect(searchFanOut(one, { locations: [item("1"), item("2"), item("3")] })).toBe(3);
    expect(searchFanOut(two, { locations: [item("1"), item("2"), item("3")], skills: [item("s")] } as Filters)).toBe(3);
    expect(searchFanOut([{ type: "exclude", text: "a" }, { type: "exclude", text: "b" }], {})).toBeNull();
  });
  it("summarises what is set for the rail", () => {
    const s = setFilterSummary([{ type: "include", text: "a" }, { type: "exclude", text: "b" }], { locations: [item("1")], schools: [] });
    expect(s).toEqual([
      { id: "keywords", label: "Keywords: 2", kind: "keywords" },
      { id: "locations", label: "Locations: 1", kind: "locations" },
    ]);
  });
});
