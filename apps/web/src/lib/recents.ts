/** Recently visited pages and records for the command menu. Per workspace, in this browser, newest first. */

export interface Recent {
  url: string;
  title: string;
}

export const MAX_RECENTS = 6;
export const recentsKey = (workspaceId: string | null | undefined) => `gp_recents_${workspaceId ?? "none"}`;

const isAppPath = (url: unknown): url is string => typeof url === "string" && url.startsWith("/") && !url.startsWith("//");

export function parseRecents(raw: string | null): Recent[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((r): r is Recent => !!r && isAppPath(r.url) && typeof r.title === "string" && r.title.length > 0).slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

/** Puts a visit first, removing an older visit to the same path; sign in and developer pages are never recorded. */
export function pushRecent(list: Recent[], visit: Recent): Recent[] {
  if (!isAppPath(visit.url) || !visit.title.trim()) return list;
  if (visit.url.startsWith("/auth") || visit.url.startsWith("/dev/")) return list;
  return [{ url: visit.url, title: visit.title.trim() }, ...list.filter((r) => r.url !== visit.url)].slice(0, MAX_RECENTS);
}
