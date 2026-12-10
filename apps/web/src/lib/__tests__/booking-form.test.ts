import { describe, expect, it } from "vitest";
import { ApiError } from "../api/http";
import { fieldErrors, isEmail, questionIdFromLabel, slugFromName } from "../booking-form";

describe("booking form helpers", () => {
  it("checks emails plainly", () => {
    expect(isEmail("ann@example.com")).toBe(true);
    expect(isEmail(" ann@example.com ")).toBe(true);
    for (const bad of ["ann", "ann@", "@example.com", "ann@example", "a nn@example.com", ""]) expect(isEmail(bad), bad).toBe(false);
  });
  it("builds slugs and question ids", () => {
    expect(slugFromName("Intro call (30 min)")).toBe("intro-call-30-min");
    expect(slugFromName("!!!")).toBe("meeting");
    expect(slugFromName("Café Gespräch")).toBe("cafe-gesprach");
    expect(questionIdFromLabel("What would you like to cover?", new Set())).toBe("what_would_you_like_to_cover");
    expect(questionIdFromLabel("Budget", new Set(["budget"]))).toBe("budget_2");
    expect(questionIdFromLabel("123", new Set())).toBe("question");
  });
  it("reads violations by field", () => {
    const e = new ApiError("x", 400, "invalid_request", { violations: [{ field: "slug", message: "slug: must be lowercase" }, { field: "weekly.0.end_minute", message: "end after start" }, { field: "slug", message: "second" }] });
    expect(fieldErrors(e)).toEqual({ slug: "must be lowercase", weekly: "end after start" });
    expect(fieldErrors(new Error("no"))).toEqual({});
  });
});
