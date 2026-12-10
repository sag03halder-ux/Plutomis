import fp from "fastify-plugin";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";

/** Below this the saving is not worth the CPU and the extra bytes of headers. */
const MIN_BYTES = 1024;
/** Above this a synchronous compression would stall the event loop for too long: send it as is. */
const MAX_BYTES = 2 * 1024 * 1024;
const COMPRESSIBLE = /^(application\/(json|javascript)|text\/)/i;

/**
 * Compress API responses. Nothing was compressed: Caddy had no `encode` and the API did not do it, so a page of 50 leads
 * went over the wire as 200-330 KB of raw JSON, to customers an ocean away from the server. JSON like this shrinks ~10x.
 *
 * The hook is deliberately SYNCHRONOUS (callback style, sync zlib). An async onSend hook finishes after the route handler
 * has returned, and many handlers in this codebase call `reply.send()` without returning it: Fastify then sends the reply a
 * second time and the process crashes with ERR_HTTP_HEADERS_SENT. Compressing a page of leads takes a few milliseconds.
 *
 * Only plain string/Buffer bodies are touched (streams, already-encoded and tiny responses pass through).
 */
export function pickEncoding(acceptEncoding: unknown): "br" | "gzip" | null {
    const header = String(acceptEncoding ?? "").toLowerCase();
    if (/\bbr\b/.test(header)) return "br";
    if (/\bgzip\b/.test(header)) return "gzip";
    return null;
}

export default fp(async (fastify) => {
    fastify.addHook("onSend", (request, reply, payload, done) => {
        try {
            if (request.method === "HEAD" || reply.statusCode < 200 || reply.statusCode === 204 || reply.statusCode === 304) return done(null, payload);
            if (reply.getHeader("content-encoding")) return done(null, payload);
            const type = String(reply.getHeader("content-type") ?? "");
            if (!COMPRESSIBLE.test(type)) return done(null, payload);
            if (typeof payload !== "string" && !Buffer.isBuffer(payload)) return done(null, payload);
            const size = typeof payload === "string" ? Buffer.byteLength(payload) : payload.length;
            if (size < MIN_BYTES || size > MAX_BYTES) return done(null, payload);
            reply.header("vary", "Accept-Encoding");
            const encoding = pickEncoding(request.headers["accept-encoding"]);
            if (!encoding) return done(null, payload);
            const body = typeof payload === "string" ? Buffer.from(payload) : payload;
            // brotli quality 4: close to gzip's speed with a better ratio (the default of 11 is far too slow per request)
            const compressed = encoding === "br"
                ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
                : gzipSync(body, { level: 6 });
            reply.header("content-encoding", encoding);
            reply.removeHeader("content-length");
            done(null, compressed);
        }
        catch (err) {
            // never fail a response because it could not be compressed
            done(null, payload);
        }
    });
});
