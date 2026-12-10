import { describe, expect, it } from "vitest";
import { deleteWarning, filterLists, mapList, needsAttention, normalizeSource, qualitySegments, qualityText, sourceLabel } from "../lists-model";

const sum = (id: string, over: any = {}) => ({ id, used_by: [], grades: { elite: 0, hot: 0, warm: 0, cold: 0, unscored: 0 }, last_import: null, health: [], ...over });

describe("lists model", () => {
  it("maps legacy source spellings to one label", () => {
    expect(normalizeSource("url_search")).toBe("linkedin_url_search");
    expect(sourceLabel("search")).toBe("LinkedIn search");
    expect(sourceLabel(undefined)).toBe("CSV or custom list");
    expect(sourceLabel("something_new")).toBe("Custom list");
  });
  it("maps a lead sheet row and keeps progress a percent in range", () => {
    expect(mapList({ $id: "a", name: "", lead_count: "12", import_progress: 250, type: "search" })).toMatchObject({ id: "a", name: "Untitled list", people: 12, importProgress: 100, source: "linkedin_search" });
  });
  it("quality segments are shares of the list, with a text alternative", () => {
    const g = { elite: 1, hot: 1, warm: 0, cold: 2, unscored: 0 };
    expect(qualitySegments(g).map((s) => [s.grade, s.pct])).toEqual([["elite", 25], ["hot", 25], ["cold", 50]]);
    expect(qualityText(g)).toBe("Elite 1, Hot 1, Cold 2");
    expect(qualitySegments(sum("x").grades)).toEqual([]);
    expect(qualityText(undefined)).toBe("No people");
  });
  it("filters by name, source and whether a campaign uses the list", () => {
    const lists = [mapList({ id: "1", name: "Alpha", source_type: "custom_list" }), mapList({ id: "2", name: "Beta", source_type: "linkedin_search" })];
    const s = new Map([["1", sum("1", { used_by: [{ id: "c", name: "C", status: "active" }] })], ["2", sum("2")]]);
    expect(filterLists(lists, s, "alp", "all", "any").map((l) => l.id)).toEqual(["1"]);
    expect(filterLists(lists, s, "", "linkedin_search", "any").map((l) => l.id)).toEqual(["2"]);
    expect(filterLists(lists, s, "", "all", "used").map((l) => l.id)).toEqual(["1"]);
    expect(filterLists(lists, s, "", "all", "unused").map((l) => l.id)).toEqual(["2"]);
  });
  it("the delete dialog says what happens and asks for the name above 100 people", () => {
    const w = deleteWarning({ name: "Big", people: 3395 }, [{ name: "Q4", status: "active" }]);
    expect(w.mustType).toBe(true);
    expect(w.lines[0]).toContain("3,395 people");
    expect(w.lines[1]).toContain("1 campaign uses");
    expect(w.lines[1]).toContain("Running campaigns stop");
    expect(deleteWarning({ name: "S", people: 1 }, []).lines).toHaveLength(1);
    expect(deleteWarning({ name: "S", people: 100 }, []).mustType).toBe(false);
  });
  it("lists a failed import first in what needs a look", () => {
    expect(needsAttention(mapList({ id: "1", import_status: "failed" }), sum("1", { health: ["Empty"] }))).toEqual(["Import failed", "Empty"]);
  });
});
