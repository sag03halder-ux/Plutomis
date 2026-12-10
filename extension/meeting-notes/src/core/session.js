// The person's own LinkedIn session, read ONLY to connect or reconnect their LinkedIn account in Plutomis, and only when they asked
// (the Connect or Reconnect button, or their own "Reconnect by itself" setting). Pure: the chrome.cookies and chrome.permissions APIs
// are injected so the rules run under node:test.
//
// What is read: the `li_at` cookie (LinkedIn's session) and, if present, `li_a` (the Sales Navigator / Recruiter session), on
// https://www.linkedin.com only. The values are handed to the caller and sent to Plutomis in ONE request. They are never written to
// extension storage, never logged, and never kept in a variable that outlives the call.

export const LINKEDIN_ORIGIN = "https://www.linkedin.com/*";
/** Seeing which LinkedIn page the person is on (the side panel). No cookie access. */
export const PAGE_PERMISSION = { origins: [LINKEDIN_ORIGIN] };
/** Reading the LinkedIn session to connect the account. Asked for at the moment the person presses Connect. */
export const CONNECT_PERMISSION = { permissions: ["cookies"], origins: [LINKEDIN_ORIGIN] };

export async function hasPermission(permissionsApi, which) {
  try {
    return !!(await permissionsApi.contains(which));
  } catch {
    return false;
  }
}

/** Must be called from a click handler (Chrome only shows the prompt for a user gesture). */
export async function requestPermission(permissionsApi, which) {
  try {
    return !!(await permissionsApi.request(which));
  } catch {
    return false;
  }
}

/** True when a LinkedIn session cookie exists in this browser profile (the person is signed in to LinkedIn). Reads no value out. */
export async function isSignedInToLinkedIn(cookiesApi) {
  try {
    const c = await cookiesApi.get({ url: "https://www.linkedin.com/", name: "li_at" });
    return !!(c && typeof c.value === "string" && c.value.length > 0);
  } catch {
    return false;
  }
}

/**
 * Runs `use` with the session values and returns what it returns. The values exist only inside this call: nothing is cached.
 * Returns { signedIn: false } without calling `use` when there is no session.
 */
export async function withLinkedInSession(cookiesApi, use) {
  const at = await cookiesApi.get({ url: "https://www.linkedin.com/", name: "li_at" }).catch(() => null);
  if (!at || typeof at.value !== "string" || !at.value) return { signedIn: false };
  const premium = await cookiesApi.get({ url: "https://www.linkedin.com/sales/", name: "li_a" }).catch(() => null);
  return { signedIn: true, result: await use({ accessToken: at.value, premiumToken: premium?.value || null }) };
}

/** A cookie change that means "the person just signed in to LinkedIn in this browser" (a new session cookie was set). Reads no value. */
export function isNewLinkedInSession(change) {
  return !!change && !change.removed && change.cookie?.name === "li_at" && /(^|\.)linkedin\.com$/.test(change.cookie?.domain ?? "");
}
