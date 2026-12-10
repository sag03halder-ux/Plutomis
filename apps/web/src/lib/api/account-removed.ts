/**
 * The answer for a LinkedIn account that was removed from the workspace, shared by every screen that reads or sends through an
 * account. The API says it with HTTP 409 and this code; the screens then ask the person to choose an account instead of showing a
 * raw error with a Retry that could never succeed.
 */

/** The error code of an account that was removed from this workspace (HTTP 409). */
export const LINKEDIN_ACCOUNT_REMOVED = "linkedin_account_removed";

export interface ConversationError {
  message: string;
  /** the API's error code, for example "linkedin_account_removed" */
  code?: string;
}

/** The message and code of an API error body, whether `error` is an object { code, message } or a plain string. */
export function readApiError(body: any): ConversationError {
  const e = body?.error;
  if (e && typeof e === "object") return { message: e.message || "Request failed", code: typeof e.code === "string" ? e.code : undefined };
  return { message: (typeof e === "string" && e) || "Request failed" };
}

export function isAccountRemoved(err: { code?: string } | null | undefined): boolean {
  return err?.code === LINKEDIN_ACCOUNT_REMOVED;
}
