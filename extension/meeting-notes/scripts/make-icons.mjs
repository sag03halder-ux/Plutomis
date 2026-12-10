// Draws the toolbar icons (a blue rounded square with a white ring and a dot) as PNG files without any image library.
// Run once: node scripts/make-icons.mjs. The PNGs are committed.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
};

function icon(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, cy = size / 2;
  const radius = size * 0.22; // corner radius of the square
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      // rounded square coverage
      const dx = Math.max(Math.abs(px - cx) - (cx - radius), 0), dy = Math.max(Math.abs(py - cy) - (cy - radius), 0);
      const sq = Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
      // white ring and a white dot
      const d = Math.hypot(px - cx, py - cy);
      const ring = Math.min(1, Math.max(0, 1 - Math.abs(d - size * 0.3) / (size * 0.07 + 0.5) + 0.5 * 0)) * (Math.abs(d - size * 0.3) < size * 0.07 + 0.5 ? 1 : 0);
      const dot = Math.min(1, Math.max(0, size * 0.13 - d + 0.5));
      const white = Math.max(ring, dot);
      const r = Math.round(37 + (255 - 37) * white), g = Math.round(99 + (255 - 99) * white), b = Math.round(235 + (255 - 235) * white);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = Math.round(255 * sq);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const out = join(dirname(fileURLToPath(import.meta.url)), "../src/icons");
mkdirSync(out, { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(join(out, `icon-${s}.png`), icon(s));
console.log("icons written to", out);
