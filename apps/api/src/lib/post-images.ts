import crypto from "crypto";
import { z } from "zod";

/**
 * Post images sent as JSON (base64), for clients that cannot send multipart (the Plutomis MCP server). Stored in the same
 * "post-attachments" bucket the web app uploads to and the publish job reads (queues/cron-publish-posts.job.ts).
 * Only PNG, JPEG, GIF and WebP, recognised by their first bytes: the declared type has to agree with the bytes.
 */
export const POST_ATTACHMENT_BUCKET = "post-attachments";
export const MAX_POST_IMAGE_BYTES = 8 * 1024 * 1024;
/** LinkedIn takes up to 9 images on one post. */
export const MAX_POST_IMAGES = 9;

export const POST_IMAGE_TYPES = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
} as const;
export type PostImageType = keyof typeof POST_IMAGE_TYPES;

export const postImageBody = z
    .object({
        data_base64: z.string().min(16).max(Math.ceil((MAX_POST_IMAGE_BYTES * 4) / 3) + 16),
        content_type: z.enum(Object.keys(POST_IMAGE_TYPES) as [PostImageType, ...PostImageType[]]),
        filename: z.string().max(120).optional(),
    })
    .strict();

export class PostImageError extends Error {
    constructor(public code: string, message: string) {
        super(message);
    }
}

/** The image type its first bytes say it is, or null. */
export function sniffImageType(buf: Buffer): PostImageType | null {
    if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
    if (buf.length >= 6 && (buf.subarray(0, 6).toString("latin1") === "GIF87a" || buf.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
    if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
    return null;
}

/** Decodes and checks one image. Accepts a bare base64 string or a data: URL of the same type. */
export function decodePostImage(input: z.infer<typeof postImageBody>): { buffer: Buffer; contentType: PostImageType; fileId: string } {
    let b64 = input.data_base64.trim();
    const dataUrl = /^data:([a-z/+.-]+);base64,/i.exec(b64);
    if (dataUrl) {
        if (dataUrl[1].toLowerCase() !== input.content_type) throw new PostImageError("type_mismatch", "The data URL's type does not match content_type");
        b64 = b64.slice(dataUrl[0].length);
    }
    b64 = b64.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) throw new PostImageError("invalid_base64", "data_base64 is not valid base64");
    const buffer = Buffer.from(b64.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (buffer.length === 0) throw new PostImageError("empty", "The image is empty");
    if (buffer.length > MAX_POST_IMAGE_BYTES) throw new PostImageError("too_large", `An image can be at most ${MAX_POST_IMAGE_BYTES / (1024 * 1024)} MB`);
    const sniffed = sniffImageType(buffer);
    if (!sniffed) throw new PostImageError("unsupported_type", "Only PNG, JPEG, GIF and WebP images are accepted");
    if (sniffed !== input.content_type) throw new PostImageError("type_mismatch", `The bytes are ${sniffed}, not ${input.content_type}`);
    const base = String(input.filename ?? "image")
        .replace(/\.[A-Za-z0-9]{1,5}$/, "")
        .replace(/[^A-Za-z0-9_-]/g, "_")
        .slice(0, 60) || "image";
    // a random prefix, as the web app does: the id is the object key, so two uploads of "photo" must not collide
    return { buffer, contentType: sniffed, fileId: `${crypto.randomUUID()}-${base}.${POST_IMAGE_TYPES[sniffed]}` };
}
