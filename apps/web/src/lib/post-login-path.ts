/**
 * Remembers the page a signed-out visitor asked for, so login can send them back to it instead of the
 * dashboard (an emailed /campaigndetails?... or /billing link used to be lost). sessionStorage, not router
 * state, so it also survives the round trip through Google sign-in.
 */
const KEY = "gp_post_login_path";

/** Only same-origin app paths: never an absolute or protocol-relative URL (open redirect). */
function isSafeAppPath(path: string | null): path is string {
  return !!path && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/auth");
}

export function rememberPostLoginPath(path: string): void {
  try {
    if (isSafeAppPath(path) && path !== "/") sessionStorage.setItem(KEY, path);
  } catch {
    /* storage unavailable: fall back to the dashboard */
  }
}

export function peekPostLoginPath(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    return isSafeAppPath(path) ? path : null;
  } catch {
    return null;
  }
}

export function clearPostLoginPath(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
