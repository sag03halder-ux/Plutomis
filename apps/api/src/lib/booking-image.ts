/**
 * Image checks for the booking page pictures (photo, cover, logo), done on the bytes alone: no decode library, nothing is
 * rendered or resized on the server (the browser resizes before upload). The declared type and the file name are never trusted.
 *
 * What is accepted: PNG, JPEG and WebP (still, not animated). Everything else, SVG and GIF included, is refused.
 * Each format is checked structurally, not only by its first bytes, so a PNG header followed by HTML (a polyglot) is refused:
 *   PNG   the 8 byte signature, then chunks that each carry a valid CRC, IHDR first, IEND last, nothing after IEND.
 *   JPEG  FFD8, then marker segments up to a start-of-frame (width and height live there), and the file ends with EOI (FFD9).
 *   WebP  RIFF container whose declared size equals the file size, then one of VP8 (lossy), VP8L (lossless), VP8X (extended, no animation).
 * Width and height are read from those headers and checked against the caps of the picture's kind.
 */
import { crc32 } from "node:zlib";
import type { PageImageKind } from "./booking-page-schemas.js";

export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export type ImageMime = "image/png" | "image/jpeg" | "image/webp";
export const EXT_OF_MIME: Record<ImageMime, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
export const MIME_OF_EXT: Record<string, ImageMime> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

/** Width and height caps in pixels: photo 2048 square, cover 3200 x 1200, logo 1024. */
export const IMAGE_CAPS: Record<PageImageKind, { width: number; height: number }> = {
    photo: { width: 2048, height: 2048 },
    cover: { width: 3200, height: 1200 },
    logo: { width: 1024, height: 1024 },
};

export type ImageInfo = { mime: ImageMime; width: number; height: number };
export type ImageProblem = "unsupported_type" | "corrupt";
export type SniffResult = ({ ok: true } & ImageInfo) | { ok: false; reason: ImageProblem };

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const corrupt = (): SniffResult => ({ ok: false, reason: "corrupt" });

// ---- PNG --------------------------------------------------------------------------------------------------------

export function readPng(buf: Buffer): { width: number; height: number } | null {
    if (buf.length < 8 + 12 + 13 + 12 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
    let pos = 8;
    let width = 0;
    let height = 0;
    let first = true;
    while (pos + 12 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString("latin1", pos + 4, pos + 8);
        if (!/^[A-Za-z]{4}$/.test(type)) return null;
        const end = pos + 12 + len;
        if (len > 0x7fffffff || end > buf.length) return null;
        if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) return null;
        if (first) {
            if (type !== "IHDR" || len !== 13) return null;
            width = buf.readUInt32BE(pos + 8);
            height = buf.readUInt32BE(pos + 12);
            first = false;
        } else if (type === "IHDR") return null;
        if (type === "IEND") return len === 0 && end === buf.length && width > 0 && height > 0 ? { width, height } : null;
        pos = end;
    }
    return null;
}

// ---- JPEG -------------------------------------------------------------------------------------------------------

export function readJpeg(buf: Buffer): { width: number; height: number } | null {
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
    // the file must end with EOI, allowing zero padding some encoders add
    let last = buf.length;
    while (last > 2 && buf[last - 1] === 0x00) last--;
    if (buf[last - 2] !== 0xff || buf[last - 1] !== 0xd9) return null;
    let pos = 2;
    while (pos + 4 <= buf.length) {
        if (buf[pos] !== 0xff) return null;
        let marker = buf[pos + 1]!;
        while (marker === 0xff && pos + 2 < buf.length) {
            pos++; // fill bytes before a marker
            marker = buf[pos + 1]!;
        }
        if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
            pos += 2; // standalone markers carry no length
            continue;
        }
        if (marker === 0xd9 || marker === 0xda) return null; // image data or end before any frame header
        const len = buf.readUInt16BE(pos + 2);
        if (len < 2 || pos + 2 + len > buf.length) return null;
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) {
            if (len < 8) return null;
            const height = buf.readUInt16BE(pos + 5);
            const width = buf.readUInt16BE(pos + 7);
            return width > 0 && height > 0 ? { width, height } : null;
        }
        pos += 2 + len;
    }
    return null;
}

// ---- WebP -------------------------------------------------------------------------------------------------------

export function readWebp(buf: Buffer): { width: number; height: number } | null {
    if (buf.length < 30 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") return null;
    if (buf.readUInt32LE(4) + 8 !== buf.length) return null;
    const fourcc = buf.toString("latin1", 12, 16);
    const chunkLen = buf.readUInt32LE(16);
    if (20 + chunkLen > buf.length) return null;
    let width: number;
    let height: number;
    if (fourcc === "VP8 ") {
        if (chunkLen < 10 || (buf[20]! & 1) !== 0) return null; // bit 0 clear marks a key frame, the only kind a still image has
        if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
        width = buf.readUInt16LE(26) & 0x3fff;
        height = buf.readUInt16LE(28) & 0x3fff;
    } else if (fourcc === "VP8L") {
        if (chunkLen < 5 || buf[20] !== 0x2f) return null;
        const bits = buf.readUInt32LE(21);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (fourcc === "VP8X") {
        if (chunkLen < 10) return null;
        if ((buf[20]! & 0x02) !== 0) return null; // animation
        width = buf.readUIntLE(24, 3) + 1;
        height = buf.readUIntLE(27, 3) + 1;
    } else return null;
    return width > 0 && height > 0 ? { width, height } : null;
}

// ---- entry points -----------------------------------------------------------------------------------------------

/** Find the real type from the magic bytes and read the dimensions from the header. The caller's own claims are never an input. */
export function sniffImage(buf: Buffer): SniffResult {
    if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) {
        const d = readPng(buf);
        return d ? { ok: true, mime: "image/png", ...d } : corrupt();
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        const d = readJpeg(buf);
        return d ? { ok: true, mime: "image/jpeg", ...d } : corrupt();
    }
    if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
        const d = readWebp(buf);
        return d ? { ok: true, mime: "image/webp", ...d } : corrupt();
    }
    return { ok: false, reason: "unsupported_type" };
}

export type KindCheck = ({ ok: true } & ImageInfo) | { ok: false; reason: ImageProblem | "too_large" | "dimensions"; message: string };

/** Size, type and dimension checks for one picture of a booking page. */
export function checkPageImage(kind: PageImageKind, buf: Buffer): KindCheck {
    if (buf.length === 0) return { ok: false, reason: "corrupt", message: "The file is empty" };
    if (buf.length > MAX_IMAGE_BYTES) return { ok: false, reason: "too_large", message: "The image is larger than 3 MB" };
    const s = sniffImage(buf);
    if (!s.ok) return { ok: false, reason: s.reason, message: s.reason === "unsupported_type" ? "Only WebP, JPEG and PNG images are accepted" : "The image file is damaged or incomplete" };
    const cap = IMAGE_CAPS[kind];
    if (s.width > cap.width || s.height > cap.height) return { ok: false, reason: "dimensions", message: `The ${kind} may be at most ${cap.width} x ${cap.height} pixels` };
    return s;
}
