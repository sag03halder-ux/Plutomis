import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { promisify } from "node:util";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

export type Encoding = "br" | "gzip";

export function pickEncoding(acceptEncoding: unknown): Encoding | null {
  const header = String(acceptEncoding ?? "").toLowerCase();
  if (/\bbr\b/.test(header)) return "br";
  if (/\bgzip\b/.test(header)) return "gzip";
  return null;
}

/** Types worth compressing: text-like. Images, fonts (woff/woff2) and the like are already compressed. */
export function isCompressibleType(contentType: string): boolean {
  return /^(text\/|application\/(javascript|json|xml|manifest\+json)|image\/svg\+xml)/i.test(contentType);
}

const cache = new Map<string, Buffer>();
const CACHE_MAX_ENTRIES = 64;

/**
 * Compress a response body. The 3.1 MB JS bundle and the HTML went out raw; compressed it is a fraction of that, which is
 * most of the first-load time for customers far from the server. Static files are compressed once and kept (keyed by the
 * file and its modification time); the HTML changes per request, so it uses a cheaper brotli quality.
 */
export async function compressBody(
  body: Buffer | string,
  encoding: Encoding,
  opts: { cacheKey?: string; quality?: number } = {},
): Promise<Buffer> {
  const key = opts.cacheKey ? `${opts.cacheKey}:${encoding}` : null;
  if (key && cache.has(key)) return cache.get(key)!;
  const input = typeof body === "string" ? Buffer.from(body) : body;
  const out =
    encoding === "br"
      ? await brotliAsync(input, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: opts.quality ?? 5 } })
      : await gzipAsync(input, { level: 6 });
  if (key) {
    if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
    cache.set(key, out);
  }
  return out;
}
