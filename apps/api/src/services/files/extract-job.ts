/**
 * The `file-extract` queue job: download the object, extract its text, store the chunks and index it for search.
 * Low concurrency on purpose (PDF parsing is CPU and memory heavy). Every step is scoped by the workspace in the job
 * data, and a file deleted while the job runs is left out of the index.
 */
import crypto from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { r2GetObjectBuffer, type R2Config } from "../../lib/r2-sign.js";
import { chunkText } from "../sop/rag.js";
import { removeSearchDocument, upsertSearchDocument, MAX_BODY_CHARS } from "../search-index.service.js";
import { extractFileText } from "./extract.js";

export type ExtractJobData = { file_id: string; workspace_id: string };

const CHUNK_INSERT_BATCH = 100;

async function setStatus(fileId: string, workspaceId: string, status: string, fields: { chars?: number | null; error?: string | null } = {}) {
    await execute("UPDATE files SET extracted_text_status = ?, text_chars = ?, extract_error = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?", [
        status,
        fields.chars ?? null,
        fields.error ? fields.error.slice(0, 250) : null,
        fileId,
        workspaceId,
    ]);
}

export async function runFileExtract(
    r2: R2Config | null | undefined,
    data: ExtractJobData,
    log?: any,
    /** test seam: where the bytes come from */
    download: (key: string) => Promise<Buffer> = (key) => r2GetObjectBuffer(r2!, key),
): Promise<{ status: string; chunks?: number }> {
    const { file_id: fileId, workspace_id: workspaceId } = data;
    if (!fileId || !workspaceId) throw new Error("file_id and workspace_id are required");
    const file = await queryOne<any>("SELECT * FROM files WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1", [fileId, workspaceId]);
    if (!file) return { status: "skipped" };
    await setStatus(fileId, workspaceId, "processing");
    try {
        const bytes = await download(file.storage_key);
        const result = await extractFileText({ name: file.name, mime: file.mime, bytes });
        if (result.status === "unsupported") {
            await setStatus(fileId, workspaceId, "unsupported");
            return { status: "unsupported" };
        }
        if (!result.text) {
            await setStatus(fileId, workspaceId, "unsupported", { error: "No text found (scanned or empty)" });
            return { status: "unsupported" };
        }
        const chunks = chunkText(result.text, 1000, 200);
        await execute("DELETE FROM file_chunks WHERE workspace_id = ? AND file_id = ?", [workspaceId, fileId]);
        for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
            const slice = chunks.slice(i, i + CHUNK_INSERT_BATCH);
            await execute(
                `INSERT INTO file_chunks (id, workspace_id, file_id, chunk_index, text) VALUES ${slice.map(() => "(?, ?, ?, ?, ?)").join(",")}`,
                slice.flatMap((c, j) => [crypto.randomUUID(), workspaceId, fileId, i + j, c.text]),
            );
        }
        const stillThere = await queryOne<any>("SELECT id FROM files WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1", [fileId, workspaceId]);
        if (!stillThere) {
            await execute("DELETE FROM file_chunks WHERE workspace_id = ? AND file_id = ?", [workspaceId, fileId]);
            await removeSearchDocument({ workspaceId, entityType: "file", entityId: fileId });
            return { status: "skipped" };
        }
        await upsertSearchDocument({
            workspaceId,
            entityType: "file",
            entityId: fileId,
            title: file.name,
            body: result.text.slice(0, MAX_BODY_CHARS),
            tags: file.source,
            href: `/files?file=${fileId}`,
        });
        await setStatus(fileId, workspaceId, "done", { chars: result.text.length });
        return { status: "done", chunks: chunks.length };
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err), fileId }, "[files] extraction failed");
        await setStatus(fileId, workspaceId, "failed", { error: String(err?.message ?? err) });
        return { status: "failed" };
    }
}
