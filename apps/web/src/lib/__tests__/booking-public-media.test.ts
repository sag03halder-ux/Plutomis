import { describe, expect, it } from "vitest";
import { avatarArt, coverPresetOf, EXTERNAL_REL, hashString, initialsOf, resolveImageUrl, safeLinks, zoneShort } from "../booking-public-media";

describe("resolveImageUrl", () => {
  it("prefixes relative api paths with the base and keeps the cache-busting version", () => {
    expect(resolveImageUrl("/api/v1/booking/public/page/ana/image/photo?v=3", "https://api.example.com")).toBe("https://api.example.com/api/v1/booking/public/page/ana/image/photo?v=3");
    expect(resolveImageUrl("/api/x?v=1", "https://api.example.com/")).toBe("https://api.example.com/api/x?v=1");
    expect(resolveImageUrl("/api/x?v=1", "")).toBe("/api/x?v=1");
  });
  it("lets blob and image data urls through untouched", () => {
    expect(resolveImageUrl("blob:https://app.example.com/1234", "https://api.example.com")).toBe("blob:https://app.example.com/1234");
    expect(resolveImageUrl("data:image/png;base64,AAAA", "x")).toBe("data:image/png;base64,AAAA");
  });
  it("refuses anything else: script urls, svg data, protocol-relative, empty", () => {
    for (const bad of ["javascript:alert(1)", "data:image/svg+xml;base64,AAAA", "data:text/html,<b>x</b>", "//evil.example.com/a.png", "relative/path.png", "", "   ", null, undefined]) {
      expect(resolveImageUrl(bad as string | null | undefined, "https://api.example.com")).toBeNull();
    }
  });
});

describe("initials and avatar", () => {
  it("takes the first and last word", () => {
    expect(initialsOf("Ana Silva")).toBe("AS");
    expect(initialsOf("  ana  maria  de silva ")).toBe("AS");
    expect(initialsOf("Madonna")).toBe("M");
    expect(initialsOf("")).toBe("?");
    expect(initialsOf("<script>")).toBe("S");
    expect(initialsOf("Émile Zola")).toBe("ÉZ");
  });
  it("is deterministic by name and built from the accent token only", () => {
    expect(avatarArt("Ana Silva")).toEqual(avatarArt("ana silva "));
    expect(avatarArt("Ana Silva").background).toContain("var(--primary)");
    expect(avatarArt("Ana Silva").background).not.toMatch(/#[0-9a-f]{3,6}|rgb\(/i);
    const backgrounds = new Set(["Ana", "Bo", "Chen", "Dara", "Eli", "Fay", "Gus", "Hana"].map((n) => avatarArt(n).background));
    expect(backgrounds.size).toBeGreaterThan(3);
    expect(hashString("a")).toBe(hashString("a"));
  });
  it("falls back to waves for an unknown or missing preset", () => {
    expect(coverPresetOf(null)).toBe("waves");
    expect(coverPresetOf("nonsense")).toBe("waves");
    expect(coverPresetOf("rays")).toBe("rays");
  });
});

describe("safeLinks", () => {
  it("keeps https links and labels them from the kind and the host name, never from host text", () => {
    const out = safeLinks([
      { kind: "linkedin", url: "https://www.linkedin.com/in/ana" },
      { kind: "website", url: "https://www.halcyon.example.com/about" },
      { kind: "x", url: "https://x.com/ana" },
      { kind: "youtube", url: "https://youtube.com/@ana" },
    ]);
    expect(out.map((l) => l.label)).toEqual(["LinkedIn", "halcyon.example.com", "X", "YouTube"]);
    expect(out[0].href).toBe("https://www.linkedin.com/in/ana");
  });
  it("drops every link that is not a plain https address", () => {
    const hostile = [
      { kind: "website", url: "javascript:alert(1)" },
      { kind: "website", url: "http://insecure.example.com" },
      { kind: "website", url: "data:text/html,<script>alert(1)</script>" },
      { kind: "website", url: "//evil.example.com" },
      { kind: "website", url: "https://user:pass@example.com" },
      { kind: "website", url: "https://localhost" },
      { kind: "website", url: "not a url" },
      { kind: "website", url: "" },
      { kind: "website", url: "  JaVaScRiPt:alert(1)" },
      { kind: "website", url: "https://ok.example.com/<img src=x onerror=alert(1)>" },
    ] as never[];
    const out = safeLinks(hostile);
    expect(out.every((l) => l.href.startsWith("https://"))).toBe(true);
    expect(out.map((l) => l.label)).toEqual(["ok.example.com"]);
    expect(out[0].href).not.toContain("<");
  });
  it("shows at most four and treats an unknown kind as other", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ kind: i === 0 ? "myspace" : "website", url: `https://site${i}.example.com` })) as never[];
    const out = safeLinks(many);
    expect(out).toHaveLength(4);
    expect(out[0].kind).toBe("other");
  });
  it("tolerates null and a malformed list", () => {
    expect(safeLinks(null)).toEqual([]);
    expect(safeLinks([null, {}, { kind: "x" }] as never[])).toEqual([]);
  });
  it("names the rel that every outbound link carries", () => {
    expect(EXTERNAL_REL.split(" ").sort()).toEqual(["nofollow", "noopener", "noreferrer"]);
  });
});

describe("zoneShort", () => {
  const winter = Date.parse("2026-11-05T12:00:00Z");
  it("uses the common abbreviation where there is one", () => {
    expect(zoneShort(winter, "Europe/Berlin")).toBe("CET");
    expect(zoneShort(winter, "America/New_York")).toBe("EST");
  });
  it("writes an offset as UTC, never a bare GMT", () => {
    expect(zoneShort(winter, "Asia/Kathmandu")).toMatch(/^UTC\+5:45$|^NPT$/);
  });
});
