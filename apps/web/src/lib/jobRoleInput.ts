/** Small rules for the job keywords field: which part of the text is being typed, and how a picked role name goes in. */

export const MAX_JOB_KEYWORDS = 5;
export const MIN_SEARCH_LENGTH = 2;

/** The comma separated entries of the field, trimmed, without empty ones. */
export function keywordList(value: string): string[] {
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

/** The entry being typed: what follows the last comma, without leading spaces (the whole text when there is no comma). */
export function currentSegment(value: string): string {
  const i = value.lastIndexOf(",");
  return (i < 0 ? value : value.slice(i + 1)).replace(/^\s+/, "");
}

/** The text with the entry being typed replaced by a picked role, and ", " after it while there is room for another keyword. */
export function applySuggestion(value: string, title: string): string {
  const i = value.lastIndexOf(",");
  const head = i < 0 ? "" : `${value.slice(0, i + 1)} `;
  const next = `${head}${title}`;
  return keywordList(next).length < MAX_JOB_KEYWORDS ? `${next}, ` : next;
}

/** True when the entry being typed is long enough to look up. */
export function shouldSearch(value: string): boolean {
  return currentSegment(value).trim().length >= MIN_SEARCH_LENGTH;
}
