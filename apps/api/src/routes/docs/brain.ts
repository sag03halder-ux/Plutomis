/**
 * Company Brain P1a routes (migration 66), next to /api/v1/docs:
 *
 *   GET  /api/v1/docs/ai-config                      -> { roles, jobs: [{ id, label, hint, lead_facing }], limits }
 *   POST /api/v1/docs/import/preview                 multipart (file) or JSON { source: paste|url, text|url } -> { preview }   WRITES NOTHING
 *   POST /api/v1/docs/import/cleanup                 { markdown } -> { markdown, accepted, diff, warnings, changed_lines, pieces_* }  optional model pass, long documents are tidied in parts
 *   POST /api/v1/docs/import/commit                  multipart (file + payload) or JSON -> { doc, import_id, file_id (always null), warnings }  creates the Doc, the original file is not kept
 *   GET  /api/v1/docs/:id/ai-use                     -> { role, jobs, visibility, tags, used_by, imports, blocked }
 *   PUT  /api/v1/docs/:id/ai-use                     { doc_role?, ai_jobs?, knowledge_visibility?, audience_tags? } -> the same
 *   GET  /api/v1/docs/:id/ai-preview?job=            -> what that AI job would read from the doc
 *   GET  /api/v1/docs/bot-tag-sources?campaign_id=   -> docs that join the reply bot by tags, and whether the campaign leaves each out
 *
 * Workspace from the verified request; ids are looked up inside it and a foreign id answers the same 404 as a missing one.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { DocsError } from "../../services/docs.service.js";
import { FilesError } from "../../services/files.service.js";
import { AI_JOBS, DOC_ROLES, JOB_INFO, LEAD_FACING_JOBS, aiUseBody } from "../../lib/doc-ai.js";
import { getAiUse, previewForJob, setAiUse } from "../../services/docs-brain/ai-use.service.js";
import { ImportError, MAX_MARKDOWN_CHARS, MAX_PDF_PAGES } from "../../services/docs-brain/import/convert.js";
import { cleanupMarkdown, commitImport, importFileCap, previewImport, type ImportSource } from "../../services/docs-brain/import/import.service.js";
import { groqLlm } from "../../services/bot/llm.js";
import { meteredLlm } from "../../services/ai-credits/meter.js";
import { listTagSourcesForConfig } from "../../services/bot/tag-sources.js";
import { BotError } from "../../services/bot/errors.js";

const id = z.string().min(1).max(64);
const sourceKind = z.enum(["file", "paste", "url"]);
const previewJson = z.object({ source: z.enum(["paste", "url"]), text: z.string().max(MAX_MARKDOWN_CHARS * 2).optional(), url: z.string().max(2000).optional() }).strict();
const commitPayload = z.object({
    source: sourceKind,
    text: z.string().max(MAX_MARKDOWN_CHARS * 2).optional(),
    url: z.string().max(2000).optional(),
    title: z.string().max(255).optional(),
    markdown: z.string().max(MAX_MARKDOWN_CHARS).optional(),
    doc_role: z.enum(DOC_ROLES).nullable().optional(),
    ai_jobs: z.array(z.enum(AI_JOBS)).max(AI_JOBS.length).optional(),
    knowledge_visibility: z.enum(["internal", "shareable"]).optional(),
    folder_id: id.nullable().optional(),
    ai_cleanup_used: z.boolean().optional(),
}).strict();
const cleanupBody = z.object({ markdown: z.string().min(1).max(MAX_MARKDOWN_CHARS) }).strict();
const previewQuery = z.object({ job: z.enum(AI_JOBS) });

const docsBrainRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    hideForeignReferencesOnRoutes(fastify);

    const actorOf = (request: any) => ({ userId: request.auth.userId as string, role: request.workspace.role as string });
    const ws = (request: any): string => request.workspace.id;
    const filesCtx = (request: any) => ({ r2: fastify.r2, queues: fastify.queues, log: request.log });

    const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply);
        } catch (err) {
            if (err instanceof ImportError || err instanceof FilesError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            if (err instanceof BotError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            if (err instanceof DocsError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
            throw err;
        }
    };

    /** Reads a multipart request: the file (if any) and the text fields, in any order. */
    async function readMultipart(request: any): Promise<{ file: { name: string; bytes: Buffer } | null; fields: Record<string, string> }> {
        const max = importFileCap();
        const fields: Record<string, string> = {};
        let file: { name: string; bytes: Buffer } | null = null;
        const parts = request.parts({ limits: { fileSize: max + 1, files: 1, fields: 10, fieldSize: MAX_MARKDOWN_CHARS * 4 } });
        for await (const part of parts) {
            if (part.type === "file") {
                let bytes: Buffer;
                try {
                    bytes = await part.toBuffer();
                } catch (err: any) {
                    if (err?.code === "FST_REQ_FILE_TOO_LARGE") throw new ImportError(413, "too_large", `The file is larger than ${Math.floor(max / 1024 / 1024)} MB.`);
                    throw err;
                }
                if (part.file?.truncated || bytes.length > max) throw new ImportError(413, "too_large", `The file is larger than ${Math.floor(max / 1024 / 1024)} MB.`);
                file = { name: String(part.filename ?? "file"), bytes };
            } else fields[String(part.fieldname)] = String(part.value ?? "");
        }
        return { file, fields };
    }

    const limit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };

    fastify.get("/api/v1/docs/ai-config", async (_request: any, reply: any) =>
        reply.send({
            success: true,
            roles: DOC_ROLES,
            jobs: AI_JOBS.map((j) => ({ id: j, label: JOB_INFO[j].label, hint: JOB_INFO[j].hint, lead_facing: (LEAD_FACING_JOBS as readonly string[]).includes(j) })),
            limits: { max_upload_mb: Math.floor(importFileCap() / 1024 / 1024), max_markdown_chars: MAX_MARKDOWN_CHARS, max_pdf_pages: MAX_PDF_PAGES },
        }),
    );

    fastify.get("/api/v1/docs/bot-tag-sources", handle(async (request, reply) => {
        const q = parseWithViolations(z.object({ campaign_id: id.optional() }), request.query ?? {}, reply);
        if (!q) return;
        return reply.send({ success: true, sources: await listTagSourcesForConfig(ws(request), q.campaign_id ?? null) });
    }));

    // ----- import
    fastify.post("/api/v1/docs/import/preview", { ...limit, bodyLimit: MAX_MARKDOWN_CHARS * 4 }, handle(async (request, reply) => {
        let source: ImportSource;
        if (request.isMultipart?.()) {
            const { file } = await readMultipart(request);
            if (!file) throw new ImportError(400, "invalid_request", "No file in the request");
            source = { type: "file", name: file.name, bytes: file.bytes };
        } else {
            const b = parseWithViolations(previewJson, request.body ?? {}, reply);
            if (!b) return;
            if (b.source === "url") {
                if (!b.url) throw new ImportError(400, "invalid_request", "Add a link first.");
                source = { type: "url", url: b.url };
            } else source = { type: "paste", text: b.text ?? "" };
        }
        return reply.send({ success: true, preview: await previewImport(ws(request), actorOf(request), source) });
    }));

    fastify.post("/api/v1/docs/import/cleanup", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, handle(async (request, reply) => {
        const b = parseWithViolations(cleanupBody, request.body ?? {}, reply);
        if (!b) return;
        // AI credits (off unless switched on): one tidy is one charge
        const credited = meteredLlm(groqLlm, { workspaceId: ws(request), userId: request.auth?.userId ?? null, action: "knowledge.docs_tidy", idempotencyKey: `docs-tidy:${request.id}` });
        return reply.send({ success: true, ...(await cleanupMarkdown(actorOf(request), b.markdown, credited, request.log)) });
    }));

    fastify.post("/api/v1/docs/import/commit", { ...limit, bodyLimit: MAX_MARKDOWN_CHARS * 4 }, handle(async (request, reply) => {
        let payloadRaw: unknown;
        let file: { name: string; bytes: Buffer } | null = null;
        if (request.isMultipart?.()) {
            const m = await readMultipart(request);
            file = m.file;
            try {
                payloadRaw = JSON.parse(m.fields.payload ?? "{}");
            } catch {
                throw new ImportError(400, "invalid_request", "The import details could not be read.");
            }
        } else payloadRaw = request.body ?? {};
        const p = parseWithViolations(commitPayload, payloadRaw, reply);
        if (!p) return;
        let source: ImportSource;
        if (p.source === "file") {
            if (!file) throw new ImportError(400, "invalid_request", "No file in the request");
            source = { type: "file", name: file.name, bytes: file.bytes };
        } else if (p.source === "url") {
            if (!p.url) throw new ImportError(400, "invalid_request", "Add a link first.");
            source = { type: "url", url: p.url };
        } else source = { type: "paste", text: p.text ?? p.markdown ?? "" };
        const out = await commitImport(ws(request), actorOf(request), source, {
            title: p.title, markdown: p.markdown, doc_role: p.doc_role, ai_jobs: p.ai_jobs, knowledge_visibility: p.knowledge_visibility, folder_id: p.folder_id, ai_cleanup_used: p.ai_cleanup_used,
        }, filesCtx(request));
        return reply.code(201).send({ success: true, ...out });
    }));

    // ----- AI use of one doc
    fastify.get("/api/v1/docs/:id/ai-use", handle(async (request, reply) => {
        const p = parseWithViolations(z.object({ id }), request.params, reply);
        if (!p) return;
        return reply.send({ success: true, ...(await getAiUse(ws(request), actorOf(request), p.id)) });
    }));
    fastify.put("/api/v1/docs/:id/ai-use", handle(async (request, reply) => {
        const p = parseWithViolations(z.object({ id }), request.params, reply);
        const b = p && parseWithViolations(aiUseBody, request.body ?? {}, reply);
        if (!p || !b) return;
        return reply.send({ success: true, ...(await setAiUse(ws(request), actorOf(request), p.id, b, request.log)) });
    }));
    fastify.get("/api/v1/docs/:id/ai-preview", handle(async (request, reply) => {
        const p = parseWithViolations(z.object({ id }), request.params, reply);
        const q = p && parseWithViolations(previewQuery, request.query ?? {}, reply);
        if (!p || !q) return;
        return reply.send({ success: true, ...(await previewForJob(ws(request), actorOf(request), p.id, q.job)) });
    }));
};

export default docsBrainRoutes;
