import { describe, expect, it } from "vitest";
import { memberSince, roleLabel } from "@/lib/account-labels";

describe("roleLabel", () => {
  it("writes the known roles as words (was: super_admin)", () => {
    expect(roleLabel("super_admin")).toBe("Super admin");
    expect(roleLabel("admin")).toBe("Admin");
    expect(roleLabel("employee")).toBe("Member");
  });
  it("spells out an unknown role and defaults an empty one", () => {
    expect(roleLabel("billing_manager")).toBe("Billing manager");
    expect(roleLabel(undefined)).toBe("Member");
    expect(roleLabel("  ")).toBe("Member");
  });
});

describe("memberSince", () => {
  it("is the month and year", () => {
    expect(memberSince("2026-03-14T10:00:00Z")).toBe("March 2026");
  });
  it("is null (field left out) for nothing or nonsense", () => {
    expect(memberSince(null)).toBeNull();
    expect(memberSince("nope")).toBeNull();
  });
});
