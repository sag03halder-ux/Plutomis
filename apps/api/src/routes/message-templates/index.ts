import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { formatMessageTemplateForLegacy } from "../../lib/format-message-template.js";
import { captureMessageTemplateCreated } from "../../lib/posthog-capture.js";
import { AttachmentError } from "../../lib/message-attachments.js";
import { createMessageTemplate, updateMessageTemplate, listVersions, recordTemplateUsage, restoreVersion, templateInWorkspace, templatePerformance } from "../../services/template-library.service.js";
export default async function messageTemplateRoutes(fastify) {
    // the usage route takes a campaign id: a foreign or missing one answers the same 404 from the guard
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.get("/api/v1/message-templates", async (request, reply) => {
        const workspaceId = request.query.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        const items = await query("SELECT * FROM message_templates WHERE workspace_id = ? ORDER BY created_at DESC", [workspaceId]);
        reply.send({ success: true, data: items.map((item) => formatMessageTemplateForLegacy(item)) });
    });
    fastify.get("/api/v1/message-templates/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.query.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        const item = await queryOne("SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
        if (!item) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Message template not found" },
            });
            return;
        }
        reply.send({ success: true, data: formatMessageTemplateForLegacy(item) });
    });
    fastify.post("/api/v1/message-templates", async (request, reply) => {
        const payload = request.body;
        const workspaceId = payload.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "workspace_id is required" },
            });
            return;
        }
        if (!payload.name || !payload.message) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "name and message are required" },
            });
            return;
        }
        let item;
        try {
            item = await createMessageTemplate(workspaceId, request.auth?.userId ?? null, payload, fastify.log);
        }
        catch (err) {
            if (err instanceof AttachmentError)
                return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
        const id = item.id;
        captureMessageTemplateCreated(fastify, request, { template_id: id });
        reply.code(201).send({ success: true, data: formatMessageTemplateForLegacy(item) });
    });
    fastify.put("/api/v1/message-templates/:id", async (request, reply) => {
        const { id } = request.params;
        const payload = request.body;
        const workspaceId = payload.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        let updated;
        try {
            updated = await updateMessageTemplate(workspaceId, request.auth?.userId ?? null, id, payload, fastify.log);
        }
        catch (err) {
            if (err instanceof AttachmentError)
                return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
        if (!updated) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Message template not found" },
            });
            return;
        }
        const item = updated.after;
        reply.send({ success: true, data: formatMessageTemplateForLegacy(item) });
    });
    fastify.delete("/api/v1/message-templates/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.query.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        const existing = await queryOne("SELECT id FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
        if (!existing) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Message template not found" },
            });
            return;
        }
        await execute("DELETE FROM message_templates WHERE id = ?", [id]);
        // its history and the record of where it was used go with it
        await execute("DELETE FROM template_versions WHERE template_id = ? AND workspace_id = ?", [id, workspaceId]);
        await execute("DELETE FROM template_usage WHERE template_id = ? AND workspace_id = ?", [id, workspaceId]);
        reply.send({ success: true });
    });

    // ---- Message Library (R7): versions, where a template is used, what its campaigns achieved ----
    const notFound = (reply) => reply.code(404).send({ success: false, error: { code: "not_found", message: "Message template not found" } });
    fastify.get("/api/v1/message-templates/:id/versions", async (request, reply) => {
        if (!(await templateInWorkspace(request.workspace.id, request.params.id)))
            return notFound(reply);
        reply.send({ success: true, data: await listVersions(request.workspace.id, request.params.id) });
    });
    fastify.post("/api/v1/message-templates/:id/versions/:version/restore", async (request, reply) => {
        if (request.workspace?.role === "viewer")
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Your role in this workspace is read-only" } });
        const version = Number.parseInt(request.params.version, 10);
        if (!Number.isInteger(version) || version < 1)
            return notFound(reply);
        const restored = await restoreVersion(request.workspace.id, request.params.id, version, request.auth?.userId ?? null);
        if (!restored)
            return notFound(reply);
        reply.send({ success: true, data: { ...formatMessageTemplateForLegacy(restored.template), restored_version: version, new_version: restored.version } });
    });
    // One statement makes this the only default of its type: the old way (clear the others, then set this one) could leave a type with none or two.
    fastify.post("/api/v1/message-templates/:id/set-default", async (request, reply) => {
        if (request.workspace?.role === "viewer")
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Your role in this workspace is read-only" } });
        const tpl = await templateInWorkspace(request.workspace.id, request.params.id);
        if (!tpl)
            return notFound(reply);
        await execute("UPDATE message_templates SET is_default = (id = ?), updated_at = IF(id = ?, ?, updated_at) WHERE workspace_id = ? AND type = ?", [tpl.id, tpl.id, new Date(), request.workspace.id, tpl.type]);
        const item = await queryOne("SELECT * FROM message_templates WHERE id = ? LIMIT 1", [tpl.id]);
        reply.send({ success: true, data: formatMessageTemplateForLegacy(item) });
    });
    fastify.get("/api/v1/message-templates/:id/performance", async (request, reply) => {
        const data = await templatePerformance(request.workspace.id, request.params.id);
        if (!data)
            return notFound(reply);
        reply.send({ success: true, data });
    });
    fastify.post("/api/v1/message-templates/:id/usage", async (request, reply) => {
        const body = request.body ?? {};
        const campaignId = typeof body.campaign_id === "string" ? body.campaign_id : "";
        const stepKey = typeof body.step_key === "string" ? body.step_key.trim() : "";
        if (!campaignId || !stepKey || stepKey.length > 60)
            return reply.code(400).send({ success: false, error: { code: "bad_request", message: "campaign_id and step_key are required" } });
        // an unknown template or campaign (or one of another workspace) is the same 404
        if (!(await recordTemplateUsage(request.workspace.id, request.params.id, campaignId, stepKey, request.auth?.userId ?? null)))
            return notFound(reply);
        reply.send({ success: true });
    });
}
