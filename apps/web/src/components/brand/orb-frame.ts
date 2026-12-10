/**
 * The still frame of the globe loader (thinking-orbs, "searching", 64px), as SVG dots. index.html paints this before React
 * starts, so the splash looks like the orb's first frame and the switch to the live <ThinkingOrb /> is not a flash.
 * It is the frame the library itself draws for people who prefer reduced motion (time 0.6), run through the library's own
 * painter, so it follows the library if its look changes: splash-parity.test.ts compares index.html with this.
 * Not imported by the app; only the test and the one-off script that wrote index.html use it.
 */
import { MODE_DRAWS, resolvePreset } from "thinking-orbs";

export const ORB_SIZE = 64;
/** The frame the library draws under prefers-reduced-motion. */
export const ORB_FRAME_TIME = 0.6;
/** Ink levels: dots are bucketed to this many greys so the CSS needs only a few rules. */
export const ORB_LEVELS = 8;

export interface OrbDot { x: number; y: number; r: number; k: number; o: number }

function paint(dark: boolean): { x: number; y: number; r: number; g: number; a: number }[] {
  const dots: { x: number; y: number; r: number; g: number; a: number }[] = [];
  let fill = "";
  let arc: [number, number, number] = [0, 0, 0];
  const ctx = {
    set fillStyle(v: string) { fill = v; },
    beginPath() {},
    arc(x: number, y: number, r: number) { arc = [x, y, r]; },
    fill() {
      const m = /rgba\((\d+),\d+,\d+,([\d.]+)\)/.exec(fill);
      dots.push({ x: arc[0], y: arc[1], r: arc[2], g: Number(m?.[1] ?? 0), a: Number(m?.[2] ?? 1) });
    },
  };
  const { mode, opts } = resolvePreset("searching", ORB_SIZE);
  MODE_DRAWS[mode](ctx as unknown as CanvasRenderingContext2D, ORB_SIZE, ORB_FRAME_TIME, dark, opts);
  return dots;
}

/** The dots in paint order, each with its ink bucket (0 = darkest in light mode) and its opacity. */
export function orbDots(): OrbDot[] {
  return paint(false).map((d) => ({
    x: Math.round(d.x * 10) / 10,
    y: Math.round(d.y * 10) / 10,
    r: Math.round(d.r * 10) / 10,
    k: Math.min(ORB_LEVELS - 1, Math.floor((d.g / 256) * ORB_LEVELS)),
    o: Math.round(d.a * 10) / 10,
  }));
}

/** The grey (0 to 255) a bucket stands for in light mode (its middle); dark mode uses the inverse, as the library does. */
export function levelGrey(k: number): number {
  return Math.round(((k + 0.5) / ORB_LEVELS) * 255);
}

export function orbSvg(): string {
  // Grouped by ink bucket (in order of first appearance, far dots first as in the paint order): one class per group, not per dot.
  const groups = new Map<number, string[]>();
  for (const d of orbDots()) {
    const list = groups.get(d.k) ?? [];
    list.push(`<circle cx="${d.x}" cy="${d.y}" r="${d.r}"${d.o < 1 ? ` fill-opacity="${d.o}"` : ""}/>`);
    groups.set(d.k, list);
  }
  const body = [...groups].map(([k, list]) => `<g class="k${k}">${list.join("")}</g>`).join("");
  return `<svg class="gp-orb" viewBox="0 0 ${ORB_SIZE} ${ORB_SIZE}" width="${ORB_SIZE}" height="${ORB_SIZE}">${body}</svg>`;
}

/** The CSS rules for the buckets: light ink, and the inverse in dark mode. */
export function orbCss(): string {
  const rules: string[] = [];
  for (let k = 0; k < ORB_LEVELS; k++) {
    const g = levelGrey(k);
    rules.push(`.gp-orb .k${k} { fill: rgb(${g}, ${g}, ${g}); } .dark .gp-orb .k${k} { fill: rgb(${255 - g}, ${255 - g}, ${255 - g}); }`);
  }
  return rules.join("\n");
}
