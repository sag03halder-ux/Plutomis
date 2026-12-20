import { execute } from "@plutomis/db";
import { deleteR2Object, downloadR2Object } from "./r2-storage.js";
import { buildAndStoreSOPVectors } from "./rag.js";
export async function indexSOPDocument(_db, r2, input, log) {
    const fileId = input.file_id ?? input.fileId;
    const fileName = input.file_name ?? input.fileName ?? input.title ?? "Unknown Document";
    const bucketId = input.bucket_id ??
        input.bucketId ??
        process.env.SOP_BUCKET_ID ??
        process.env.R2_SOP_BUCKET_ID ??
        "sop";
    const userId = input.user_id ?? input.userId ?? null;
    const campaignId = input.campaign_id ?? input.campaignId ?? null;
    const workspaceId = input.workspace_id ?? input.workspaceId ?? null;
    if (input.test_mode === true || input.test_mode === "true") {
        return {
            success: true,
            test_mode: true,
            message: "Test mode — body parsed, RAG skipped",
            parsed_payload: { file_id: fileId, file_name: fileName, bucket_id: bucketId },
        };
    }
    if (!fileId && !input.content) {
        throw new Error("file_id (or fileId) or content is required");
    }
    const documentId = fileId ?? `text_${crypto.randomUUID()}`;
    let pdfBuffer;
    let plainText = input.content;
    if (!plainText && fileId) {
        if (!r2) {
            throw new Error("File storage is not configured, so the document cannot be read.");
        }
        log.info({ bucketId, fileId }, "[INDEX_SOP] Downloading from R2");
        try {
            pdfBuffer = await downloadR2Object(r2, bucketId, fileId);
        }
        catch (err) {
            // The PDF is removed from storage once it is indexed, so a second index of the same id cannot read it.
            if (/\(404\)/.test(String(err instanceof Error ? err.message : err))) {
                throw new Error("The original PDF is no longer stored, so this document cannot be indexed again. Upload it again.");
            }
            throw err;
        }
    }
    // Scoped to the workspace (migration 37 adds the column): re-indexing one workspace's document never touches another's.
    // Done after the download so a document whose PDF cannot be read keeps the chunks it has.
    await execute("DELETE FROM sop_chunks WHERE document_id = ? AND workspace_id <=> ?", [documentId, workspaceId]).catch(() => undefined);
    const result = await buildAndStoreSOPVectors({
        fileId: documentId,
        fileName,
        pdfBuffer,
        plainText,
        userId,
        campaignId,
        workspaceId,
    }, log, _db);
    // The PDF is not needed any more: its text is in sop_chunks (retrieval reads it from there) and its vectors are stored.
    // The storage_objects row stays (it is the ownership and list record). Only when every chunk was stored; a failure
    // to delete never fails the index, it is reported as a warning.
    const warnings = [];
    let originalFileRemoved = false;
    if (pdfBuffer && r2 && result.chunks > 0 && result.chunks_stored === result.chunks) {
        try {
            originalFileRemoved = await deleteR2Object(r2, bucketId, fileId);
            if (!originalFileRemoved)
                warnings.push("The PDF was indexed but could not be removed from storage.");
        }
        catch (err) {
            warnings.push("The PDF was indexed but could not be removed from storage.");
            log.warn({ fileId, bucketId, error: err instanceof Error ? err.message : String(err) }, "[INDEX_SOP] R2 delete after indexing failed");
        }
    }
    else if (pdfBuffer) {
        warnings.push("Some text could not be saved, so the PDF was kept in storage.");
    }
    return {
        success: true,
        chunks_indexed: result.chunks,
        chunks: result.chunks,
        chunk_count: result.total_chunks,
        total_chunks: result.total_chunks,
        document_name: result.document_name,
        document_id: result.document_id,
        original_file_removed: originalFileRemoved,
        warnings,
    };
}
