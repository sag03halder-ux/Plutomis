/** Byte fixtures for the booking page image checks: tiny, structurally valid PNG, JPEG and WebP files of any stated size (no pixels are rendered). */
import { crc32, deflateSync } from "node:zlib";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
}

/** A PNG whose header says width x height. The pixel data is one filtered row only: enough for the structure, not a real picture. */
export function makePng(width: number, height: number, padBytes = 0): Buffer {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB
    const idat = deflateSync(Buffer.alloc(1 + Math.min(width, 16) * 3));
    const pad = padBytes > 0 ? [pngChunk("tEXt", Buffer.alloc(padBytes, 0x61))] : [];
    return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), ...pad, pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

/** A JPEG (padBytes of extra scan data) with an APP0, a quantisation table, a SOF0 stating width x height, a scan header, a few bytes of data and EOI. */
export function makeJpeg(width: number, height: number, padBytes = 0): Buffer {
    const seg = (marker: number, body: Buffer) => {
        const len = Buffer.alloc(2);
        len.writeUInt16BE(body.length + 2, 0);
        return Buffer.concat([Buffer.from([0xff, marker]), len, body]);
    };
    const sof = Buffer.alloc(15);
    sof[0] = 8;
    sof.writeUInt16BE(height, 1);
    sof.writeUInt16BE(width, 3);
    sof[5] = 3;
    [1, 2, 3].forEach((id, i) => sof.set([id, 0x11, 0], 6 + i * 3));
    const sos = Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);
    return Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        seg(0xe0, Buffer.from("JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00", "latin1")),
        seg(0xdb, Buffer.alloc(65, 1)),
        seg(0xc0, sof),
        seg(0xda, sos),
        Buffer.alloc(8 + padBytes, 0x11),
        Buffer.from([0xff, 0xd9]),
    ]);
}

function riff(chunks: Buffer): Buffer {
    const head = Buffer.alloc(12);
    head.write("RIFF", 0, "latin1");
    head.writeUInt32LE(chunks.length + 4, 4);
    head.write("WEBP", 8, "latin1");
    return Buffer.concat([head, chunks]);
}
function webpChunk(fourcc: string, data: Buffer): Buffer {
    const h = Buffer.alloc(8);
    h.write(fourcc, 0, "latin1");
    h.writeUInt32LE(data.length, 4);
    return Buffer.concat([h, data, data.length % 2 ? Buffer.from([0]) : Buffer.alloc(0)]);
}

/** Lossy WebP: key frame tag, start code 9D 01 2A, then 14 bit width and height. */
export function makeWebpLossy(width: number, height: number, padBytes = 0): Buffer {
    const d = Buffer.alloc(10 + padBytes);
    d.set([0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a], 0);
    d.writeUInt16LE(width, 6);
    d.writeUInt16LE(height, 8);
    return riff(webpChunk("VP8 ", d));
}

/** Lossless WebP: signature 0x2F, then (width-1) and (height-1) as 14 bit fields. */
export function makeWebpLossless(width: number, height: number): Buffer {
    const d = Buffer.alloc(10);
    d[0] = 0x2f;
    d.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
    return riff(webpChunk("VP8L", d));
}

/** Extended WebP: flags, then (width-1) and (height-1) as 24 bit fields. `animated` sets the animation flag. */
export function makeWebpExtended(width: number, height: number, animated = false): Buffer {
    const d = Buffer.alloc(10);
    d[0] = animated ? 0x02 : 0x00;
    d.writeUIntLE(width - 1, 4, 3);
    d.writeUIntLE(height - 1, 7, 3);
    return riff(Buffer.concat([webpChunk("VP8X", d), webpChunk("VP8 ", (() => { const v = Buffer.alloc(10); v.set([0x10, 0, 0, 0x9d, 0x01, 0x2a], 0); v.writeUInt16LE(width, 6); v.writeUInt16LE(height, 8); return v; })())]));
}

export const makeGif = () => Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.from([1, 0, 1, 0, 0, 0, 0]), Buffer.from([0x3b])]);
export const makeSvg = () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
