import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PLUTOMIS_MARK_URI } from "../mark-data";
import { orbCss, orbDots, orbSvg, ORB_LEVELS } from "../orb-frame";

const root = path.resolve(__dirname, "../../../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("one loading screen: the static splash and the React loader", () => {
  const html = read("index.html");
  const css = read("src/styles/boot-loader.css");

  it("index.html paints the still first frame of the globe orb, exactly what the library draws", () => {
    expect(html).toContain(orbSvg());
    expect(orbDots().length).toBeGreaterThan(100);
  });
  it("the dot colours in the stylesheet are the ones generated for that frame", () => {
    expect(css).toContain(orbCss());
    expect(orbCss().match(/\.dark \.gp-orb/g)?.length).toBe(ORB_LEVELS);
  });
  it("the splash and <BootLoader /> use the same classes and the same stylesheet and the same words", () => {
    expect(html).toContain('href="/src/styles/boot-loader.css"');
    for (const cls of ["gp-boot", "gp-orb", "gp-boot-label"]) expect(html).toContain(cls);
    expect(html).toContain(">Loading</span>");
    const tsx = read("src/components/brand/BootLoader.tsx");
    for (const cls of ["gp-boot", "gp-boot-label"]) expect(tsx).toContain(cls);
    expect(tsx).toContain("@/styles/boot-loader.css");
    expect(tsx).toContain('state="searching"');
    expect(tsx).toContain("size={64}");
    expect(tsx).toContain('label = "Loading"');
  });
  it("keeps the id BrandContext removes, and starts the app hidden behind it", () => {
    expect(html).toContain('id="brand-boot-spinner"');
    expect(html).toContain('<div id="root" hidden>');
  });
  it("has no ':root{' of its own: the server's brand injection would then skip the colour variables", () => {
    expect(html).not.toContain(":root{");
  });
  it("has a dark variant and a fixed box for the orb (nothing moves when React takes over)", () => {
    expect(css).toContain(".dark .gp-boot");
    expect(css).toMatch(/\.gp-boot > canvas[^}]*width: 64px; height: 64px/);
  });
  it("keeps the thinking-orbs dependency", () => {
    expect(JSON.parse(read("package.json")).dependencies["thinking-orbs"]).toBeTruthy();
  });
  it("links the icons, the manifest and a share image", () => {
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('property="og:image"');
    for (const f of ["public/apple-touch-icon.png", "public/icon-192.png", "public/icon-512.png", "public/og-image.png", "public/plutomis-mark-96.png", "public/manifest.webmanifest"]) {
      expect(fs.existsSync(path.join(root, f)), f).toBe(true);
    }
    const manifest = JSON.parse(read("public/manifest.webmanifest"));
    expect(manifest.name).toBe("Plutomis");
    expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(["192x192", "512x512"]);
  });
});

describe("the logo mark data", () => {
  it("is the optimised copy of the shipped svg", () => {
    const svg = fs.readFileSync(path.join(root, "src/assets/plutomis-mark.svg"));
    expect(PLUTOMIS_MARK_URI).toBe("data:image/svg+xml;base64," + svg.toString("base64"));
  });
});
