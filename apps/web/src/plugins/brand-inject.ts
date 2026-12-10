/**
 * Vite plugin: brand HTML injection for dev server.
 *
 * Intercepts HTML responses from the Vite dev server, fetches the brand
 * for the request's Host header, and rewrites the HTML to include the
 * org's title, favicon, and CSS variables.
 */
import type { Plugin, ViteDevServer } from "vite";
import { injectBrandIntoHtml } from "../lib/brand-html";
import { fetchBrandForHost } from "../lib/brand-fetch";

const HTML_PATH_RE = /\.html?$/;

export function brandInjectPlugin(): Plugin {
  return {
    name: "plutomis:brand-inject",
    apply: "serve",

    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !HTML_PATH_RE.test(req.url)) {
          return next();
        }

        const chunks: Buffer[] = [];
        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);

        res.write = function (chunk: any, ..._args: any[]): boolean {
          if (chunk) chunks.push(Buffer.from(chunk));
          return true;
        };

        res.end = function (chunk: any, ..._args: any[]): any {
          if (chunk) chunks.push(Buffer.from(chunk));

          const contentType = res.getHeader("content-type") || "";
          if (!String(contentType).includes("text/html")) {
            for (const c of chunks) originalWrite(c);
            return originalEnd();
          }

          const host = (req.headers.host || "").toString().toLowerCase().split(":")[0];
          const html = Buffer.concat(chunks).toString("utf8");

          fetchBrandForHost(host)
            .then((brand) => {
              const rewritten = injectBrandIntoHtml(html, brand);
              res.setHeader("content-length", Buffer.byteLength(rewritten));
              res.setHeader("cache-control", "no-store");
              originalEnd(rewritten);
            })
            .catch(() => {
              originalEnd(html);
            });

          return res;
        };

        next();
      });
    },
  };
}
