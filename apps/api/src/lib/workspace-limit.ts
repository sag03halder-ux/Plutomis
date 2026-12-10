/**
 * Per-organization workspace limit (docs/nov-security-gaps.md, D1). Pure: env is passed in, read at call time.
 *
 *   WORKSPACE_LIMIT_ENFORCED   "true" turns the limit on. Anything else (unset, "false", "1") leaves creation unlimited, so no current
 *                              customer is blocked until the owner has picked the numbers.
 *   WORKSPACE_LIMIT_DEFAULT    workspaces per organization on every plan except white label (default 3).
 *   WORKSPACE_LIMIT_WHITELABEL workspaces per white label organization (default 25).
 *
 * A value that is not a whole number of at least 1 falls back to the default, so a typo never silently means "zero" or "unlimited".
 */

import { COMMUNITY_LIMITS } from "./edition.js";

export const WORKSPACE_LIMIT_FALLBACKS = { default: 3, whitelabel: 25 } as const;

type Env = Record<string, string | undefined>;

/** Plutomis Community: the limit is always on. */
export function workspaceLimitEnforced(_env: Env = process.env): boolean {
    return true;
}

/** The cap for one organization. `whitelabel` is true for the white label plan (and grandfathered white label users). */
/** Plutomis Community: one workspace (see lib/edition.ts). */
export function workspaceLimitFor(_whitelabel: boolean, _env: Env = process.env): number {
    return COMMUNITY_LIMITS.workspaces;
}
