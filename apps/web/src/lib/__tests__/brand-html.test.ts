import { describe, it, expect } from "vitest";
import { injectBrandIntoHtml, injectPageMeta } from "../brand-html";
import { PARTNERS_META, PARTNER_TERMS_META } from "../public-page-meta";

const SAMPLE_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>Loading…</title>
  <link rel="icon" href="/favicon.ico">
  <style>:root{ --brand-primary: #6366f1 }</style>
</head>
<body>
  <div id="root"></div>
</body>
</html>`;

describe("injectBrandIntoHtml", () => {
  it("replaces the static title with the org's app_name", () => {
    const result = injectBrandIntoHtml(SAMPLE_HTML, {
      app_name: "Northwind",
      primary_color: "#0004f0",
      accent_color: "#ffffff",
      favicon_id: "abc-123",
    } as any);
    expect(result).toContain("<title>Northwind</title>");
    expect(result).not.toContain("Loading…");
  });

  it("replaces the favicon URL", () => {
    const result = injectBrandIntoHtml(SAMPLE_HTML, {
      app_name: "X",
      primary_color: "#000",
      favicon_id: "abc-123",
    } as any);
    expect(result).toContain('href="/api/v1/storage/brand/files/abc-123/view"');
  });

  it("replaces the CSS variables", () => {
    const result = injectBrandIntoHtml(SAMPLE_HTML, {
      app_name: "X",
      primary_color: "#ff0000",
      accent_color: "#00ff00",
    } as any);
    expect(result).toContain("--brand-primary:#ff0000");
    expect(result).toContain("--brand-accent:#00ff00");
  });

  it("escapes HTML in app_name to prevent XSS", () => {
    const result = injectBrandIntoHtml(SAMPLE_HTML, {
      app_name: "<script>alert(1)</script>",
      primary_color: "#000",
    } as any);
    expect(result).not.toContain("<script>alert(1)</script>");
    expect(result).toContain("&lt;script&gt;");
  });

  it("is idempotent — running twice produces the same result", () => {
    const brand = { app_name: "X", primary_color: "#000" } as any;
    const once = injectBrandIntoHtml(SAMPLE_HTML, brand);
    const twice = injectBrandIntoHtml(once, brand);
    expect(twice).toBe(once);
  });
});

describe("injectBrandIntoHtml: the splash and the app icons", () => {
  const SPLASH = `<div id="brand-boot-spinner" class="gp-boot" aria-hidden="true">
  <svg class="gp-orb" viewBox="0 0 64 64" width="64" height="64"><g class="k3"><circle cx="1" cy="2" r="1"/></g></svg>
  <span class="gp-boot-label">Loading</span>
</div>`;
  const SHELL = `<!doctype html><html><head>
<link rel="icon" type="image/svg+xml" href="/plutomis-favicon.svg" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta name="theme-color" content="#080C16" />
<meta property="og:site_name" content="Plutomis" />
<meta property="og:image" content="https://app.plutomis.com/og-image.png" />
<title>Loading…</title></head><body>
${SPLASH}<div id="root" hidden></div></body></html>`;
  const defaults = { id: "default", app_name: "Plutomis", logo_id: null, favicon_id: null, primary_color: "#6366f1", accent_color: "#8b5cf6", custom_domain: null } as any;

  it("the default brand keeps the Plutomis icons, manifest and share image", () => {
    const out = injectBrandIntoHtml(SHELL, defaults);
    expect(out).toContain('rel="apple-touch-icon"');
    expect(out).toContain('rel="manifest"');
    expect(out).toContain("og:image");
  });

  it("the splash is the same neutral orb for every brand (no platform mark to strip)", () => {
    for (const brand of [defaults, { ...defaults, app_name: "Acme", logo_id: "L-1", custom_domain: "app.acme.com" }, { ...defaults, custom_domain: "app.acme.com", primary_color: "#112233" }, { ...defaults, favicon_id: "F" }]) {
      const out = injectBrandIntoHtml(SHELL, brand);
      expect(out).toContain(SPLASH);
    }
  });

  it("a white-label brand gets none of the platform icons, manifest or share image", () => {
    const out = injectBrandIntoHtml(SHELL, { ...defaults, app_name: "Acme", logo_id: "L-1", custom_domain: "app.acme.com" });
    expect(out).not.toContain("manifest.webmanifest");
    expect(out).not.toContain("og-image.png");
    expect(out).not.toContain("og:site_name");
    expect(out).not.toContain("/apple-touch-icon.png");
    expect(out).not.toContain("theme-color");
  });

  it("a brand favicon also becomes the home screen icon", () => {
    const out = injectBrandIntoHtml(SHELL, { ...defaults, favicon_id: "F-9" });
    expect(out).toContain('<link rel="apple-touch-icon" href="/api/v1/storage/brand/files/F-9/view">');
    expect(out).not.toContain("/apple-touch-icon.png");
  });

  it("is idempotent for custom brands too", () => {
    for (const brand of [defaults, { ...defaults, logo_id: "L", custom_domain: "a.b.com" }, { ...defaults, favicon_id: "F" }, { ...defaults, primary_color: "#123456" }]) {
      const once = injectBrandIntoHtml(SHELL, brand);
      const twice = injectBrandIntoHtml(once, brand);
      expect(twice).toBe(once);
    }
  });
});

describe("injectPageMeta: the partner pages always say Plutomis", () => {
  const html = `<html><head><title>Loading…</title>\n<meta name="description" content="old">\n</head><body></body></html>`;
  const branded = injectBrandIntoHtml(html, { id: "o", app_name: "Plutomis", logo_id: null, favicon_id: null, primary_color: "#6366f1", accent_color: "#8b5cf6", auth_logo_id: null, auth_abstract_id: null, terms_url: null, privacy_url: null, custom_domain: null } as any);

  it.each(["partners", "/partners", "partners/", "Partners", "partners/terms", "/partners/terms/"])("%s gets the Plutomis title, not the brand's", (path) => {
    const out = injectPageMeta(branded, path);
    expect(out).toMatch(/<title>[^<]*Plutomis[^<]*<\/title>/);
    expect(out).not.toContain("<title>Plutomis</title>");
    expect(out.match(/<meta name="description"/g)?.length).toBe(1);
    expect(out).toContain('property="og:title"');
  });

  it("the two pages have their own titles", () => {
    expect(injectPageMeta(branded, "partners")).toContain(`<title>${PARTNERS_META.title}</title>`);
    expect(injectPageMeta(branded, "partners/terms")).toContain(`<title>${PARTNER_TERMS_META.title.replace("·", "·")}</title>`);
  });

  it.each(["", "today", "partner/abc", "partnership", "partners/terms/extra"])("%s is left alone", (path) => {
    expect(injectPageMeta(branded, path)).toBe(branded);
  });
});
