import { z } from "zod";
import { workspaceIdSchema } from "../../lib/ids.js";
import { SAVE_BODY } from "../../lib/content-automation-schema.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import {
    ContentAutomationError,
    loadContentAutomation,
    saveContentAutomation,
} from "../../services/content-automation.service.js";
import { realDb } from "../../services/business-profile/profile.service.js";
import { loadKeywordsView } from "../../services/shared-keywords.service.js";
import { setWorkspaceKeywords } from "../../services/shared-keywords-write.service.js";
import { MAX_KEYWORDS, MAX_KEYWORD_LENGTH } from "../../lib/content-automation.js";

// the real database adapter with transactions: the write-through to the Business Profile commits as one unit
const db = realDb;

function sendError(reply, err) {
    if (err instanceof ContentAutomationError) {
        return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
    }
    if (err?.code === "ER_NO_SUCH_TABLE" && /content_automation_settings/.test(String(err.message))) {
        return reply.code(503).send({
            success: false,
            error: { code: "migration_missing", message: "Content Automation needs database migration 31 (content_automation_settings)." },
        });
    }
    throw err;
}

const contentAutomationRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.post("/api/v1/content-automation/settings/get", async (req, reply) => {
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        try {
            return reply.send({ success: true, data: await loadContentAutomation(db, body.workspace_id) });
        }
        catch (err) {
            return sendError(reply, err);
        }
    });

    // THE keyword list of the workspace, read and written from the Trends and Engagement pages (and the setup page through the settings above).
    // One list: an edit here is what Feed Automation, the Trend monitors and Pluto use from the next run on.
    fastify.post("/api/v1/content-automation/keywords/get", async (req: any, reply: any) => {
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        return reply.send({ success: true, data: await loadKeywordsView(realDb, body.workspace_id) });
    });

    fastify.post("/api/v1/content-automation/keywords", async (req: any, reply: any) => {
        const body = z.object({
            workspace_id: workspaceIdSchema,
            keywords: z.array(z.string().max(MAX_KEYWORD_LENGTH)).max(MAX_KEYWORDS),
            source: z.enum(["trends", "engagement", "setup"]).default("setup"),
        }).parse(req.body);
        const note = body.source === "trends" ? "Edited on the Trends page" : body.source === "engagement" ? "Edited on the Engagement page" : "Edited the shared keywords";
        await setWorkspaceKeywords(realDb, { workspaceId: body.workspace_id, userId: req.auth.userId, queues: fastify.queues, log: req.log }, body.keywords, { note });
        return reply.send({ success: true, data: await loadKeywordsView(realDb, body.workspace_id) });
    });

    fastify.post("/api/v1/content-automation/settings", async (req, reply) => {
        const body = SAVE_BODY.parse(req.body);
        try {
            const { report, state } = await saveContentAutomation(db, {
                workspaceId: body.workspace_id,
                userId: req.auth.userId,
                input: body,
                queues: fastify.queues,
                log: req.log,
            });
            return reply.send({ success: true, data: { ...state, report } });
        }
        catch (err) {
            return sendError(reply, err);
        }
    });
};

export default contentAutomationRoutes;
