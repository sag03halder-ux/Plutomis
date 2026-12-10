#!/usr/bin/env node
/**
 * Builds the Plutomis lockup (the Bloom in front, then "plutomis") from the brand artwork itself:
 *  - the letters p l u t m i s are the vector glyphs of the brand wordmark (public/plutomis-logo.svg),
 *  - the o, which the wordmark never had (the Bloom stood in for it), is drawn from the bowl of the brand p: its right half, mirrored,
 *    with the counter narrowed so the side strokes sit between the p's top stroke and its stem,
 *  - the Bloom is the brand sheet's geometry (six rings of radius 16 around a dot, in a 100 unit square), top on the ascender line and
 *    bottom on the descender line, which puts its centre on the middle of the x-height.
 * Colours (Plutomis palette, chosen by the owner): Plutonic Blue #008CFF rings on every ground; Cosmic Black #080C16 letters and dot on light
 * grounds, Frozen White #F8FAFF on dark.
 *
 *   node scripts/build-plutomis-lockup.mjs     writes src/components/brand/lockup-data.ts and public/plutomis-lockup{,-dark,-small,-small-dark}.svg
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BLUE = "#008CFF"; // Plutonic Blue, the Bloom on light and dark
export const COSMIC = "#080C16";
export const FROZEN = "#F8FAFF";

// ---- the brand glyphs ----
const art = fs.readFileSync(path.join(root, "public/plutomis-logo.svg"), "utf8");
const found = [...art.matchAll(/<g transform="translate\(([\d.]+), ([\d.]+)\)"><g><path d="([^"]+)"/g)].map((m) => ({ x: +m[1], d: m[3] }));
if (found.length !== 7) throw new Error(`expected the 7 glyphs p l u t m i s in the wordmark, found ${found.length}`);
const NAMES = ["p", "l", "u", "t", "m", "i", "s"];
const GROUP_X = [0, 0, 0, 0, 605, 605, 605]; // m i s sit in a second group moved 605 to the right

function parse(d) {
  const t = d.match(/[MLCZ]|-?[\d.]+/g);
  const subs = [];
  let cur = null;
  for (let i = 0; i < t.length; ) {
    const c = t[i++];
    if (c === "M") subs.push((cur = [{ cmd: "M", pts: [[+t[i++], +t[i++]]] }]));
    else if (c === "L") cur.push({ cmd: "L", pts: [[+t[i++], +t[i++]]] });
    else if (c === "C") cur.push({ cmd: "C", pts: [[+t[i++], +t[i++]], [+t[i++], +t[i++]], [+t[i++], +t[i++]]] });
    else cur.push({ cmd: "Z", pts: [] });
  }
  return subs.filter((sp) => sp.length > 1); // drop the trailing lone moveto
}
const r2 = (n) => String(Math.round(n * 100) / 100);
const ser = (subs, dx = 0) => subs.map((sp) => sp.map((s) => s.cmd + s.pts.map(([x, y]) => ` ${r2(x + dx)} ${r2(y)}`).join("")).join(" ")).join(" ");
const bounds = (subs) => {
  const xs = subs.flat().flatMap((s) => s.pts.map((p) => p[0]));
  return { minX: Math.min(...xs), maxX: Math.max(...xs) };
};
const glyph = {};
NAMES.forEach((n, k) => {
  const subs = parse(found[k].d);
  glyph[n] = { subs, origin: found[k].x + GROUP_X[k], ...bounds(subs) };
});

// ---- the o, from the p's bowl (numbers copied from the p glyph: outer right half top->bottom, counter right half bottom->top) ----
const N = (s) => s.split(" ").map(Number);
const OUTER = { start: [85.078125, -124.4375], segs: ["C 93.867188 -124.4375 101.867188 -122.726562 109.078125 -119.3125", "C 116.285156 -115.90625 122.425781 -111.28125 127.5 -105.4375",
  "C 132.582031 -99.601562 136.453125 -92.929688 139.109375 -85.421875", "C 141.765625 -77.910156 143.09375 -70.0625 143.09375 -61.875", "L 143.09375 -58.6875",
  "C 143.09375 -50.5 141.722656 -42.648438 138.984375 -35.140625", "C 136.253906 -27.640625 132.347656 -20.96875 127.265625 -15.125",
  "C 122.191406 -9.289062 116.050781 -4.664062 108.84375 -1.25", "C 101.644531 2.164062 93.570312 3.875 84.625 3.875"] };
const COUNTER = { start: [82.34375, -11.140625], segs: ["C 91.445312 -11.140625 99.257812 -13.300781 105.78125 -17.625", "C 112.300781 -21.945312 117.304688 -27.863281 120.796875 -35.375",
  "C 124.285156 -42.882812 126.03125 -51.1875 126.03125 -60.28125", "C 126.03125 -69.6875 124.242188 -78.066406 120.671875 -85.421875",
  "C 117.109375 -92.773438 112.066406 -98.613281 105.546875 -102.9375", "C 99.023438 -107.257812 91.289062 -109.421875 82.34375 -109.421875"] };
function half(h, axis, sx) {
  const tx = ([x, y]) => [(x - axis) * sx, y];
  const segs = h.segs.map((s) => {
    const v = N(s.slice(2));
    const pts = [];
    for (let i = 0; i < v.length; i += 2) pts.push(tx([v[i], v[i + 1]]));
    return { cmd: s[0], pts };
  });
  return { start: tx(h.start), segs };
}
function mirrored(h) { // the right half, then the same half mirrored back to the start: one closed, left-right symmetric contour
  const ends = [h.start, ...h.segs.map((s) => s.pts.at(-1))];
  const m = ([x, y]) => [-x, y];
  const back = [];
  for (let i = h.segs.length - 1; i >= 0; i--) {
    const s = h.segs[i];
    back.push(s.cmd === "L" ? { cmd: "L", pts: [m(ends[i])] } : { cmd: "C", pts: [m(s.pts[1]), m(s.pts[0]), m(ends[i])] });
  }
  return [{ cmd: "M", pts: [h.start] }, ...h.segs, { cmd: "L", pts: [m(ends.at(-1))] }, ...back, { cmd: "Z", pts: [] }];
}
const OUTER_AXIS = (85.078125 + 84.625) / 2;
const OUTER_HALF = 143.09375 - OUTER_AXIS;
const O_SIDE = 16.4; // side stroke: between the p's top stroke (15) and its stem (17.06)
const counterScale = (OUTER_HALF - O_SIDE) / (126.03125 - 82.34375);
const oSubs = [mirrored(half(OUTER, OUTER_AXIS, 1)), mirrored(half(COUNTER, 82.34375, counterScale))];
glyph.o = { subs: oSubs, origin: 0, minX: -OUTER_HALF, maxX: OUTER_HALF };

// ---- spacing: the brand wordmark's own gaps, and for the o the p-to-l gap measured at bowl height ----
const inkL = (n) => glyph[n].origin + glyph[n].minX;
const inkR = (n) => glyph[n].origin + glyph[n].maxX;
const ROUND_TO_STEM = glyph.l.origin + 23.203125 - inkR("p"); // the p's bowl to the l's stem
const AFTER = { p: inkL("l") - inkR("p"), l: inkL("u") - inkR("l"), u: inkL("t") - inkR("u"), t: 22, o: ROUND_TO_STEM, m: inkL("i") - inkR("m"), i: inkL("s") - inkR("i") };
let x = 0;
const letters = [];
let oPath = "";
for (const n of ["p", "l", "u", "t", "o", "m", "i", "s"]) {
  const g = glyph[n];
  const dx = x - g.minX;
  if (n === "o") oPath = ser(g.subs, dx);
  else letters.push(ser(g.subs, dx));
  x = dx + g.maxX + (AFTER[n] ?? 0);
}
const textWidth = x;

// ---- the Bloom and the lockup frame (text units: baseline at y 0) ----
const ASCENDER = -166.0625;
const DESCENDER = 45.5;
const RINGS = [[50, 33], [64.72, 41.5], [64.72, 58.5], [50, 67], [35.28, 58.5], [35.28, 41.5]];
const BASE_STROKE = 3.6; // the brand sheet's ring weight; small sizes use 4.6 (see PlatformLockup)
const extent = 66 + BASE_STROKE; // the Bloom's visible height in its own units
const k = (DESCENDER - ASCENDER) / extent;
const bloomX = -(19.28 - BASE_STROKE / 2) * k;
const bloomY = ASCENDER - (17 - BASE_STROKE / 2) * k;
const bloomW = (61.44 + BASE_STROKE) * k;
const GAP = 60; // half the x-height
const textX = bloomW + GAP;
const PAD = 3;
const vb = [-PAD, ASCENDER - PAD, textX + textWidth + 2 * PAD, DESCENDER - ASCENDER + 2 * PAD].map((n) => Math.round(n * 100) / 100);

const data = {
  viewBox: vb.join(" "),
  width: vb[2],
  height: vb[3],
  bloom: { transform: `translate(${r2(bloomX)} ${r2(bloomY)}) scale(${(Math.round(k * 10000) / 10000)})`, rings: RINGS, radius: 16, dot: 5.5 },
  text: { transform: `translate(${r2(textX)} 0)`, letters: letters.join(" "), o: oPath },
};
const header = "// Generated by scripts/build-plutomis-lockup.mjs from the brand wordmark. Do not edit by hand.\n";
fs.writeFileSync(path.join(root, "src/components/brand/lockup-data.ts"), `${header}export const LOCKUP = ${JSON.stringify(data, null, 2)} as const;\n`);

const svg = (blue, ink, stroke = BASE_STROKE) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${data.viewBox}" width="${Math.round(data.width)}" height="${Math.round(data.height)}" role="img" aria-label="Plutomis">` +
  `<g transform="${data.bloom.transform}">${RINGS.map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="16" fill="none" stroke="${blue}" stroke-width="${stroke}"/>`).join("")}<circle cx="50" cy="50" r="5.5" fill="${ink}"/></g>` +
  `<g transform="${data.text.transform}" fill="${ink}"><path d="${data.text.letters}"/><path fill-rule="evenodd" d="${data.text.o}"/></g></svg>\n`;
fs.writeFileSync(path.join(root, "public/plutomis-lockup.svg"), svg(BLUE, COSMIC));
fs.writeFileSync(path.join(root, "public/plutomis-lockup-dark.svg"), svg(BLUE, FROZEN));
// the same at the small-size ring weight, for places that show it under 48 px as a file (the mobile sign in, the marketing site header)
fs.writeFileSync(path.join(root, "public/plutomis-lockup-small.svg"), svg(BLUE, COSMIC, 4.6));
fs.writeFileSync(path.join(root, "public/plutomis-lockup-small-dark.svg"), svg(BLUE, FROZEN, 4.6));
console.log(`lockup ${Math.round(data.width)} x ${Math.round(data.height)} (text ${Math.round(textWidth)}, Bloom ${Math.round(bloomW)} wide)`);
