import { describe, expect, it } from "vitest";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { compressBody, isCompressibleType, pickEncoding } from "./compress";

describe("pickEncoding / isCompressibleType", () => {
  it("prefers br then gzip", () => {
    expect(pickEncoding("gzip, deflate, br")).toBe("br");
    expect(pickEncoding("gzip")).toBe("gzip");
    expect(pickEncoding("identity")).toBeNull();
  });
  it("compresses text-like types only", () => {
    for (const t of ["application/javascript", "text/css", "text/html; charset=utf-8", "application/json", "image/svg+xml"]) expect(isCompressibleType(t)).toBe(true);
    for (const t of ["image/png", "font/woff2", "image/jpeg", "application/octet-stream"]) expect(isCompressibleType(t)).toBe(false);
  });
});

describe("compressBody", () => {
  const js = "export const answer = () => 42;\n".repeat(5000);
  it("round-trips with brotli and gzip and is much smaller", async () => {
    const br = await compressBody(js, "br");
    const gz = await compressBody(js, "gzip");
    expect(brotliDecompressSync(br).toString()).toBe(js);
    expect(gunzipSync(gz).toString()).toBe(js);
    expect(br.length).toBeLessThan(js.length / 20);
  });
  it("reuses the compressed copy for the same cache key (static files are compressed once)", async () => {
    const a = await compressBody(js, "br", { cacheKey: "file:1" });
    const b = await compressBody(js + "changed", "br", { cacheKey: "file:1" });
    expect(b).toBe(a);
    const c = await compressBody(js, "br", { cacheKey: "file:2" });
    expect(c).not.toBe(a);
  });
});
