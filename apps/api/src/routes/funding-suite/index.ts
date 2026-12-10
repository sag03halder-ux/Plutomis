/**
 * The Funding suite switch for the web app (the sidebar and the funding routes ask this once per workspace).
 *
 *   GET /api/v1/funding/suite   -> { success: true, data: { enabled: boolean } }
 *
 * authenticate + verifyWorkspaceAccess like the rest. The answer comes from FUNDING_SUITE, see services/funding-suite/flag.ts. The route itself is always
 * there (it only says "off"), so the web app can ask without a 404.
 */
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { ensureFreshGrants } from "../../services/suite-plans/grants.js";
import { fundingSuiteEnabled } from "../../services/funding-suite/flag.js";

export default async function fundingSuiteRoutes(fastify: any) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/funding/suite", async (request: any, reply: any) => {
        await ensureFreshGrants();
        return reply.send({ success: true, data: { enabled: fundingSuiteEnabled(request.workspace?.id) } });
    });
}
