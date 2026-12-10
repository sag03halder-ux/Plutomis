/**
 * R2 fetch helper — downloads one object from Cloudflare R2 with a signed GET.
 *
 * The bucket is private: R2_PUBLIC_URL is the S3 API host, which answers an
 * unsigned GET with 400 InvalidArgument. Reading it unsigned is why scheduled
 * posts went out without their images. With credentials we always sign; the
 * plain URL is only tried when there are none.
 */
import { r2GetObject } from "./r2-sign.js";

export interface R2Config {
    publicUrl?: string;
    bucketName: string;
    accountId?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
}

export interface FetchedR2File {
    buffer: Buffer;
    contentType: string | null;
    filename: string;
}

function deriveFilenameFromKey(key: string): string {
    const last = key.split("/").filter(Boolean).pop() ?? "file";
    return last || "file";
}

function guessContentType(filename: string): string {
    const lower = filename.toLowerCase();
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".gif")) return "image/gif";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".mp4")) return "video/mp4";
    if (lower.endsWith(".mov")) return "video/quicktime";
    if (lower.endsWith(".pdf")) return "application/pdf";
    return "application/octet-stream";
}

/**
 * Fetch a file from R2 by its key. Returns the raw bytes plus a best-effort
 * content type (from the response Content-Type header, falling back to
 * extension-based guess).
 */
export async function fetchR2File(
    r2: R2Config | null | undefined,
    bucketId: string,
    fileId: string,
): Promise<FetchedR2File | null> {
    if (!r2?.bucketName) {
        return null;
    }
    const filename = deriveFilenameFromKey(fileId);
    let res: Response;
    if (r2.accountId && r2.accessKeyId && r2.secretAccessKey) {
        res = await r2GetObject({ accountId: r2.accountId, accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, bucketName: r2.bucketName }, `${bucketId}/${fileId}`);
    }
    else if (r2.publicUrl) {
        res = await fetch(`${r2.publicUrl.replace(/\/$/, "")}/${r2.bucketName}/${bucketId}/${fileId}`);
    }
    else {
        return null;
    }
    if (!res.ok) {
        return null;
    }
    const arrayBuffer = await res.arrayBuffer();
    const headerType = res.headers.get("content-type");
    const contentType = headerType && headerType !== "application/octet-stream"
        ? headerType
        : guessContentType(filename);
    return {
        buffer: Buffer.from(arrayBuffer),
        contentType,
        filename,
    };
}
