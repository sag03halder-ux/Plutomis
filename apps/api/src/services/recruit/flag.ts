/**
 * The Recruit suite switch (RECRUITER_SUITE), per workspace. OFF by default: with it off nothing in the app differs from before the suite existed
 * (the routes answer 404, Xupy is not offered the recruit tools, the web app shows no third suite).
 *
 *   unset, empty, "off", "0", "false"   off for everyone
 *   "all", "on", "1", "true", "yes"     on for every workspace
 *   "<id>,<id>"                         on only for those workspace ids (spaces around ids are ignored)
 *
 * Same grammar as FUNDING_SUITE (services/funding-suite/flag.ts): the process environment, read on each call. Pure: no database, no clock.
 */
import { parseFundingSuite } from "../funding-suite/flag.js";
import { suiteHeldByPlan } from "../suite-plans/grants.js";
import { suiteGrantedByAdmin } from "../suite-access/grants.js";

export const RECRUITER_SUITE_FLAG = "RECRUITER_SUITE";

/** True when the Recruit suite is on for this workspace. A missing workspace id is never on, whatever the setting. */
export function recruitSuiteEnabled(workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    const id = String(workspaceId ?? "").trim().toLowerCase();
    if (!id) return false;
    const setting = parseFundingSuite(env[RECRUITER_SUITE_FLAG]);
    if (setting.mode === "all") return true;
    if (setting.mode === "workspaces" && setting.ids.has(id)) return true;
    // a platform super admin opened it for this workspace (admin portal, Suite access; migration 182)
    if (suiteGrantedByAdmin("recruit", id)) return true;
    // SUITE_PLANS (off by default): the workspace's account holds a Recruit trial or subscription (see services/suite-plans)
    return suiteHeldByPlan("recruit", id, env);
}
