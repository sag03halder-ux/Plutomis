// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LOCKUP } from "../lockup-data";
import { PLUTOMIS_COLORS, PlatformBloom, PlatformLockup } from "../PlatformLockup";

afterEach(cleanup);

const sitev2 = path.resolve(__dirname, "../../../..");

// WCAG 2 relative luminance and contrast ratio
const channel = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const hsl = (h: number, s: number, l: number) => {
  s /= 100; l /= 100;
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
};
const contrast = (a: number[], b: number[]) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** the app's light and dark grounds, read from index.css so a token change that breaks the logo's contrast fails here */
function grounds() {
  const css = fs.readFileSync(path.join(sitev2, "src/index.css"), "utf8");
  const blocks = css.split(/\.dark\s*\{/);
  const read = (block: string, name: string) => {
    const m = block.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`));
    if (!m) throw new Error(`no --${name}`);
    return hsl(+m[1], +m[2], +m[3]);
  };
  return {
    light: { page: read(blocks[0], "background"), sidebar: read(blocks[0], "sidebar-background") },
    dark: { page: read(blocks[1], "background"), sidebar: read(blocks[1], "sidebar-background") },
  };
}

describe("PlatformLockup", () => {
  it("is the Bloom in front of the brand letters, one vector image named Plutomis", () => {
    const { container } = render(<PlatformLockup height={30} />);
    const svg = container.querySelector('svg[data-logo="lockup"]')!;
    expect(svg.getAttribute("aria-label")).toBe("Plutomis");
    expect(svg.getAttribute("role")).toBe("img");
    const [bloom, text] = Array.from(svg.children);
    expect(bloom.querySelectorAll("circle")).toHaveLength(7); // six rings and the dot
    expect(text.querySelectorAll("path")).toHaveLength(2); // the brand glyphs and the o
    expect(container.querySelector("img")).toBeNull(); // no wordmark picture, no tile
    // the Bloom ends before the letters start
    const bloomRight = -53.13 + 3.0397 * (80.72 + 1.8);
    expect(Number(LOCKUP.text.transform.match(/translate\(([\d.]+)/)![1])).toBeGreaterThan(bloomRight);
  });

  it("uses only the Plutomis palette: Plutonic Blue rings, Cosmic Black ink on light, Frozen White ink on dark", () => {
    const { container } = render(<PlatformLockup height={30} />);
    const rings = Array.from(container.querySelectorAll("circle")).slice(0, 6);
    for (const r of rings) expect(r.getAttribute("class")).toBe("stroke-[#008CFF]");
    const ink = [container.querySelector("circle:last-of-type")!, container.querySelector("g:last-of-type")!];
    for (const el of ink) expect(el.getAttribute("class")).toBe("fill-[#080C16] dark:fill-[#F8FAFF]");
    expect(PLUTOMIS_COLORS).toEqual({ blue: "#008CFF", cosmic: "#080C16", frozen: "#F8FAFF" });
  });

  it("keeps the width in proportion and the rings heavier at small sizes", () => {
    const small = render(<PlatformLockup height={30} />).container.querySelector("svg")!;
    expect(Number(small.getAttribute("width"))).toBe(Math.round((30 * LOCKUP.width) / LOCKUP.height));
    expect(small.querySelector("circle")!.getAttribute("stroke-width")).toBe("4.6");
    cleanup();
    const big = render(<PlatformLockup height={96} />).container.querySelector("svg")!;
    expect(big.querySelector("circle")!.getAttribute("stroke-width")).toBe("3.6");
  });

  it("the collapsed sidebar's Bloom is the same mark in the same colours", () => {
    const { container } = render(<PlatformBloom size={30} />);
    const circles = container.querySelectorAll('svg[data-logo="bloom"] circle');
    expect(circles).toHaveLength(7);
    expect(circles[0].getAttribute("class")).toBe("stroke-[#008CFF]");
    expect(circles[6].getAttribute("class")).toBe("fill-[#080C16] dark:fill-[#F8FAFF]");
  });
});

describe("contrast (WCAG 2)", () => {
  const g = grounds();
  const blue = hex(PLUTOMIS_COLORS.blue), cosmic = hex(PLUTOMIS_COLORS.cosmic), frozen = hex(PLUTOMIS_COLORS.frozen);
  it("the letters are at least 7:1 (AAA) on every ground they sit on", () => {
    for (const ground of [g.light.page, g.light.sidebar, hex(PLUTOMIS_COLORS.frozen)]) expect(contrast(cosmic, ground)).toBeGreaterThanOrEqual(7);
    for (const ground of [g.dark.page, g.dark.sidebar, hex(PLUTOMIS_COLORS.cosmic)]) expect(contrast(frozen, ground)).toBeGreaterThanOrEqual(7);
  });
  it("the Bloom's rings are at least 3:1 (graphics) on every ground, light and dark", () => {
    for (const ground of [g.light.page, g.light.sidebar, frozen, g.dark.page, g.dark.sidebar, cosmic]) expect(contrast(blue, ground)).toBeGreaterThanOrEqual(3);
  });
  it("the dot is never white on white or black on black", () => {
    expect(contrast(cosmic, g.light.page)).toBeGreaterThanOrEqual(7);
    expect(contrast(frozen, g.dark.page)).toBeGreaterThanOrEqual(7);
  });
});

describe("generated files", () => {
  it("the public SVGs carry the same letters as the component data, in the right colours and ring weights", () => {
    const files: [string, string, string, string][] = [
      ["public/plutomis-lockup.svg", "#008CFF", "#080C16", "3.6"],
      ["public/plutomis-lockup-dark.svg", "#008CFF", "#F8FAFF", "3.6"],
      ["public/plutomis-lockup-small.svg", "#008CFF", "#080C16", "4.6"],
      ["public/plutomis-lockup-small-dark.svg", "#008CFF", "#F8FAFF", "4.6"],
    ];
    for (const [f, ring, ink, weight] of files) {
      const svg = fs.readFileSync(path.join(sitev2, f), "utf8");
      expect(svg).toContain(LOCKUP.text.letters);
      expect(svg).toContain(LOCKUP.text.o);
      expect(svg).toContain(`stroke="${ring}" stroke-width="${weight}"`);
      expect(svg).toContain(`fill="${ink}"`);
      expect(svg).not.toContain("<image");
    }
  });
});
