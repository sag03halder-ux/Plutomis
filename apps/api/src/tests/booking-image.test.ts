import { describe, expect, it } from "vitest";
import { IMAGE_CAPS, MAX_IMAGE_BYTES, checkPageImage, readJpeg, readPng, readWebp, sniffImage } from "../lib/booking-image.js";
import { makeGif, makeJpeg, makePng, makeSvg, makeWebpExtended, makeWebpLossless, makeWebpLossy } from "./booking-image-fixtures.js";

describe("PNG header reader", () => {
    it("reads width and height from IHDR", () => {
        expect(readPng(makePng(512, 512))).toEqual({ width: 512, height: 512 });
        expect(readPng(makePng(1600, 480))).toEqual({ width: 1600, height: 480 });
        expect(sniffImage(makePng(7, 9))).toEqual({ ok: true, mime: "image/png", width: 7, height: 9 });
    });
    it("refuses a truncated file, a bad checksum, a zero size and trailing bytes after IEND", () => {
        const png = makePng(100, 100);
        expect(readPng(png.subarray(0, png.length - 5))).toBeNull();
        expect(readPng(png.subarray(0, 20))).toBeNull();
        const badCrc = Buffer.from(png);
        badCrc[20] ^= 0xff; // inside IHDR data
        expect(readPng(badCrc)).toBeNull();
        expect(readPng(makePng(0, 10))).toBeNull();
        expect(readPng(Buffer.concat([png, Buffer.from("<script>alert(1)</script>")]))).toBeNull();
    });
    it("refuses a PNG header followed by HTML (polyglot)", () => {
        const poly = Buffer.concat([makePng(10, 10).subarray(0, 33), Buffer.from("<html><script>alert(1)</script></html>")]);
        expect(sniffImage(poly)).toEqual({ ok: false, reason: "corrupt" });
    });
});

describe("JPEG header reader", () => {
    it("reads width and height from the SOF marker", () => {
        expect(readJpeg(makeJpeg(800, 600))).toEqual({ width: 800, height: 600 });
        expect(sniffImage(makeJpeg(3200, 1200))).toEqual({ ok: true, mime: "image/jpeg", width: 3200, height: 1200 });
    });
    it("refuses truncated files, a missing frame header, trailing HTML and a zero size", () => {
        const jpg = makeJpeg(100, 100);
        expect(readJpeg(jpg.subarray(0, jpg.length - 2))).toBeNull(); // no EOI
        expect(readJpeg(jpg.subarray(0, 30))).toBeNull();
        expect(readJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
        expect(readJpeg(Buffer.concat([jpg, Buffer.from("<html>")]))).toBeNull();
        expect(readJpeg(makeJpeg(0, 10))).toBeNull();
    });
    it("allows zero padding after EOI", () => {
        expect(readJpeg(Buffer.concat([makeJpeg(10, 20), Buffer.alloc(3)]))).toEqual({ width: 10, height: 20 });
    });
});

describe("WebP header reader", () => {
    it("reads lossy (VP8), lossless (VP8L) and extended (VP8X) headers", () => {
        expect(readWebp(makeWebpLossy(640, 480))).toEqual({ width: 640, height: 480 });
        expect(readWebp(makeWebpLossless(1024, 333))).toEqual({ width: 1024, height: 333 });
        expect(readWebp(makeWebpExtended(3000, 1100))).toEqual({ width: 3000, height: 1100 });
        expect(sniffImage(makeWebpLossy(5, 6))).toEqual({ ok: true, mime: "image/webp", width: 5, height: 6 });
    });
    it("refuses animated WebP, a wrong RIFF size, truncation and trailing HTML", () => {
        expect(readWebp(makeWebpExtended(100, 100, true))).toBeNull();
        const w = makeWebpLossy(10, 10);
        expect(readWebp(w.subarray(0, w.length - 3))).toBeNull();
        expect(readWebp(Buffer.concat([w, Buffer.from("<html>")]))).toBeNull();
        expect(readWebp(w.subarray(0, 20))).toBeNull();
        const noStart = Buffer.from(w);
        noStart[23] = 0;
        expect(readWebp(noStart)).toBeNull();
    });
});

describe("sniffImage and checkPageImage", () => {
    it("refuses SVG, GIF, HTML, PDF and empty input as unsupported or empty, whatever they claim to be", () => {
        for (const bytes of [makeSvg(), makeGif(), Buffer.from("<!doctype html><html></html>"), Buffer.from("%PDF-1.4\n"), Buffer.from("RIFF"), Buffer.alloc(40)]) {
            expect(sniffImage(bytes)).toEqual({ ok: false, reason: "unsupported_type" });
        }
        expect(checkPageImage("photo", Buffer.alloc(0))).toMatchObject({ ok: false });
        expect(checkPageImage("photo", makeSvg())).toMatchObject({ ok: false, reason: "unsupported_type" });
        expect(checkPageImage("photo", makeGif())).toMatchObject({ ok: false, reason: "unsupported_type" });
    });
    it("applies the dimension cap of each kind, at the cap and one pixel over", () => {
        expect(IMAGE_CAPS).toEqual({ photo: { width: 2048, height: 2048 }, cover: { width: 3200, height: 1200 }, logo: { width: 1024, height: 1024 } });
        expect(checkPageImage("photo", makeJpeg(2048, 2048))).toMatchObject({ ok: true });
        expect(checkPageImage("photo", makeJpeg(2049, 100))).toMatchObject({ ok: false, reason: "dimensions" });
        expect(checkPageImage("photo", makePng(100, 2049))).toMatchObject({ ok: false, reason: "dimensions" });
        expect(checkPageImage("cover", makeWebpLossy(3200, 1200))).toMatchObject({ ok: true });
        expect(checkPageImage("cover", makeWebpLossy(3200, 1201))).toMatchObject({ ok: false, reason: "dimensions" });
        expect(checkPageImage("cover", makePng(3201, 100))).toMatchObject({ ok: false, reason: "dimensions" });
        expect(checkPageImage("logo", makePng(1024, 1024))).toMatchObject({ ok: true });
        expect(checkPageImage("logo", makePng(1025, 10))).toMatchObject({ ok: false, reason: "dimensions" });
        // a huge claimed size in a tiny file is refused from the header alone
        expect(checkPageImage("photo", makePng(0x7fffffff, 0x7fffffff))).toMatchObject({ ok: false, reason: "dimensions" });
    });
    it("caps the file at 3 MB", () => {
        expect(checkPageImage("cover", makePng(10, 10, MAX_IMAGE_BYTES - 200))).toMatchObject({ ok: true });
        expect(checkPageImage("cover", makePng(10, 10, MAX_IMAGE_BYTES))).toMatchObject({ ok: false, reason: "too_large" });
    });
    it("is decided by the bytes: a PNG is a PNG whatever else claims otherwise", () => {
        expect(sniffImage(makeWebpLossy(10, 10))).toMatchObject({ mime: "image/webp" });
        expect(sniffImage(makeJpeg(10, 10))).toMatchObject({ mime: "image/jpeg" });
    });
});
