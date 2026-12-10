import { describe, expect, it } from "vitest";
import { logoKind } from "../brand-logo";
import { isCustomBrand } from "../brand-html";

const base = { logo_id: null, auth_logo_id: null, favicon_id: null, primary_color: "#6366f1", custom_domain: null };

describe("logoKind", () => {
  it("the default brand shows the Plutomis mark", () => {
    expect(logoKind(base, "app.plutomis.com")).toBe("default");
    expect(logoKind({ ...base, primary_color: null }, "localhost")).toBe("default");
    expect(logoKind({ ...base, primary_color: "#6366F1" }, "app.plutomis.com")).toBe("default");
  });
  it("an organisation's own logo always wins", () => {
    expect(logoKind({ ...base, logo_id: "L1" }, "app.plutomis.com")).toBe("custom");
    expect(logoKind({ ...base, logo_id: "L1", custom_domain: "x.acme.com" }, "x.acme.com")).toBe("custom");
  });
  it("the sign-in page prefers the sign-in logo and falls back to the app logo", () => {
    expect(logoKind({ ...base, auth_logo_id: "A1" }, "app.plutomis.com", { auth: true })).toBe("custom");
    expect(logoKind({ ...base, auth_logo_id: "A1" }, "app.plutomis.com")).toBe("default");
    expect(logoKind({ ...base, logo_id: "L1" }, "app.plutomis.com", { auth: true })).toBe("custom");
  });
  it("a white-label brand without a logo never shows the platform mark (keeps the letter tile)", () => {
    expect(logoKind({ ...base, custom_domain: "app.acme.com" }, "app.acme.com")).toBe("letter");
    expect(logoKind({ ...base, favicon_id: "F1" }, "app.plutomis.com")).toBe("letter");
    expect(logoKind({ ...base, primary_color: "#112233" }, "app.plutomis.com")).toBe("letter");
  });
  it("agrees with the server-side splash rule (isCustomBrand) for every combination", () => {
    for (const logo_id of [null, "L"]) for (const favicon_id of [null, "F"]) for (const custom_domain of [null, "app.acme.com"]) for (const primary_color of ["#6366f1", "#112233"]) {
      const b = { ...base, logo_id, favicon_id, custom_domain, primary_color };
      expect(logoKind(b, "app.acme.com") === "default", JSON.stringify(b)).toBe(!isCustomBrand(b));
    }
  });
});
