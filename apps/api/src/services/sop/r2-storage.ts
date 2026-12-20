import crypto from "crypto";
import { storageHost, storageProtocol, storageRegion } from "../../lib/r2-sign.js";
function signR2Request(r2, method, key, contentType) {
    const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    // Format: YYYYMMDDTHHMMSSZ — slice directly, don't re-format after strip
    const amzDate = date.slice(0, 8) + "T" + date.slice(9, 17);
    const host = storageHost(r2.accountId);
    const url = `${storageProtocol()}://${host}/${key}`;
    const payloadHash = crypto.createHash("sha256").update("").digest("hex");
    const signedHeaders = method === "GET"
        ? `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}`
        : contentType
            ? `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}`
            : `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}`;
    const headerList = method === "GET"
        ? "host;x-amz-content-sha256;x-amz-date"
        : contentType
            ? "content-type;host;x-amz-content-sha256;x-amz-date"
            : "host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = `${method}\n/${key}\n\n${signedHeaders}\n\n${headerList}\n${payloadHash}`;
    const credentialScope = `${amzDate.slice(0, 8)}/${storageRegion()}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
    const kSecret = Buffer.from("AWS4" + r2.secretAccessKey, "utf8");
    const kDate = crypto.createHmac("sha256", kSecret).update(amzDate.slice(0, 8)).digest();
    const kRegion = crypto.createHmac("sha256", kDate).update(storageRegion()).digest();
    const kService = crypto.createHmac("sha256", kRegion).update("s3").digest();
    const kSigning = crypto.createHmac("sha256", kService).update("aws4_request").digest();
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
    const authHeader = `AWS4-HMAC-SHA256 Credential=${r2.accessKeyId}/${credentialScope}, SignedHeaders=${headerList}, Signature=${signature}`;
    const headers = {
        Authorization: authHeader,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
    };
    if (contentType)
        headers["Content-Type"] = contentType;
    return { url, headers };
}
export function objectKey(bucketId, fileId) {
    return `${bucketId}/${fileId}`;
}
export async function downloadR2Object(r2, bucketId, fileId) {
    if (r2.publicUrl) {
        const publicRes = await fetch(`${r2.publicUrl}/${r2.bucketName}/${bucketId}/${fileId}`);
        if (publicRes.ok) {
            return Buffer.from(await publicRes.arrayBuffer());
        }
    }
    const key = `${r2.bucketName}/${bucketId}/${fileId}`;
    const { url, headers } = signR2Request(r2, "GET", key);
    const response = await fetch(url, { method: "GET", headers });
    if (!response.ok) {
        const text = await response.text();
        throw Object.assign(new Error(`File storage download failed (${response.status}).`), { detail: text.slice(0, 2000) });
    }
    return Buffer.from(await response.arrayBuffer());
}
export async function deleteR2Object(r2, bucketId, fileId) {
    const key = `${r2.bucketName}/${bucketId}/${fileId}`;
    const { url, headers } = signR2Request(r2, "DELETE", key);
    const response = await fetch(url, { method: "DELETE", headers });
    return response.ok || response.status === 404;
}
