import { describe, expect, it } from "vitest";
import { errorTextFromBody } from "../api/http";

describe("errorTextFromBody", () => {
  it("reads a plain string error", () => {
    expect(errorTextFromBody({ success: false, error: "Lead not found" }, "x")).toBe("Lead not found");
  });
  it("reads the validation answer (error object plus violations)", () => {
    const body = { success: false, error: { code: "invalid_request", message: "title: Required" }, violations: [{ field: "title", message: "title: Required" }] };
    expect(errorTextFromBody(body, "x")).toBe("title: Required");
  });
  it("falls back to message, then to the fallback, and never returns an object", () => {
    expect(errorTextFromBody({ message: "Nope" }, "x")).toBe("Nope");
    expect(errorTextFromBody({ error: { code: "c" } }, "fallback")).toBe("fallback");
    expect(errorTextFromBody(null, "fallback")).toBe("fallback");
    expect(typeof errorTextFromBody({ error: { message: { nested: 1 } } }, "fallback")).toBe("string");
  });
});
