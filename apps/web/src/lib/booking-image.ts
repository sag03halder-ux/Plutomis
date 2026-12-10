/**
 * Picking and preparing the pictures of a booking page, in the browser. Everything that can be a pure function is one: the checks on a
 * chosen file, the crop rectangle (what part of the source picture ends up in the result), the zoom limits, the output size and the
 * error messages. The canvas part at the end is the only code that needs a browser.
 */

import { ApiError } from "@/lib/api/http";
import type { PageImageKind } from "@/lib/api/booking-api";

export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];

/** What the browser accepts to read. A phone photo can be large; the result that is uploaded is far smaller. */
export const MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** What is uploaded. The server accepts 3 MB; the browser stays well under it. */
export const MAX_OUTPUT_BYTES = 1.5 * 1024 * 1024;
/** Smaller pictures would be blown up and look blurry. */
export const MIN_SOURCE_SIDE = 128;

export const IMAGE_SPECS: Record<PageImageKind, { label: string; out: { w: number; h: number } | null; maxSide: number | null; aspect: number | null }> = {
  photo: { label: "Photo", out: { w: 512, h: 512 }, maxSide: null, aspect: 1 },
  cover: { label: "Cover", out: { w: 1600, h: 480 }, maxSide: null, aspect: 1600 / 480 },
  logo: { label: "Logo", out: null, maxSide: 256, aspect: null },
};

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

/* ---- file checks ---- */

export type FileCheck = { ok: true } | { ok: false; message: string };

const TYPE_NAMES: Record<string, string> = { "image/gif": "GIF", "image/svg+xml": "SVG", "application/pdf": "PDF", "image/heic": "HEIC", "image/heif": "HEIC", "image/avif": "AVIF", "image/bmp": "BMP", "image/tiff": "TIFF" };

/** The quick check on what the person picked: type by its declared name, size. The bytes are checked again by `sniffImageType`. */
export function validateImageFile(file: { type: string; size: number; name?: string }): FileCheck {
  const type = (file.type || "").toLowerCase();
  if (type && !(ALLOWED_IMAGE_TYPES as readonly string[]).includes(type)) {
    const what = TYPE_NAMES[type] ? `${TYPE_NAMES[type]} files are not supported.` : "That file is not a picture we can use.";
    return { ok: false, message: `${what} Choose a JPEG, PNG or WebP image.` };
  }
  if (!type && !/\.(jpe?g|png|webp)$/i.test(file.name ?? "")) return { ok: false, message: "That file is not a picture we can use. Choose a JPEG, PNG or WebP image." };
  if (file.size <= 0) return { ok: false, message: "That file is empty. Choose another picture." };
  if (file.size > MAX_INPUT_BYTES) return { ok: false, message: `That picture is larger than ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} MB. Choose a smaller one.` };
  return { ok: true };
}

/** The real type from the first bytes (the declared type can be wrong). null when it is none of jpeg, png, webp. */
export function sniffImageType(bytes: Uint8Array): AllowedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

export function checkDimensions(w: number, h: number): FileCheck {
  if (!(w > 0 && h > 0)) return { ok: false, message: "We could not read that picture. Try another one." };
  if (Math.min(w, h) < MIN_SOURCE_SIDE) return { ok: false, message: `That picture is too small (${w} by ${h}). Use one that is at least ${MIN_SOURCE_SIDE} pixels on each side.` };
  return { ok: true };
}

/* ---- crop math ---- */

export interface CropView {
  /** 1 shows the largest possible area, higher shows a smaller area enlarged */
  zoom: number;
  /** the point of the source picture, in its own pixels, that sits in the middle of the crop frame */
  cx: number;
  cy: number;
}
export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export const clampZoom = (z: number): number => (Number.isFinite(z) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) : MIN_ZOOM);

/** The size of the crop in source pixels: the largest rectangle of this aspect that fits the picture, divided by the zoom. */
export function cropSize(imgW: number, imgH: number, aspect: number, zoom: number): { sw: number; sh: number } {
  const z = clampZoom(zoom);
  const fullW = Math.min(imgW, imgH * aspect);
  return { sw: fullW / z, sh: fullW / aspect / z };
}

/** Keeps the frame inside the picture: the centre is limited so no empty edge is ever inside the crop. */
export function clampCenter(imgW: number, imgH: number, aspect: number, view: CropView): CropView {
  const zoom = clampZoom(view.zoom);
  const { sw, sh } = cropSize(imgW, imgH, aspect, zoom);
  const cx = Math.min(imgW - sw / 2, Math.max(sw / 2, Number.isFinite(view.cx) ? view.cx : imgW / 2));
  const cy = Math.min(imgH - sh / 2, Math.max(sh / 2, Number.isFinite(view.cy) ? view.cy : imgH / 2));
  return { zoom, cx, cy };
}

export const initialView = (imgW: number, imgH: number, aspect: number): CropView => clampCenter(imgW, imgH, aspect, { zoom: 1, cx: imgW / 2, cy: imgH / 2 });

/** The part of the source picture that is cut out. */
export function cropRect(imgW: number, imgH: number, aspect: number, view: CropView): CropRect {
  const v = clampCenter(imgW, imgH, aspect, view);
  const { sw, sh } = cropSize(imgW, imgH, aspect, v.zoom);
  return { sx: v.cx - sw / 2, sy: v.cy - sh / 2, sw, sh };
}

/** Dragging the picture right moves the frame left over it. `dx`, `dy` are pixels of the on-screen frame, `frameW` its width in pixels. */
export function dragView(imgW: number, imgH: number, aspect: number, view: CropView, dx: number, dy: number, frameW: number): CropView {
  if (!(frameW > 0)) return clampCenter(imgW, imgH, aspect, view);
  const { sw } = cropSize(imgW, imgH, aspect, view.zoom);
  const perPx = sw / frameW;
  return clampCenter(imgW, imgH, aspect, { ...view, cx: view.cx - dx * perPx, cy: view.cy - dy * perPx });
}

/** Arrow key step: a share of the visible width. `dirX`, `dirY` are -1, 0 or 1 in the direction the picture should move on screen. */
export function nudgeView(imgW: number, imgH: number, aspect: number, view: CropView, dirX: number, dirY: number, big = false): CropView {
  const { sw } = cropSize(imgW, imgH, aspect, view.zoom);
  const step = sw * (big ? 0.2 : 0.05);
  return clampCenter(imgW, imgH, aspect, { ...view, cx: view.cx - dirX * step, cy: view.cy - dirY * step });
}

/** Zoom keeping the same centre. */
export const zoomView = (imgW: number, imgH: number, aspect: number, view: CropView, zoom: number): CropView => clampCenter(imgW, imgH, aspect, { ...view, zoom });

/** Where the picture sits inside the frame, as percentages of the frame, for plain CSS. */
export function frameLayout(imgW: number, imgH: number, rect: CropRect): { widthPct: number; leftPct: number; topPct: number; heightPct: number } {
  return { widthPct: (imgW / rect.sw) * 100, heightPct: (imgH / rect.sh) * 100, leftPct: (-rect.sx / rect.sw) * 100, topPct: (-rect.sy / rect.sh) * 100 };
}

/** The pixel size of the finished picture. Photo and cover are fixed; a logo is made fit inside a square of `maxSide` and is never enlarged. */
export function outputSize(kind: PageImageKind, srcW: number, srcH: number): { w: number; h: number } {
  const spec = IMAGE_SPECS[kind];
  if (spec.out) return { ...spec.out };
  const max = spec.maxSide ?? 256;
  const scale = Math.min(1, max / Math.max(srcW, srcH));
  return { w: Math.max(1, Math.round(srcW * scale)), h: Math.max(1, Math.round(srcH * scale)) };
}

/** Quality steps tried until the result is under the limit. */
export const QUALITY_STEPS = [0.9, 0.82, 0.74, 0.66, 0.58, 0.5, 0.42];

/** Encodes with falling quality until the blob fits. `encode` returns null when the browser cannot produce it. */
export async function encodeUnderLimit<T extends { size: number }>(encode: (quality: number) => Promise<T | null>, limit = MAX_OUTPUT_BYTES): Promise<T | null> {
  for (const q of QUALITY_STEPS) {
    const out = await encode(q);
    if (!out) return null;
    if (out.size <= limit) return out;
  }
  return null;
}

/* ---- errors ---- */

/** Plain words for what the server answers to an upload or removal. */
export function imageErrorMessage(e: unknown, kind: PageImageKind): string {
  const what = IMAGE_SPECS[kind].label.toLowerCase();
  if (e instanceof ApiError) {
    if (e.status === 413) return `The ${what} is too large for the server. Try a simpler or smaller picture.`;
    if (e.status === 415) return `The server could not use that ${what}. Use a JPEG, PNG or WebP picture.`;
    if (e.status === 429) return "You have uploaded many pictures in the last hour. Wait a while and try again.";
    if (e.status === 403) return "You do not have access to change this page.";
    if (e.status === 404) return "The booking page was not found. Reload the screen and try again.";
    if (e.status === 400) return `The server could not read that ${what}. It may be damaged or have too many pixels. Try another picture.`;
    if (e.status === 409 && e.code === "page_required") return "Save the booking page first, then add pictures.";
    if (e.status === 409) return "The page was changed somewhere else. It was reloaded: check it and save again.";
    // 503 is also how the server says a picture could not be read from storage (`storage_error`): only `storage_unavailable` means it is not set up
    if (e.status === 503 && e.code === "storage_unavailable") return "Picture storage is not available on this server right now. Try again later.";
    if (e.status === 503) return "The picture could not be saved or loaded right now. Try again in a moment.";
    if (e.status >= 500) return "The server had a problem. Try again in a moment.";
    return e.message;
  }
  if (e instanceof TypeError) return "We could not reach the server. Check your connection and try again.";
  return e instanceof Error ? e.message : "Something went wrong";
}

/* ---- browser only ---- */

export interface LoadedImage {
  img: HTMLImageElement;
  url: string;
  width: number;
  height: number;
  type: AllowedImageType;
}

export class ImagePickError extends Error {}

/** Checks the file, reads its first bytes, decodes it. Revoke `url` when done with it. */
export async function loadImageFile(file: File): Promise<LoadedImage> {
  const check = validateImageFile(file);
  if (!check.ok) throw new ImagePickError(check.message);
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const type = sniffImageType(head);
  if (!type) throw new ImagePickError("That file is not a JPEG, PNG or WebP picture, even if its name says so. Choose another.");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const dims = checkDimensions(img.naturalWidth, img.naturalHeight);
    if (!dims.ok) throw new ImagePickError(dims.message);
    return { img, url, width: img.naturalWidth, height: img.naturalHeight, type };
  } catch (e) {
    URL.revokeObjectURL(url);
    if (e instanceof ImagePickError) throw e;
    throw new ImagePickError("We could not read that picture. It may be damaged. Try another one.");
  }
}

export interface PreparedImage {
  blob: Blob;
  filename: string;
  width: number;
  height: number;
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), type, quality));

/** Cuts the crop out, scales it to the output size and encodes it as WebP, or JPEG where WebP is not available (PNG for a logo, which keeps its see-through parts). */
export async function renderImage(kind: PageImageKind, loaded: Pick<LoadedImage, "img" | "width" | "height">, view: CropView): Promise<PreparedImage> {
  const spec = IMAGE_SPECS[kind];
  const aspect = spec.aspect ?? loaded.width / loaded.height;
  const rect = spec.aspect ? cropRect(loaded.width, loaded.height, aspect, view) : { sx: 0, sy: 0, sw: loaded.width, sh: loaded.height };
  const size = outputSize(kind, rect.sw, rect.sh);
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImagePickError("Your browser cannot prepare pictures. Try another browser.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (kind !== "logo") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size.w, size.h);
  }
  ctx.drawImage(loaded.img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, size.w, size.h);
  const tryType = async (type: string) => encodeUnderLimit(async (q) => {
    const b = await toBlob(canvas, type, q);
    return b && b.type === type ? b : null;
  });
  let blob = await tryType("image/webp");
  let ext = "webp";
  if (!blob) {
    blob = kind === "logo" ? await encodeUnderLimit(async () => toBlob(canvas, "image/png", 1)) : await tryType("image/jpeg");
    ext = kind === "logo" ? "png" : "jpg";
  }
  if (!blob) throw new ImagePickError("We could not make this picture small enough. Try a simpler one.");
  return { blob, filename: `${kind}.${ext}`, width: size.w, height: size.h };
}
