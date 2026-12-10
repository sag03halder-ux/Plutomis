/**
 * The suite the sidebar shows: Outreach (always) plus Funding, Recruit and Career, each behind its own per-workspace flag. With every flag off there is one
 * suite and none of this runs.
 *
 * Rules (one model for any mix of suites): the address wins over the memory (a page only one suite lists shows that suite), a page several suites list
 * keeps the suite the person chose last when it is one of them, a page no suite lists (Settings, Posts) keeps the remembered suite when it is on, and a
 * suite whose flag is off is never shown (that always means Outreach). The choice is kept per person in this browser (SUITE_KEY).
 */

import { activeNavUrl, sectionsForSuite, type SuiteFlags, type SuiteId } from "@/components/nav-config";

export type { SuiteFlags, SuiteId };

export const SUITE_KEY = "gp_nav_suite";

export function parseSuite(raw: string | null | undefined): SuiteId | null {
  return raw === "outreach" || raw === "funding" || raw === "recruit" || raw === "career" ? raw : null;
}

export function readSuite(): SuiteId | null {
  try {
    return parseSuite(localStorage.getItem(SUITE_KEY));
  } catch {
    return null;
  }
}

export function writeSuite(suite: SuiteId): void {
  try {
    localStorage.setItem(SUITE_KEY, suite);
  } catch {
    /* the choice lasts until reload */
  }
}

/** The suites a workspace has, in the switcher's order: Outreach always, then Funding, Recruit and Career when their flags are on. One suite means no switcher. */
export function enabledSuites(flags: Partial<SuiteFlags>): SuiteId[] {
  return ["outreach", ...(flags.funding ? (["funding"] as const) : []), ...(flags.recruit ? (["recruit"] as const) : []), ...(flags.career ? (["career"] as const) : [])];
}

/** The suites (of the ones on) whose sidebar lists this path. */
export function suitesListing(path: string, flags: Partial<SuiteFlags>): SuiteId[] {
  return enabledSuites(flags).filter((id) => activeNavUrl(path, sectionsForSuite(id, flags)) !== null);
}

/** The suite to show for this path: the only suite that lists it, else the remembered one (when it is on and lists the page, or no suite lists it), else Outreach. */
export function resolveSuite(path: string, stored: SuiteId | null, flags: Partial<SuiteFlags>): SuiteId {
  const suites = enabledSuites(flags);
  const owners = suitesListing(path, flags);
  if (owners.length === 1) return owners[0];
  if (stored && suites.includes(stored) && (owners.length === 0 || owners.includes(stored))) return stored;
  return owners[0] ?? "outreach";
}

/** The one suite that lists this path (it then becomes the remembered choice), or null when several or none do. */
export function soleOwner(path: string, flags: Partial<SuiteFlags>): SuiteId | null {
  const owners = suitesListing(path, flags);
  return owners.length === 1 ? owners[0] : null;
}

/** Where switching to a suite opens, when the current page is not in that suite. */
export function suiteLanding(suite: SuiteId): string {
  return suite === "funding" ? "/raise" : suite === "recruit" ? "/recruit" : suite === "career" ? "/career" : "/";
}

/**
 * Where to go when the person picks `suite` while on `path`: null (stay) when that suite lists the page, or when no suite lists it (Settings, Posts and other
 * pages outside every sidebar); otherwise the suite's landing page.
 */
export function switchTarget(path: string, suite: SuiteId, flags: Partial<SuiteFlags>): string | null {
  const owners = suitesListing(path, flags);
  if (owners.includes(suite) || owners.length === 0) return null;
  return suiteLanding(suite);
}
