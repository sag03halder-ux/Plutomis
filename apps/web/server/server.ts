/**
 * Custom Node.js server for sitev2 production.
 *
 * Replaces nginx in the sitev2 Docker container. Serves:
 *   - Static files from public/ (built by vite build)
 *   - /api/* proxied to api-server (preserves Host header)
 *   - HTML responses with brand injection (via brand-html.ts)
 */

import Fastify from "fastify";
import fastifyHttpProxy from "@fastify/http-proxy";
import path from "path";
import { promises as fs } from "fs";
import { fileURLToPath } from "url";
import { injectBrandIntoHtml, injectPageMeta } from "../src/lib/brand-html.js";
import { fetchBrandForHost } from "../src/lib/brand-fetch.js";
import { MIME_TYPES, STATIC_EXTENSIONS, resolveStaticPath } from "./static-path.js";
import { compressBody, isCompressibleType, pickEncoding } from "./compress.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = process.env.STATIC_DIR || path.resolve(__dirname, "..", "public");
const PORT = parseInt(process.env.PORT || "3000", 10);
const API_TARGET = process.env.API_TARGET || "http://api-server:4000";
const HOST = process.env.HOST || "0.0.0.0";

const fastify = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || "info",
  },
  trustProxy: true,
});

await fastify.register(fastifyHttpProxy, {
  upstream: API_TARGET,
  prefix: "/api",
  rewritePrefix: "/api",
});


fastify.get<{ Params: { "*": string } }>(
  "/*",
  async (request, reply) => {
    const urlPath = (request.params as { "*": string })["*"] || "";
    const staticMatch = urlPath.match(STATIC_EXTENSIONS);

    if (staticMatch) {
      const filePath = resolveStaticPath(DIST_DIR, urlPath);
      if (!filePath) {
        return reply.code(404).send("Not found");
      }
      try {
        const fileStats = await fs.stat(filePath);
        if (fileStats.isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const contentType = MIME_TYPES[ext] || "application/octet-stream";
          const fileBuffer = await fs.readFile(filePath);
          // Hashed build files (/assets/index-AbC123.js) never change under the same name: cache them for a year.
          // They were cached for an hour, so every hour (and on every reload) the 3 MB bundle was fetched again.
          const immutable = urlPath.startsWith("assets/");
          reply
            .header("content-type", contentType)
            .header("cache-control", immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600")
            .header("vary", "Accept-Encoding");
          const encoding = isCompressibleType(contentType) && fileBuffer.length > 1024 ? pickEncoding(request.headers["accept-encoding"]) : null;
          if (encoding) {
            const compressed = await compressBody(fileBuffer, encoding, { cacheKey: `${filePath}:${fileStats.mtimeMs}`, quality: 9 });
            reply.header("content-encoding", encoding).send(compressed);
          } else {
            reply.send(fileBuffer);
          }
          return;
        }
      } catch {
        // not on disk: handled below
      }
      // A missing asset is a 404, not the app's HTML: a tab left open across a deploy asked for the old hashed
      // /assets/*.js and got HTML with a 200, which the browser rejects as a MIME error (blank page).
      return reply.code(404).send("Not found");
    }

    const host = (request.headers.host || "").toLowerCase().split(":")[0];
    const cookieHeader = request.headers.cookie;
    const brand = await fetchBrandForHost(host, API_TARGET, cookieHeader);

    let html: string;
    try {
      html = await fs.readFile(path.join(DIST_DIR, "index.html"), "utf8");
    } catch (err) {
      request.log.error({ err }, "failed to read index.html");
      return reply.code(500).send("Internal Server Error");
    }

    // the partner pages are Plutomis's own: their title and description replace the brand's (lib/public-page-meta.ts)
    const rewritten = injectPageMeta(injectBrandIntoHtml(html, brand), urlPath);
    reply
      .header("content-type", "text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .header("vary", "Accept-Encoding");
    const htmlEncoding = pickEncoding(request.headers["accept-encoding"]);
    if (htmlEncoding) {
      reply.header("content-encoding", htmlEncoding).send(await compressBody(rewritten, htmlEncoding));
    } else {
      reply.send(rewritten);
    }
  }
);

fastify.setNotFoundHandler((request, reply) => {
  if (request.method !== "GET") {
    return reply.code(405).send("Method Not Allowed");
  }
  return reply.code(404).send("Not Found");
});

const start = async () => {
  try {
    await fastify.listen({ port: PORT, host: HOST });
    fastify.log.info(`sitev2 listening on :${PORT}`);
    fastify.log.info(`  static: ${DIST_DIR}`);
    fastify.log.info(`  api:    ${API_TARGET}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();

const shutdown = async (signal: string) => {
  fastify.log.info(`Received ${signal}, shutting down gracefully...`);
  try {
    await fastify.close();
    process.exit(0);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
