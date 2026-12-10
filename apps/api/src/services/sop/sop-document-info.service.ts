import { queryOne } from "@plutomis/db";

export type SopDocumentInfo = { id: string; name: string; size_bytes: number; chunk_count: number };

/**
 * What the campaign screen shows for an indexed SOP document (name, size, chunks). It reads the database only: the original
 * PDF is removed from storage once it is indexed, so the old way (opening the download link) no longer works for new documents.
 * The caller has already checked that the workspace owns the storage_objects row.
 */
export async function getSopDocumentInfo(workspaceId: string, bucketId: string, fileId: string): Promise<SopDocumentInfo> {
    const obj = await queryOne<any>("SELECT size_bytes FROM storage_objects WHERE bucket_id = ? AND file_id = ? AND workspace_id = ? LIMIT 1", [bucketId, fileId, workspaceId]);
    const chunks = await queryOne<any>("SELECT MAX(document_name) AS name, COUNT(*) AS cnt FROM sop_chunks WHERE document_id = ? AND workspace_id = ?", [fileId, workspaceId]);
    const file = await queryOne<any>("SELECT name FROM files WHERE workspace_id = ? AND source = 'sop' AND storage_key = ? AND deleted_at IS NULL LIMIT 1", [workspaceId, `${bucketId}/${fileId}`]);
    return {
        id: fileId,
        name: String(file?.name ?? chunks?.name ?? `${fileId}.pdf`),
        size_bytes: Number(obj?.size_bytes ?? 0),
        chunk_count: Number(chunks?.cnt ?? 0),
    };
}
