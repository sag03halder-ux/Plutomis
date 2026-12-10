import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/http";
import { MAX_INPUT_BYTES, MAX_ZOOM, MIN_SOURCE_SIDE, MIN_ZOOM, checkDimensions, clampCenter, clampZoom, cropRect, cropSize, dragView, encodeUnderLimit, frameLayout, imageErrorMessage, initialView, nudgeView, outputSize, sniffImageType, validateImageFile, zoomView } from "../booking-image";

const file = (type: string, size = 1000, name = "x") => ({ type, size, name });

describe("validateImageFile", () => {
  it("accepts jpeg, png and webp", () => {
    for (const t of ["image/jpeg", "image/png", "image/webp"]) expect(validateImageFile(file(t))).toEqual({ ok: true });
  });
  it("refuses everything else with a plain message that names the allowed types", () => {
    for (const [t, word] of [["image/gif", "GIF"], ["image/svg+xml", "SVG"], ["application/pdf", "PDF"], ["image/heic", "HEIC"], ["text/plain", "not a picture"]] as const) {
      const r = validateImageFile(file(t));
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).toContain(word);
        expect(r.message).toContain("JPEG, PNG or WebP");
      }
    }
  });
  it("falls back to the extension when the browser gives no type", () => {
    expect(validateImageFile(file("", 10, "me.PNG")).ok).toBe(true);
    expect(validateImageFile(file("", 10, "me.gif")).ok).toBe(false);
  });
  it("refuses an empty file and one that is far too large", () => {
    expect(validateImageFile(file("image/png", 0)).ok).toBe(false);
    const big = validateImageFile(file("image/png", MAX_INPUT_BYTES + 1));
    expect(big.ok).toBe(false);
  });
});

describe("sniffImageType (the bytes, not the name)", () => {
  it("knows the three formats", () => {
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg");
    expect(sniffImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniffImageType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
  });
  it("refuses GIF, SVG text, a WAV that starts like WebP, and short input", () => {
    expect(sniffImageType(new TextEncoder().encode("GIF89a......"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<svg xmlns='x'/>"))).toBeNull();
    expect(sniffImageType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45]))).toBeNull();
    expect(sniffImageType(new Uint8Array(2))).toBeNull();
  });
});

describe("checkDimensions", () => {
  it("refuses pictures that would have to be blown up", () => {
    expect(checkDimensions(100, 2000).ok).toBe(false);
    expect(checkDimensions(MIN_SOURCE_SIDE, MIN_SOURCE_SIDE).ok).toBe(true);
    expect(checkDimensions(0, 10).ok).toBe(false);
  });
});

describe("crop math", () => {
  it("a square crop of a landscape picture is as tall as the picture", () => {
    expect(cropSize(4000, 3000, 1, 1)).toEqual({ sw: 3000, sh: 3000 });
  });
  it("a wide crop of a portrait picture is as wide as the picture and has the aspect", () => {
    const { sw, sh } = cropSize(1000, 2000, 1600 / 480, 1);
    expect(sw).toBe(1000);
    expect(sw / sh).toBeCloseTo(1600 / 480, 6);
  });
  it("a picture narrower than the aspect uses its full width, a wider one its full height", () => {
    const r = cropSize(3200, 480, 1600 / 480, 1);
    expect(r.sh).toBe(480);
    expect(r.sw).toBeCloseTo(1600, 6);
  });
  it("zoom is limited to 1..4 and nonsense falls back to 1", () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(9)).toBe(MAX_ZOOM);
    expect(clampZoom(NaN)).toBe(MIN_ZOOM);
    expect(clampZoom(2.5)).toBe(2.5);
  });
  it("zooming in shrinks the area by the factor and keeps the aspect", () => {
    const a = cropSize(4000, 3000, 1, 2);
    expect(a.sw).toBe(1500);
    expect(a.sh).toBe(1500);
    expect(cropSize(4000, 3000, 1, 99).sw).toBe(750);
  });
  it("the first view is centred and the crop rectangle lies inside the picture", () => {
    const r = cropRect(4000, 3000, 1, initialView(4000, 3000, 1));
    expect(r).toEqual({ sx: 500, sy: 0, sw: 3000, sh: 3000 });
  });
  it("never leaves the picture, wherever the centre is pushed", () => {
    for (const zoom of [1, 1.7, 4]) {
      for (const [cx, cy] of [[-5000, -5000], [99999, 99999], [0, 3000], [4000, 0], [NaN, NaN]] as const) {
        const r = cropRect(4000, 3000, 1, { zoom, cx, cy });
        expect(r.sx).toBeGreaterThanOrEqual(0);
        expect(r.sy).toBeGreaterThanOrEqual(0);
        expect(r.sx + r.sw).toBeLessThanOrEqual(4000 + 1e-6);
        expect(r.sy + r.sh).toBeLessThanOrEqual(3000 + 1e-6);
      }
    }
  });
  it("clampCenter also clamps the zoom", () => {
    expect(clampCenter(100, 100, 1, { zoom: 50, cx: 50, cy: 50 }).zoom).toBe(MAX_ZOOM);
  });
  it("dragging the picture to the right moves the crop to the left, in proportion to the frame", () => {
    const v0 = zoomView(4000, 3000, 1, initialView(4000, 3000, 1), 2); // crop is 1500 wide
    const v1 = dragView(4000, 3000, 1, v0, 100, 0, 300); // 100 of 300 frame pixels = a third of 1500 = 500
    expect(v1.cx).toBeCloseTo(v0.cx - 500, 6);
    expect(v1.cy).toBe(v0.cy);
  });
  it("dragging at zoom 1 along the short side does nothing, along the long side it moves", () => {
    const v0 = initialView(4000, 3000, 1);
    expect(dragView(4000, 3000, 1, v0, 0, 80, 300).cy).toBe(v0.cy);
    expect(dragView(4000, 3000, 1, v0, 40, 0, 300).cx).toBeLessThan(v0.cx);
    expect(dragView(4000, 3000, 1, v0, 10, 10, 0)).toEqual(v0);
  });
  it("arrow keys move the picture in the arrow's direction by 5 percent (20 with shift) of the visible width", () => {
    const v0 = zoomView(4000, 3000, 1, initialView(4000, 3000, 1), 2);
    const left = nudgeView(4000, 3000, 1, v0, -1, 0);
    expect(left.cx).toBeCloseTo(v0.cx + 75, 6); // picture moves left, the crop moves right
    expect(nudgeView(4000, 3000, 1, v0, 0, 1, true).cy).toBeCloseTo(v0.cy - 300, 6);
  });
  it("the frame layout puts the crop corner at the frame corner", () => {
    const rect = cropRect(4000, 3000, 1, initialView(4000, 3000, 1));
    const l = frameLayout(4000, 3000, rect);
    expect(l.widthPct).toBeCloseTo((4000 / 3000) * 100, 6);
    expect(l.leftPct).toBeCloseTo(-(500 / 3000) * 100, 6);
    expect(l.topPct).toBeCloseTo(0, 6);
  });
});

describe("outputSize", () => {
  it("photo is 512 by 512 and cover 1600 by 480 whatever the source", () => {
    expect(outputSize("photo", 3000, 3000)).toEqual({ w: 512, h: 512 });
    expect(outputSize("photo", 200, 200)).toEqual({ w: 512, h: 512 });
    expect(outputSize("cover", 5000, 1500)).toEqual({ w: 1600, h: 480 });
  });
  it("a logo fits within 256 on its longest side, keeps its ratio, and is never enlarged", () => {
    expect(outputSize("logo", 1024, 512)).toEqual({ w: 256, h: 128 });
    expect(outputSize("logo", 300, 900)).toEqual({ w: 85, h: 256 });
    expect(outputSize("logo", 120, 60)).toEqual({ w: 120, h: 60 });
    expect(outputSize("logo", 256, 256)).toEqual({ w: 256, h: 256 });
  });
});

describe("encodeUnderLimit", () => {
  it("returns the first quality that fits and stops there", async () => {
    const tried: number[] = [];
    const out = await encodeUnderLimit(async (q) => { tried.push(q); return { size: q > 0.8 ? 2_000_000 : 900_000, q }; });
    expect(out?.q).toBe(0.74);
    expect(tried).toEqual([0.9, 0.82, 0.74]);
  });
  it("gives up with null when nothing fits or the browser cannot encode", async () => {
    expect(await encodeUnderLimit(async () => ({ size: 9_000_000 }))).toBeNull();
    expect(await encodeUnderLimit(async () => null)).toBeNull();
  });
});

describe("imageErrorMessage", () => {
  it("says what happened in plain words for 413, 415 and 429", () => {
    expect(imageErrorMessage(new ApiError("x", 413), "photo")).toMatch(/too large/);
    expect(imageErrorMessage(new ApiError("x", 415), "cover")).toMatch(/JPEG, PNG or WebP/);
    expect(imageErrorMessage(new ApiError("x", 429), "logo")).toMatch(/last hour/);
  });
  it("covers damaged pictures (400), a page that does not exist yet (409), storage missing (503)", () => {
    expect(imageErrorMessage(new ApiError("bad", 400), "photo")).toMatch(/damaged or have too many pixels/);
    expect(imageErrorMessage(new ApiError("x", 409, "page_required"), "photo")).toMatch(/Save the booking page first/);
    expect(imageErrorMessage(new ApiError("x", 503, "storage_unavailable"), "photo")).toMatch(/storage is not available/);
  });
  it("covers forbidden, server errors and a lost connection", () => {
    expect(imageErrorMessage(new ApiError("x", 403), "photo")).toMatch(/do not have access/);
    expect(imageErrorMessage(new ApiError("x", 503, "storage_error"), "photo")).toMatch(/could not be saved or loaded/);
    expect(imageErrorMessage(new ApiError("x", 500), "photo")).toMatch(/server had a problem/);
    expect(imageErrorMessage(new TypeError("Failed to fetch"), "photo")).toMatch(/could not reach the server/);
  });
});
