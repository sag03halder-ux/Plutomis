/**
 * Cloudflare R2 (S3 compatible) with hand-written AWS SigV4, no S3 SDK.
 *
 * Used by the Files service. The older /storage and SOP code keep their own copies of the PUT, GET and DELETE
 * signing; this module adds what they lack: a presigned GET (query string signature, short expiry) so a browser can
 * fetch a private object without the bucket being public.
 *
 * Objects live at `<R2_BUCKET_NAME>/<key>` on `<account>.r2.cloudflarestorage.com`.
 */
import crypto from "node:crypto";

export type R2Config = {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucketName: string;
    publicUrl?: string;
};

/**
 * Plutomis Community: any S3-compatible storage. Set S3_ENDPOINT (for example http://minio:9000 or
 * https://s3.eu-west-1.amazonaws.com) and S3_REGION; with no S3_ENDPOINT, Cloudflare R2 at <R2_ACCOUNT_ID>.r2.cloudflarestorage.com is used.
 */
export function storageHost(accountId: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
    const endpoint = (env.S3_ENDPOINT ?? "").trim();
    if (endpoint) return new URL(endpoint).host;
    return `${accountId}.r2.cloudflarestorage.com`;
}
export function storageProtocol(env: NodeJS.ProcessEnv = process.env): string {
    const endpoint = (env.S3_ENDPOINT ?? "").trim();
    return endpoint ? new URL(endpoint).protocol.replace(":", "") : "https";
}
export function storageRegion(env: NodeJS.ProcessEnv = process.env): string {
    return (env.S3_REGION ?? "").trim() || "auto";
}

export const EMPTY_SHA256 = crypto.createHash("sha256").update("").digest("hex");
const sha256Hex = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as SigV4 wants it ("/" is kept when encoding a path). */
export function awsEncode(value: string, keepSlash = false): string {
    const out = encodeURIComponent(value).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    return keepSlash ? out.replace(/%2F/g, "/") : out;
}

/** "20130524T000000Z" */
export function amzDateOf(date: Date): string {
    return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function signingKey(secret: string, day: string, region: string, service: string): Buffer {
    return hmac(hmac(hmac(hmac("AWS4" + secret, day), region), service), "aws4_request");
}

export type SigningOptions = { region?: string; service?: string; host?: string };

function hostOf(r2: R2Config, opts: SigningOptions) {
    return opts.host ?? storageHost(r2.accountId);
}

/** The URL path for an object key: `/<bucket>/<key>`, each segment encoded. */
export function objectPath(r2: Pick<R2Config, "bucketName">, key: string): string {
    return "/" + awsEncode(r2.bucketName) + "/" + awsEncode(key, true);
}

/** Presigned GET for an explicit host and path (no clamping; presignGetUrl is the one the app uses). */
export function presignGetRaw(
    creds: { accessKeyId: string; secretAccessKey: string },
    target: { host: string; path: string },
    expires: number,
    options: { now?: Date; contentDisposition?: string; contentType?: string; region?: string; service?: string } = {},
): { url: string; expiresAt: Date } {
    const region = options.region ?? storageRegion();
    const service = options.service ?? "s3";
    const now = options.now ?? new Date();
    const amzDate = amzDateOf(now);
    const day = amzDate.slice(0, 8);
    const scope = `${day}/${region}/${service}/aws4_request`;

    const params: Record<string, string> = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": `${creds.accessKeyId}/${scope}`,
        "X-Amz-Date": amzDate,
        "X-Amz-Expires": String(expires),
        "X-Amz-SignedHeaders": "host",
    };
    if (options.contentDisposition) params["response-content-disposition"] = options.contentDisposition;
    if (options.contentType) params["response-content-type"] = options.contentType;

    const canonicalQuery = Object.keys(params)
        .sort()
        .map((k) => `${awsEncode(k)}=${awsEncode(params[k]!)}`)
        .join("&");
    const canonicalRequest = ["GET", target.path, canonicalQuery, `host:${target.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const signature = crypto.createHmac("sha256", signingKey(creds.secretAccessKey, day, region, service)).update(stringToSign).digest("hex");
    return {
        url: `${storageProtocol()}://${target.host}${target.path}?${canonicalQuery}&X-Amz-Signature=${signature}`,
        expiresAt: new Date(now.getTime() + expires * 1000),
    };
}

/**
 * Presigned GET of one object. `expiresSeconds` is clamped to 1..3600: we never want a long-lived link to a private
 * file. `contentDisposition` / `contentType` become `response-content-*` so the browser shows or saves the file under
 * its own name.
 */
export function presignGetUrl(
    r2: R2Config,
    key: string,
    expiresSeconds: number,
    options: { now?: Date; contentDisposition?: string; contentType?: string } & SigningOptions = {},
): { url: string; expiresAt: Date } {
    const expires = Math.min(3600, Math.max(1, Math.floor(expiresSeconds)));
    return presignGetRaw(r2, { host: hostOf(r2, options), path: objectPath(r2, key) }, expires, options);
}

/** Header-signed request for PUT, GET and DELETE of one object. */
export function signObjectRequest(
    r2: R2Config,
    method: "GET" | "PUT" | "DELETE",
    key: string,
    options: { body?: Buffer; contentType?: string; now?: Date } & SigningOptions = {},
): { url: string; headers: Record<string, string> } {
    const region = options.region ?? storageRegion();
    const service = options.service ?? "s3";
    const host = hostOf(r2, options);
    const amzDate = amzDateOf(options.now ?? new Date());
    const day = amzDate.slice(0, 8);
    const scope = `${day}/${region}/${service}/aws4_request`;
    const path = objectPath(r2, key);
    const payloadHash = options.body ? sha256Hex(options.body) : EMPTY_SHA256;

    const signed: Record<string, string> = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
    if (method === "PUT" && options.contentType) signed["content-type"] = options.contentType;
    const names = Object.keys(signed).sort();
    const canonicalHeaders = names.map((n) => `${n}:${signed[n]}\n`).join("");
    const signedHeaders = names.join(";");
    const canonicalRequest = [method, path, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const signature = crypto.createHmac("sha256", signingKey(r2.secretAccessKey, day, region, service)).update(stringToSign).digest("hex");

    const headers: Record<string, string> = {
        Authorization: `AWS4-HMAC-SHA256 Credential=${r2.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
    };
    if (method === "PUT") {
        if (options.contentType) headers["Content-Type"] = options.contentType;
        headers["Content-Length"] = String(options.body?.length ?? 0);
    }
    return { url: `${storageProtocol()}://${host}${path}`, headers };
}

export async function r2PutObject(r2: R2Config, key: string, body: Buffer, contentType: string): Promise<void> {
    const { url, headers } = signObjectRequest(r2, "PUT", key, { body, contentType });
    const res = await fetch(url, { method: "PUT", headers, body: new Uint8Array(body) });
    if (!res.ok) throw new Error(`File storage upload failed (${res.status})`);
}

export async function r2GetObject(r2: R2Config, key: string): Promise<Response> {
    const { url, headers } = signObjectRequest(r2, "GET", key);
    return fetch(url, { method: "GET", headers });
}

export async function r2GetObjectBuffer(r2: R2Config, key: string): Promise<Buffer> {
    const res = await r2GetObject(r2, key);
    if (!res.ok) throw new Error(`File storage download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
}

/** True when the object is gone afterwards (a 404 counts: deleting twice is fine). */
export async function r2DeleteObject(r2: R2Config, key: string): Promise<boolean> {
    const { url, headers } = signObjectRequest(r2, "DELETE", key);
    const res = await fetch(url, { method: "DELETE", headers });
    return res.ok || res.status === 404;
}
