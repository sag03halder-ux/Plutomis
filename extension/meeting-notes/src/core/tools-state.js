// Decisions of the LinkedIn and task tools, with no chrome.* calls (unit tested under node:test).
import { BULK_KINDS, PERSON_KINDS, classifyLinkedInUrl } from "./linkedin.js";

/** What the tools area shows first: unpaired | off | repair | error | ready. `error` is an ApiError-like { status, code } or null. */
export function toolsGate({ device, error }) {
  if (!device?.token) return "unpaired";
  if (!error) return "ready";
  if (error.status === 404) return "off";
  if (error.status === 401) return "unpaired";
  if (error.status === 403 && error.code === "tools_not_allowed") return "repair";
  return "error";
}

/** The page part of the side panel, from the tab address only. */
export function pageSection(url, { hasPagePermission }) {
  const page = classifyLinkedInUrl(url ?? "");
  if (!page) return { area: "not_linkedin", page: null };
  if (!hasPagePermission) return { area: "needs_permission", page };
  if (PERSON_KINDS.includes(page.kind)) return { area: "person", page };
  if (BULK_KINDS.includes(page.kind)) return { area: "bulk", page };
  return { area: "linkedin_other", page };
}

export const AUTO_CHECK_EVERY_MS = 30 * 60_000;
export const AUTO_RETRY_EVERY_MS = 6 * 3600_000;

/** Accounts this person can reconnect and that Unipile reports as signed out (session expired, password changed). */
export function accountsNeedingReconnect(accounts) {
  return (accounts ?? []).filter((a) => a.can_reconnect && a.health === "needs_reconnect");
}

/** The background check runs at most every 30 minutes, on a LinkedIn tab, when the browser is paired with the tools. */
export function shouldCheckNow({ now, lastCheckAt, url, force = false }) {
  if (!classifyLinkedInUrl(url ?? "")) return false;
  return force || !lastCheckAt || now - lastCheckAt >= AUTO_CHECK_EVERY_MS;
}

/**
 * After a check: nothing to do, tell the person (badge and panel), or reconnect by itself. Reconnecting by itself needs ALL of: the
 * person's own "Reconnect by itself" setting, the cookie permission they already granted, a LinkedIn session in this browser, and no
 * attempt for that account in the last 6 hours (a failing session is not retried in a loop). It only ever reconnects the SAME account.
 */
export function autoReconnectDecision({ autoReconnect, hasCookiePermission, signedIn, accounts, attempts = {}, now }) {
  const due = accountsNeedingReconnect(accounts).filter((a) => a.mine !== false);
  if (!due.length) return { action: "none" };
  const fresh = due.find((a) => !attempts[a.id] || now - attempts[a.id] >= AUTO_RETRY_EVERY_MS);
  if (autoReconnect && hasCookiePermission && signedIn && fresh) return { action: "reconnect", account: fresh };
  return { action: "notify", account: due[0], reason: !signedIn ? "signed_out" : !hasCookiePermission ? "no_permission" : !autoReconnect ? "manual" : "recently_tried" };
}

/** A readable line for an account's state. */
export function healthLabel(health) {
  return health === "ok" ? "Connected" : health === "needs_reconnect" ? "Needs reconnect" : health === "connecting" ? "Connecting" : "Status unknown";
}

/** Plain-English answers for the tools' error codes (the server sends a message too; this is the fallback). */
export function describeToolsError(err) {
  const code = err?.code;
  if (code === "network") return "Cannot reach Plutomis. Check your connection and try again.";
  if (code === "unauthorized") return "This browser is not paired any more. Pair it again from Plutomis.";
  if (err?.message && !/^Plutomis answered/.test(err.message)) return err.message;
  return "Something went wrong. Try again.";
}

export const TARGET_COUNTS = [25, 100, 250, 500, 800];
