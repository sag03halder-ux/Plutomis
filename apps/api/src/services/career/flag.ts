/**
 * The Career suite switch (CAREERS_SUITE), per workspace. OFF by default: with it off nothing in the app differs from before the suite existed.
 *
 *   unset, empty, "off", "0", "false"   off for everyone
 *   "all", "on", "1", "true", "yes"     on for every workspace
 *   "<id>,<id>"                         on only for those workspace ids (spaces around ids are ignored)
 *
 * Same shape as the Funding suite switch (services/funding-suite/flag.ts): the process environment, read on each call. Pure: no database, no clock.
 */
import { parseFundingSuite } from "../funding-suite/flag.js";
import { suiteHeldByPlan } from "../suite-plans/grants.js";
import { suiteGrantedByAdmin } from "../suite-access/grants.js";

export const CAREERS_SUITE_FLAG = "CAREERS_SUITE";

/** True when the Career suite is on for this workspace. A missing workspace id is never on, whatever the setting. */
export function careerSuiteEnabled(workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    const id = String(workspaceId ?? "").trim().toLowerCase();
    if (!id) return false;
    // the parser is the Funding suite's (same words, same id list); only the variable differs
    const setting = parseFundingSuite(env[CAREERS_SUITE_FLAG]);
    if (setting.mode === "all") return true;
    if (setting.mode === "workspaces" && setting.ids.has(id)) return true;
    // a platform super admin opened it for this workspace (admin portal, Suite access; migration 182)
    if (suiteGrantedByAdmin("career", id)) return true;
    // SUITE_PLANS (off by default): the workspace's account holds a Career trial or subscription (see services/suite-plans)
    return suiteHeldByPlan("career", id, env);
}

/** The answer a route of the suite gives with the flag off: exactly like a route that does not exist. */
export const CAREER_NOT_FOUND = { success: false, error: { code: "not_found", message: "Not found" } } as const;
