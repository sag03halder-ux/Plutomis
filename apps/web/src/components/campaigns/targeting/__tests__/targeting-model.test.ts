import { describe, expect, it } from "vitest";
import { audienceHeadline, clampImportCount, degreeLabel, filterCountLabel, formatCount, initialsFor, middleTruncate, peopleLabel, showingText } from "../targeting-model";

describe("targeting-model", () => {
  it("formats counts and labels", () => {
    expect(formatCount(12400)).toBe("12,400");
    expect(peopleLabel(1)).toBe("1 person");
    expect(peopleLabel(2)).toBe("2 people");
    expect(filterCountLabel(1)).toBe("1 filter");
    expect(filterCountLabel(6)).toBe("6 filters");
  });
  it("never invents an audience number", () => {
    expect(audienceHeadline({ state: "idle" }).value).toBe("Not searched yet");
    expect(audienceHeadline({ state: "searching" }).value).toBe("Searching");
    expect(audienceHeadline({ state: "error" }).value).toBe("No results");
    expect(audienceHeadline({ state: "ready", total: 12400, loaded: 50 })).toEqual({ value: "12,400", caption: "people match these filters. 50 loaded so far." });
    expect(audienceHeadline({ state: "ready", total: 0, loaded: 7 }).value).toBe("7");
    expect(audienceHeadline({ state: "ready", total: 0, loaded: 0 }).value).toBe("0");
    expect(audienceHeadline({ state: "ready", total: 1, loaded: 1 }).caption).toBe("person matches these filters.");
  });
  it("clamps import counts", () => {
    expect(clampImportCount("abc", 800)).toBe(1);
    expect(clampImportCount("0", 800)).toBe(1);
    expect(clampImportCount("2500", 2000)).toBe(2000);
    expect(clampImportCount(12.9, 800)).toBe(12);
  });
  it("shows how many are on screen", () => {
    expect(showingText(50, 12400)).toBe("Showing 50 of 12,400");
    expect(showingText(50, 50)).toBe("Showing 50");
    expect(showingText(3)).toBe("Showing 3");
  });
  it("makes initials, truncation and degrees", () => {
    expect(initialsFor("Ada King Lovelace")).toBe("AL");
    expect(initialsFor("")).toBe("?");
    expect(middleTruncate("a".repeat(100), 21)).toHaveLength(21);
    expect(middleTruncate("short")).toBe("short");
    expect(degreeLabel("DISTANCE_2")).toBe("2nd");
    expect(degreeLabel("DISTANCE_1")).toBe("1st");
    expect(degreeLabel("DISTANCE_3")).toBe("3rd+");
    expect(degreeLabel(undefined)).toBeNull();
  });
});
