import crypto from "crypto";
import { storageHost, storageProtocol, storageRegion } from "./r2-sign.js";

export interface R2Config {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucketName: string;
    publicUrl?: string;
}

/**
 * Signs an S3 PUT of one object for Cloudflare R2 (SigV4, region "auto"). R2 has a flat namespace: the key is always
 * `<bucketName>/<bucketId>/<fileId>`, never just `<bucketId>/<fileId>` (that would read as a missing bucket).
 */
export function r2Upload(r2: R2Config, bucketId: string, fileId: string, fileBuffer: Buffer, contentType: string) {
    const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    // Format: YYYYMMDDTHHMMSSZ — slice directly, don't re-format after strip
    const amzDate = date.slice(0, 8) + "T" + date.slice(9, 17);
    const key = `${r2.bucketName}/${bucketId}/${fileId}`;
    const host = storageHost(r2.accountId);
    const url = `${storageProtocol()}://${host}/${key}`;
    const payloadHash = crypto.createHash("sha256").update(fileBuffer).digest("hex");
    const canonicalRequest = `PUT\n/${key}\n\ncontent-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n\ncontent-type;host;x-amz-content-sha256;x-amz-date\n${payloadHash}`;
    const credentialScope = `${amzDate.slice(0, 8)}/${storageRegion()}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
    const kSecret = Buffer.from("AWS4" + r2.secretAccessKey, "utf8");
    const kDate = crypto.createHmac("sha256", kSecret).update(amzDate.slice(0, 8)).digest();
    const kRegion = crypto.createHmac("sha256", kDate).update(storageRegion()).digest();
    const kService = crypto.createHmac("sha256", kRegion).update("s3").digest();
    const kSigning = crypto.createHmac("sha256", kService).update("aws4_request").digest();
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
    const authHeader = `AWS4-HMAC-SHA256 Credential=${r2.accessKeyId}/${credentialScope}, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=${signature}`;
    return { url, authHeader, amzDate, payloadHash };
}

/** PUTs one object to R2. Resolves when R2 accepted it; throws with R2's status otherwise. */
export async function putR2Object(r2: R2Config, bucketId: string, fileId: string, fileBuffer: Buffer, contentType: string, fetchImpl: typeof fetch = fetch): Promise<void> {
    const { url, authHeader, amzDate, payloadHash } = r2Upload(r2, bucketId, fileId, fileBuffer, contentType);
    const response = await fetchImpl(url, {
        method: "PUT",
        headers: {
            Authorization: authHeader,
            "Content-Type": contentType,
            "x-amz-content-sha256": payloadHash,
            "x-amz-date": amzDate,
            "Content-Length": String(fileBuffer.length),
        },
        body: new Uint8Array(fileBuffer),
    });
    if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw Object.assign(new Error(`File storage upload failed (${response.status})`), { status: response.status, body: text.slice(0, 300) });
    }
}
