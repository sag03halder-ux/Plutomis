/** Document size guidance: a soft warning where editing starts to get slow, and the hard cap the server enforces. */
export const DOC_WARN_BYTES = 500 * 1024;
export const DOC_MAX_BYTES = 2 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.max(0, Math.round(n))} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export type DocSizeLevel = "ok" | "large" | "near_limit";

/** Large from 500 KB, near the limit from 90 percent of the 2 MB cap. */
export function docSizeLevel(bytes: number): DocSizeLevel {
  if (bytes >= DOC_MAX_BYTES * 0.9) return "near_limit";
  if (bytes >= DOC_WARN_BYTES) return "large";
  return "ok";
}
