/**
 * Lists (the lead sheets) and the import safety net, redesign stage R6:
 *   POST /api/v1/leads/import/preview   dry run of a CSV import: counts, rejected rows, the running-campaign gate. Writes nothing.
 *   GET  /api/v1/leads/import-runs      who imported what into which list, newest first (optional ?lead_sheet_id=)
 *   GET  /api/v1/lists/summary          per list: campaigns using it, quality mix, last import, health flags
 * The import itself stays on the existing routes (/api/v1/leads/csv-import and friends); those record the run.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { MAX_PREVIEW_ROWS } from "../../lib/import-preview.js";
import { listImportRuns, previewCsvImport, summarizeLists } from "../../services/import-runs.service.js";

const previewBody = z.object({
    lead_sheet_id: z.string().uuid(),
    source: z.literal("csv").default("csv"),
    rows: z.array(z.record(z.string().max(2000).optional())).min(1).max(MAX_PREVIEW_ROWS),
});

const notFound = (reply: any) => reply.code(404).send({ success: false, error: { code: "not_found", message: "List not found" } });

export default async function listRoutes(fastify: any) {
    // a foreign or missing list id answers the same 404 from the guard
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.post("/api/v1/leads/import/preview", { bodyLimit: 50 * 1024 * 1024 }, async (request: any, reply: any) => {
        if (request.workspace?.role === "viewer") {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Your role in this workspace is read-only" } });
        }
        const parsed = previewBody.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ success: false, error: { code: "validation_error", message: parsed.error.errors[0]?.message ?? "Invalid preview request" } });
        }
        const preview = await previewCsvImport(request.workspace.id, parsed.data.lead_sheet_id, parsed.data.rows);
        if (!preview) return notFound(reply);
        return reply.send({ success: true, data: preview });
    });

    fastify.get("/api/v1/leads/import-runs", async (request: any, reply: any) => {
        const q = request.query ?? {};
        const sheetId = typeof q.lead_sheet_id === "string" && q.lead_sheet_id ? q.lead_sheet_id : null;
        const limit = Number.parseInt(String(q.limit ?? "50"), 10) || 50;
        return reply.send({ success: true, data: await listImportRuns(request.workspace.id, { leadSheetId: sheetId, limit }) });
    });

    fastify.get("/api/v1/lists/summary", async (request: any, reply: any) => {
        return reply.send({ success: true, data: await summarizeLists(request.workspace.id) });
    });
}
