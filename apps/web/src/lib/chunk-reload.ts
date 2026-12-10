/**
 * After a deploy the old JavaScript files are gone, so a tab that was opened before it fails the next time it loads a page
 * ("Failed to fetch dynamically imported module .../CampaignBotTab-xxxx.js"). The fix is to load the new version: reload once,
 * and never in a loop (at most once a minute).
 */
const KEY = "gp:chunk-reload-at";
const WINDOW_MS = 60_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = typeof err === "string" ? err : (err as { message?: string } | null)?.message ?? "";
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk [\w-]+ failed/i.test(msg);
}

/** Reloads the page unless it already did so in the last minute. Returns true when it reloaded. */
export function reloadOnceForNewVersion(
  now: number = Date.now(),
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage(),
  reload: () => void = () => window.location.reload(),
): boolean {
  try {
    const last = Number(storage?.getItem(KEY) ?? 0);
    if (last && now - last < WINDOW_MS) return false;
    storage?.setItem(KEY, String(now));
  } catch {
    // no storage (private mode): reloading once per page load is still safe because the new page loads the new files
  }
  reload();
  return true;
}

function safeStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Vite fires this when a preloaded chunk 404s. */
export function installChunkReload(target: Pick<Window, "addEventListener"> = window): void {
  target.addEventListener("vite:preloadError", (event: Event) => {
    event.preventDefault();
    reloadOnceForNewVersion();
  });
}
