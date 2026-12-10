import type { SearchGroup, SearchResult } from "@/lib/api/files-api";

/** The group the command menu shows for people: CRM people and leads that have no person, together. */
export const PEOPLE_GROUP = "people";
const PEOPLE_TYPES = new Set(["person", "lead"]);
const PEOPLE_LIMIT = 6;

/**
 * True when the text could be a person's name or a job title: one to four words made of letters (accents, apostrophes,
 * hyphens and dots allowed). Digits, "@", slashes and colons mean an email, address or code, which is not a name.
 */
export function looksLikeName(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  const words = q.split(/\s+/);
  if (words.length > 4) return false;
  return words.every((w) => w.length <= 30 && /^[\p{L}][\p{L}\p{M}'’.-]*$/u.test(w));
}

/** "in 2 campaigns" for a person who is in more than one campaign; nothing for the rest. */
export function personNote(result: SearchResult): string | null {
  if (result.type !== "person") return null;
  const n = result.meta?.campaigns ?? 0;
  return n > 1 ? `in ${n} campaigns` : null;
}

/**
 * Groups as the command menu lists them: people and leads merged into one "People" group (best match first, the server
 * already left out leads that have a person), placed first when the query looks like a name and after the other groups
 * when it does not (an email, a link, a code).
 */
export function groupsForMenu(groups: SearchGroup[], query: string): SearchGroup[] {
  const people = groups.filter((g) => PEOPLE_TYPES.has(g.type));
  const rest = groups.filter((g) => !PEOPLE_TYPES.has(g.type));
  if (people.length === 0) return rest;
  const results = people
    .flatMap((g) => g.results)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => b.r.score - a.r.score || a.i - b.i)
    .slice(0, PEOPLE_LIMIT)
    .map(({ r }) => r);
  const merged: SearchGroup = { type: PEOPLE_GROUP, label: "People", total: people.reduce((n, g) => n + g.total, 0), results };
  return looksLikeName(query) ? [merged, ...rest] : [...rest, merged];
}
