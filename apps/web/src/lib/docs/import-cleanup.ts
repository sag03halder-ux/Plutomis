/**
 * Wording and limits for the AI tidy step of the SOP import. The server tidies a long document in parts (see
 * appwrite-functions/api-server/src/services/docs-brain/import/import.service.ts) and accepts as much text as an import does.
 */

/** The most text the AI tidy works on: the same cap as an import (MAX_MARKDOWN_CHARS on the server). */
export const CLEANUP_MAX_CHARS = 150_000;
/** Above about one part the server needs several model calls, so it takes longer. */
export const CLEANUP_LONG_CHARS = 12_000;

export type CleanupState = { overMax: boolean; long: boolean };

export function cleanupState(markdown: string): CleanupState {
  const n = markdown.trim().length;
  return { overMax: n > CLEANUP_MAX_CHARS, long: n > CLEANUP_LONG_CHARS };
}

export const cleanupOverMaxMessage = `This text is longer than ${CLEANUP_MAX_CHARS.toLocaleString("en-US")} characters, the most the AI tidy can work on. Edit it by hand, or import it in two parts.`;

export function cleanupProgressMessage(long: boolean): string {
  return long ? "Tidying a long document in parts. This can take a minute, please keep this window open." : "Tidying the structure...";
}

/** "2 of 9 parts were left as they were." or null when every part was tidied. */
export function cleanupPartsSummary(r: { pieces_total?: number; pieces_rejected?: number }): string | null {
  const total = r.pieces_total ?? 1;
  const rejected = r.pieces_rejected ?? 0;
  if (total <= 1 || rejected === 0) return null;
  return `${rejected} of ${total} parts ${rejected === 1 ? "was" : "were"} left as ${rejected === 1 ? "it was" : "they were"}.`;
}
