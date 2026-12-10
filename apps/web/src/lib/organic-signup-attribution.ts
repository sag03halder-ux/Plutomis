import { authApi } from "./auth-api";

const key = "gp-organic";

/** The app's production addresses: the website hands sign-ups to app.plutomis.com; app.plutomis.com still serves old links. */
export const ATTRIBUTION_ORIGINS: ReadonlySet<string> = new Set(["https://app.plutomis.com", "https://app.plutomis.com"]);
const storageKey = "gp-organic-signup-attribution";

function readTouch(raw: string) {
  if (raw.length > 300) return;
  try {
    const touch: { landing?: unknown; seenAt?: unknown } = JSON.parse(raw);
    if (typeof touch.landing !== "string" || typeof touch.seenAt !== "number"
      || !Number.isSafeInteger(touch.seenAt)) return;
    const elapsed = Math.floor(Date.now() / 1000) - touch.seenAt;
    if (elapsed >= 0 && elapsed < 86400) return { landing: touch.landing, seenAt: touch.seenAt };
  } catch {
    // A malformed or expired handoff has no bearing on signup.
  }
}

export function readOrganicSignupHandoff() {
  if (!ATTRIBUTION_ORIGINS.has(window.location.origin) || window.location.pathname !== "/auth") return;
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const raw = fragment.get(key);
  if (raw === null) return;
  fragment.delete(key);
  url.hash = fragment.toString();
  window.history.replaceState(window.history.state, "", url);
  try {
    const touch = readTouch(raw);
    if (touch) window.sessionStorage.setItem(storageKey, JSON.stringify(touch));
  } catch {
    // Where session storage is unavailable, the visit stays unattributed.
  }
}

export async function submitOrganicSignupHandoff() {
  if (!ATTRIBUTION_ORIGINS.has(window.location.origin)) return;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return;
    const touch = readTouch(raw);
    if (!touch || !(await authApi.recordOrganicSignup(touch)).error) {
      if (window.sessionStorage.getItem(storageKey) === raw) window.sessionStorage.removeItem(storageKey);
    }
  } catch {
    // An attribution error cannot interrupt the app.
  }
}