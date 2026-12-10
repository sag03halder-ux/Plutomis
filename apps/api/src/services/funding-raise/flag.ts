/**
 * The Funding suite flag as the Raise routes read it. One switch for the whole suite: this defers to services/funding-suite/flag.ts
 * (FUNDING_SUITE = off | all/on | <workspace id>,<workspace id>), and additionally honours FUNDING_SUITE_WORKSPACES=<id>,<id> so one workspace
 * (the owner's) can be enabled without touching the suite-wide value. Neither set: off, and the Raise routes answer 404 as if they did not exist.
 */
import { FUNDING_SUITE_FLAG, fundingSuiteEnabled as suiteEnabled } from "../funding-suite/flag.js";
import { suiteWriteRefusal } from "../suite-plans/grants.js";

export const FUNDING_FLAG = FUNDING_SUITE_FLAG;
export const FUNDING_WORKSPACES_VAR = "FUNDING_SUITE_WORKSPACES";

export function fundingSuiteEnabled(workspaceId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    if (suiteEnabled(workspaceId, env)) return true;
    if (!workspaceId) return false;
    const list = String(env[FUNDING_WORKSPACES_VAR] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return list.includes(workspaceId);
}

/**
 * Fastify preHandler for the Funding routes that sit outside /api/v1/funding/raise (the VC fund directory and fundraising pipeline, the fund portfolios,
 * the warm intro). Put it AFTER verifyWorkspaceAccess. A workspace without the suite gets the same 404 as a route that does not exist; a workspace whose
 * Funding plan has ended (SUITE_PLANS) keeps reading and gets 402 on a write, like the Raise routes.
 */
export async function requireFundingSuiteRoute(request: any, reply: any) {
    if (reply.sent) return;
    if (!fundingSuiteEnabled(request.workspace?.id)) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
    const refusal = suiteWriteRefusal("funding", request.workspace?.id, request.method);
    if (refusal) return reply.code(402).send(refusal);
}
