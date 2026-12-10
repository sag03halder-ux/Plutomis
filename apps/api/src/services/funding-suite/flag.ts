/**
 * The Funding suite switch (FUNDING_SUITE), per workspace. OFF by default: with it off nothing in the app differs from before the suite existed.
 *
 *   unset, empty, "off", "0", "false"   off for everyone
 *   "all", "on", "1", "true", "yes"     on for every workspace
 *   "<id>,<id>"                         on only for those workspace ids (spaces around ids are ignored)
 *
 * There is no per-workspace feature table, so this follows the other feature switches (XUPY_SETUP_FLOW, AI_CREDITS_MODE): the process environment, read on
 * each call. Pure: no database, no clock. Used by routes/funding-suite (what the web app asks) and by the Raise routes (an off workspace gets a 404).
 */

import { suiteHeldByPlan } from "../suite-plans/grants.js";
import { suiteGrantedByAdmin } from "../suite-access/grants.js";

export const FUNDING_SUITE_FLAG = "FUNDING_SUITE";

export type FundingSuiteSetting = { mode: "off" } | { mode: "all" } | { mode: "workspaces"; ids: ReadonlySet<string> };

const OFF_WORDS = /^(|off|0|false|no|none)$/i;
const ALL_WORDS = /^(all|on|1|true|yes)$/i;

export function parseFundingSuite(raw: unknown): FundingSuiteSetting {
    const text = String(raw ?? "").trim();
    if (OFF_WORDS.test(text)) return { mode: "off" };
    if (ALL_WORDS.test(text)) return { mode: "all" };
    const ids = new Set(text.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
    return ids.size ? { mode: "workspaces", ids } : { mode: "off" };
}

/** True when the Funding suite is on for this workspace. A missing workspace id is never on, whatever the setting. */
export function fundingSuiteEnabled(workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    const id = String(workspaceId ?? "").trim().toLowerCase();
    if (!id) return false;
    const setting = parseFundingSuite(env[FUNDING_SUITE_FLAG]);
    if (setting.mode === "all") return true;
    if (setting.mode === "workspaces" && setting.ids.has(id)) return true;
    // a platform super admin opened it for this workspace (admin portal, Suite access; migration 182)
    if (suiteGrantedByAdmin("funding", id)) return true;
    // SUITE_PLANS (off by default): the workspace's account holds a Funding trial or subscription. With SUITE_PLANS off this is always false: the flag above is the whole answer.
    return suiteHeldByPlan("funding", id, env);
}

/**
 * Fastify preHandler for routes that belong to the suite (put it AFTER verifyWorkspaceAccess so request.workspace is set). With the flag off the route
 * answers exactly like one that does not exist.
 */
export async function requireFundingSuite(request: any, reply: any) {
    if (fundingSuiteEnabled(request.workspace?.id)) return;
    return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
}
