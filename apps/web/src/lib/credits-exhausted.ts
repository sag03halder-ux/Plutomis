/**
 * One place that notices "your AI credits are used up". The server answers every metered AI route with HTTP 402 and `code: "ai_credits_exhausted"`.
 * The UI has many small fetch helpers (apiJson, the posts AI client, the content client...), so instead of touching each one this watches `fetch`
 * once (installed in main.tsx): a 402 with that code from our API raises one event, and `CreditsExhaustedListener` turns it into one toast.
 *
 * - Only the code counts. Other 402s exist (a failed trial payment, the meeting notes minutes cap) and must not say "AI credits".
 * - Pluto's chat handles its own state (a stream event and its own banner), so its route is skipped.
 * - Nothing is changed on the response: the caller still gets it, with its body unread (the watch reads a clone).
 */

export const CREDITS_EXHAUSTED_EVENT = "gp:ai-credits-exhausted";
export const CREDITS_EXHAUSTED_CODE = "ai_credits_exhausted";

/** Routes that show the state themselves and must not also raise the shared toast. */
const SELF_HANDLED = ["/api/v1/agent/chat"];

export interface CreditsExhaustedDetail {
  message: string;
}

/** The credits code, from the two error shapes the API uses: `{ code }` and `{ error: { code } }`. */
export function bodyIsCreditsExhausted(body: unknown): body is Record<string, unknown> {
  if (!body || typeof body !== "object") return false;
  const b = body as { code?: unknown; error?: unknown };
  return b.code === CREDITS_EXHAUSTED_CODE || (!!b.error && typeof b.error === "object" && (b.error as { code?: unknown }).code === CREDITS_EXHAUSTED_CODE);
}

const urlOf = (input: RequestInfo | URL): string => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);

/** The path part of a request URL, or null when it is not our API (another origin, or not under /api/). */
function apiPath(url: string, apiBase: string): string | null {
  let rest = url;
  if (apiBase && url.startsWith(apiBase)) rest = url.slice(apiBase.length);
  else if (/^https?:\/\//i.test(url)) {
    try {
      const u = new URL(url);
      if (typeof window === "undefined" || u.origin !== window.location.origin) return null;
      rest = u.pathname;
    } catch { return null; }
  }
  const path = rest.split("?")[0]!;
  return path.startsWith("/api/") ? path : null;
}

/** Raise the event (a plain DOM event, so any listener can use it and a test can fire it). */
export function announceCreditsExhausted(message: string, target: EventTarget = window): void {
  target.dispatchEvent(new CustomEvent<CreditsExhaustedDetail>(CREDITS_EXHAUSTED_EVENT, { detail: { message } }));
}

/** Look at one response. Resolves true when it was an "AI credits used up" answer from one of our AI routes (and the event went out). */
export async function inspectResponse(res: Response, url: string, apiBase: string, target: EventTarget = window): Promise<boolean> {
  if (res.status !== 402) return false;
  const path = apiPath(url, apiBase);
  if (!path || SELF_HANDLED.some((p) => path === p || path.startsWith(`${p}/`))) return false;
  let body: unknown = null;
  try { body = await res.clone().json(); } catch { return false; }
  if (!bodyIsCreditsExhausted(body)) return false;
  const raw = (body as { error?: unknown }).error;
  const message = typeof raw === "string" ? raw : typeof (raw as { message?: unknown } | undefined)?.message === "string" ? (raw as { message: string }).message : "";
  announceCreditsExhausted(message, target);
  return true;
}

/** Wrap `window.fetch` once. Safe to call twice. Responses other than a 402 are returned untouched and without any extra work. */
export function watchFetchForCreditsExhausted(apiBase: string, win: Window & typeof globalThis = window): void {
  const current = win.fetch as typeof fetch & { __creditsWatch?: boolean };
  if (!current || current.__creditsWatch) return;
  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await current.call(win, input, init);
    if (res.status === 402) void inspectResponse(res, urlOf(input), apiBase, win).catch(() => undefined);
    return res;
  }) as typeof fetch & { __creditsWatch?: boolean };
  wrapped.__creditsWatch = true;
  win.fetch = wrapped;
}

/**
 * For the helpers that turn an error into plain text and lose the code (the posts AI client, the trends client): true when the text is the server's
 * "AI credits used up" sentence. A surface that would toast this message itself checks it first and stays quiet, because the shared toast is already up.
 * Only the server's own wording counts, so a person's text can never trip it by accident.
 */
export const isCreditsExhaustedMessage = (message: unknown): boolean => typeof message === "string" && message.startsWith("Your workspace has used all of its AI credits");
