/**
 * "View as user" in the customer app. An admin opens the app with a one-time token in the URL fragment (`#impersonate=...`, which browsers never
 * send to a server). This keeps it for the tab only (sessionStorage), removes it from the address bar, and adds it as a header to this app's own
 * API calls so the server answers as the customer. Nothing else changes: the admin's own session cookie is still what proves who is asking.
 */

const STORAGE_KEY = "gp_impersonation_token";
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,128}$/;
const HEADER = "x-impersonation-token";

/** The token in a URL fragment like "#impersonate=abc" or "#x=1&impersonate=abc", or null when there is none or it does not look like one. */
export function tokenFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("impersonate");
  return token && TOKEN_SHAPE.test(token) ? token : null;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readToken(storage: StorageLike | null = safeSessionStorage()): string | null {
  try {
    const v = storage?.getItem(STORAGE_KEY) ?? null;
    return v && TOKEN_SHAPE.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function storeToken(token: string, storage: StorageLike | null = safeSessionStorage()): void {
  try { storage?.setItem(STORAGE_KEY, token); } catch { /* private mode: the session simply will not survive a reload */ }
}

export function clearToken(storage: StorageLike | null = safeSessionStorage()): void {
  try { storage?.removeItem(STORAGE_KEY); } catch { /* nothing to clear */ }
}

function safeSessionStorage(): StorageLike | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}

/**
 * True for requests to our own API (`/api/v1/...`): relative, on this page's own address, or starting with the configured API address. The token
 * is never sent anywhere else, so a third-party script or an image on a page can never receive it.
 */
export function shouldAttachToken(url: string, apiBase: string, pageOrigin: string = currentOrigin()): boolean {
  if (url.startsWith("//")) return false;
  if (url.startsWith("/")) return url.startsWith("/api/v1/");
  if (pageOrigin && url.startsWith(`${pageOrigin}/api/v1/`)) return true;
  if (!apiBase) return false;
  const base = apiBase.replace(/\/$/, "");
  return url === base || url.startsWith(`${base}/api/v1/`);
}

function currentOrigin(): string {
  try { return typeof location === "undefined" ? "" : location.origin; } catch { return ""; }
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

/** A fetch that adds the token header to our own API calls and leaves every other request exactly as it was. */
export function wrapFetch(original: typeof fetch, token: string, apiBase: string, pageOrigin: string = currentOrigin()): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!shouldAttachToken(urlOf(input), apiBase, pageOrigin)) return original(input, init);
    const headers = new Headers(init?.headers ?? (typeof input !== "string" && !(input instanceof URL) ? input.headers : undefined));
    headers.set(HEADER, token);
    return original(input, { ...init, headers });
  }) as typeof fetch;
}

interface BootWindow {
  location: { hash: string; pathname: string; search: string };
  history: { replaceState(data: unknown, unused: string, url?: string): void };
  fetch: typeof fetch;
}

/**
 * Call once before the app renders. Picks the token out of the URL fragment (and removes it from the address bar), or from this tab's storage after
 * a reload, and starts attaching it. Returns the active token, or null when this tab is an ordinary session.
 */
export function bootstrapImpersonation(win: BootWindow, apiBase: string, storage: StorageLike | null = safeSessionStorage()): string | null {
  const fromUrl = tokenFromHash(win.location.hash);
  if (fromUrl) {
    storeToken(fromUrl, storage);
    win.history.replaceState(null, "", `${win.location.pathname}${win.location.search}`);
  }
  const token = fromUrl ?? readToken(storage);
  if (!token) return null;
  win.fetch = wrapFetch(win.fetch.bind(win), token, apiBase);
  return token;
}

/** Whole seconds left until `expiresAt`, never negative. */
export function secondsLeft(expiresAt: string | Date, now: number = Date.now()): number {
  return Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000));
}

/** "28:05" or "1:02:03". */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, "0"), rr = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
}
