import { queryOne, execute } from "@plutomis/db";
import { deleteR2Object } from "./r2-storage.js";
import { deleteDocumentVectors, deleteDocumentVectorsBySearch } from "./rag.js";
export async function deleteSOPDocument(_db, r2, input, log) {
    const fileId = input.file_id ?? input.fileId ?? input.sop_id;
    if (!fileId) {
        throw new Error("file_id, fileId, or sop_id is required");
    }
    const bucketId = input.bucket_id ??
        input.bucketId ??
        process.env.SOP_BUCKET_ID ??
        process.env.R2_SOP_BUCKET_ID ??
        "sop";
    let totalChunks = input.total_chunks ??
        input.totalChunks ??
        input.chunk_count ??
        input.chunkCount;
    if (totalChunks === undefined || totalChunks === null) {
        const row = await queryOne("SELECT COUNT(*) as cnt FROM sop_chunks WHERE document_id = ? AND (workspace_id = ? OR workspace_id IS NULL)", [fileId, input.workspace_id ?? null]);
        totalChunks = Number(row?.cnt ?? 0);
    }
    let vectorResult;
    if (totalChunks > 0) {
        vectorResult = await deleteDocumentVectors(fileId, totalChunks, log);
    }
    else {
        vectorResult = await deleteDocumentVectorsBySearch(fileId, log);
    }
    await execute("DELETE FROM sop_chunks WHERE document_id = ? AND (workspace_id = ? OR workspace_id IS NULL)", [fileId, input.workspace_id ?? null]);
    let storageDeleted = false;
    const shouldDeleteStorage = input.delete_storage !== false;
    if (shouldDeleteStorage && r2) {
        try {
            storageDeleted = await deleteR2Object(r2, bucketId, fileId);
            log.info({ fileId, bucketId }, "[DELETE_SOP] R2 object removed");
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            log.warn({ fileId, error: msg }, "[DELETE_SOP] R2 delete failed");
        }
    }
    const warnings = [
        ...("warning" in vectorResult && vectorResult.warning ? [vectorResult.warning] : []),
        ...(!storageDeleted && shouldDeleteStorage ? ["Storage file deletion failed or skipped"] : []),
    ].filter(Boolean);
    return {
        success: vectorResult.success,
        file_id: fileId,
        sop_id: fileId,
        vectors_deleted: vectorResult.deleted_count ?? 0,
        storage_deleted: storageDeleted,
        vector_deletion_result: vectorResult,
        warnings,
    };
}
