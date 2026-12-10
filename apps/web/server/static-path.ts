import path from "node:path";

/**
 * Resolve a request path to a file under `distDir`, or null if it would land anywhere else.
 *
 * The route used `path.join(DIST_DIR, urlPath)` directly, so a decoded `..%2f..%2fpackage.json` resolved
 * outside the build folder and the server read it (any .js / .json / .map / .txt / .xml file in the container).
 */
export function resolveStaticPath(distDir: string, urlPath: string): string | null {
  if (urlPath.includes("\0")) return null;
  const root = path.resolve(distDir);
  // Treat the request as relative to the root even if it starts with "/".
  const resolved = path.resolve(root, "." + path.sep + urlPath);
  return resolved === root || resolved.startsWith(root + path.sep) ? resolved : null;
}

/**
 * File types the web server hands out from the build folder. Anything else under a path falls through to the app's index page, so a downloadable
 * file type (the meeting-notes extension is a .zip) must be listed here or its link downloads the app's HTML instead.
 */
export const STATIC_EXTENSIONS = /\.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot|map|json|webp|txt|xml|webmanifest|zip)$/i;

export const MIME_TYPES: Record<string, string> = {
  ".js": "application/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".map": "application/json",
  ".json": "application/json",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".webmanifest": "application/manifest+json",
  ".zip": "application/zip",
};
