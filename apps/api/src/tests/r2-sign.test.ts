/**
 * SigV4 for R2: the presigned GET is checked against the AWS documentation's published example, so a typo in the
 * canonical request or the key derivation shows up as a different signature.
 */
import { describe, expect, it } from "vitest";
import { awsEncode, objectPath, presignGetRaw, presignGetUrl, signObjectRequest } from "../lib/r2-sign.js";

const R2 = { accountId: "acct", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", bucketName: "bkt" };

describe("presigned GET", () => {
    it("matches the AWS documentation example (GET /test.txt, 86400 s, us-east-1)", () => {
        const { url } = presignGetRaw(R2, { host: "examplebucket.s3.amazonaws.com", path: "/test.txt" }, 86400, { now: new Date("2013-05-24T00:00:00Z"), region: "us-east-1" });
        expect(url).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
        expect(url).toContain("X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request");
    });

    it("points at the account host with the bucket in the path and signs only the host header", () => {
        const { url } = presignGetUrl(R2, "ws/w1/abc", 300, { now: new Date("2026-01-01T00:00:00Z") });
        expect(url.startsWith("https://acct.r2.cloudflarestorage.com/bkt/ws/w1/abc?")).toBe(true);
        expect(url).toContain("X-Amz-SignedHeaders=host");
        expect(url).toContain("X-Amz-Expires=300");
    });

    it("expires: the link carries its expiry and is clamped to one hour", () => {
        const now = new Date("2026-01-01T00:00:00Z");
        const short = presignGetUrl(R2, "ws/w1/abc", 300, { now });
        expect(short.expiresAt.toISOString()).toBe("2026-01-01T00:05:00.000Z");
        const long = presignGetUrl(R2, "ws/w1/abc", 7 * 24 * 3600, { now });
        expect(long.url).toContain("X-Amz-Expires=3600");
        expect(long.expiresAt.toISOString()).toBe("2026-01-01T01:00:00.000Z");
        const zero = presignGetUrl(R2, "ws/w1/abc", 0, { now });
        expect(zero.url).toContain("X-Amz-Expires=1");
    });

    it("a different key or time gives a different signature (the signature covers both)", () => {
        const sig = (key: string, t: string) => /X-Amz-Signature=([0-9a-f]+)/.exec(presignGetUrl(R2, key, 300, { now: new Date(t) }).url)![1];
        expect(sig("ws/w1/a", "2026-01-01T00:00:00Z")).not.toBe(sig("ws/w1/b", "2026-01-01T00:00:00Z"));
        expect(sig("ws/w1/a", "2026-01-01T00:00:00Z")).not.toBe(sig("ws/w1/a", "2026-01-01T00:00:01Z"));
    });

    it("carries the download name as response-content-disposition", () => {
        const { url } = presignGetUrl(R2, "ws/w1/a", 300, { contentDisposition: 'attachment; filename="a b.pdf"' });
        expect(url).toContain("response-content-disposition=attachment%3B%20filename%3D%22a%20b.pdf%22");
    });
});

describe("object requests", () => {
    it("encodes the key path and signs a PUT with its payload hash", () => {
        expect(objectPath(R2, "ws/w 1/a+b")).toBe("/bkt/ws/w%201/a%2Bb");
        const { url, headers } = signObjectRequest(R2, "PUT", "ws/w1/a", { body: Buffer.from("hello"), contentType: "text/plain", now: new Date("2026-01-01T00:00:00Z") });
        expect(url).toBe("https://acct.r2.cloudflarestorage.com/bkt/ws/w1/a");
        expect(headers["x-amz-content-sha256"]).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
        expect(headers.Authorization).toContain("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date");
    });
    it("awsEncode escapes what encodeURIComponent leaves", () => {
        expect(awsEncode("a(b)*!'")).toBe("a%28b%29%2A%21%27");
    });
});
