import { describe, expect, it } from "vitest";
import { formatDocumentTitle, titleForPath } from "../page-title";

describe("formatDocumentTitle", () => {
  it("joins page, workspace and app with a middle dot", () => {
    expect(formatDocumentTitle("Campaigns", "QA Workspace", "Plutomis")).toBe("Campaigns · QA Workspace · Plutomis");
  });
  it("leaves out empty parts and falls back to the product name", () => {
    expect(formatDocumentTitle("Today", null, null)).toBe("Today · Plutomis");
    expect(formatDocumentTitle(null, "", "Acme")).toBe("Acme");
  });
  it("ignores the placeholder brand name", () => {
    expect(formatDocumentTitle("Tasks", null, "Welcome to")).toBe("Tasks · Plutomis");
  });
});

describe("titleForPath", () => {
  it("names routes by the longest matching prefix", () => {
    expect(titleForPath("/")).toBe("Today");
    expect(titleForPath("/copilot")).toBe("Xupy");
    expect(titleForPath("/content-automation")).toBe("Content settings");
    expect(titleForPath("/crm/people/abc")).toBe("People");
    expect(titleForPath("/bot/review")).toBe("Review queue");
    expect(titleForPath("/bot")).toBe("Bot");
  });
  it("does not let / match everything", () => {
    expect(titleForPath("/nope")).toBeNull();
  });
  it("covers the pages that moved under Settings", () => {
    expect(titleForPath("/members-settings")).toBe("Members");
    expect(titleForPath("/billing")).toBe("Billing");
  });
});
