/**
 * Ownership of objects uploaded through the legacy `/api/v1/storage/:bucketId/upload` route (SOP PDFs, post images,
 * brand assets). Before migration 37 nothing recorded who uploaded what, so download and delete accepted any
 * `bucketId/fileId` from any signed-in user. Now every upload writes a `storage_objects` row and every download or
 * delete asks it.
 *
 * Objects older than the migration are registered by its backfill (from the campaigns and posts that reference them).
 * An object with no row is owned by nobody: it cannot be downloaded or deleted through the API. A foreign object and a
 * missing one are the same answer (404).
 */
import { execute, queryOne } from "@plutomis/db";

/** Buckets are key prefixes in one R2 bucket. `ws` is reserved for the Files service (`ws/<workspace_id>/<uuid>`). */
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RESERVED_BUCKETS = new Set(["ws"]);

/** Brand assets are served to anyone through the public /view route already, so any signed-in member may read them. */
export const PUBLIC_READ_BUCKETS = new Set(["brand"]);

export function isValidBucketId(bucketId: unknown): bucketId is string {
    return typeof bucketId === "string" && BUCKET_RE.test(bucketId) && !RESERVED_BUCKETS.has(bucketId);
}

/** The bucket SOP documents are uploaded to (same resolution the SOP indexer uses). */
export function sopBucketId(): string {
    return process.env.SOP_BUCKET_ID || process.env.R2_SOP_BUCKET_ID || "sop";
}

/**
 * Object ids come from the client (a header or a multipart filename) and end up in the object key, so they are made safe:
 * letters, digits, dot, dash and underscore only, never starting with a dot, and no "..".
 */
export function sanitizeObjectId(raw: string): string {
    const cleaned = String(raw ?? "")
        .replace(/[^A-Za-z0-9._-]/g, "_")
        .replace(/\.{2,}/g, "_")
        .replace(/^\.+/, "_")
        .slice(-200);
    return cleaned || "file";
}

export type RegisterResult = "created" | "same_workspace" | "conflict";

/** Claims `bucket/fileId` for the workspace. A different workspace's claim is a conflict (the upload is refused). */
export async function registerStorageObject(input: {
    bucketId: string;
    fileId: string;
    workspaceId: string;
    userId?: string | null;
    sizeBytes?: number | null;
}): Promise<RegisterResult> {
    const res = (await execute(
        `INSERT IGNORE INTO storage_objects (bucket_id, file_id, workspace_id, uploaded_by, size_bytes) VALUES (?, ?, ?, ?, ?)`,
        [input.bucketId, input.fileId, input.workspaceId, input.userId ?? null, input.sizeBytes ?? null],
    )) as any;
    if (Number(res?.affectedRows ?? 0) > 0) return "created";
    const row = await queryOne<any>("SELECT workspace_id FROM storage_objects WHERE bucket_id = ? AND file_id = ?", [input.bucketId, input.fileId]);
    return row?.workspace_id === input.workspaceId ? "same_workspace" : "conflict";
}

export async function releaseStorageObject(bucketId: string, fileId: string, workspaceId: string): Promise<void> {
    await execute("DELETE FROM storage_objects WHERE bucket_id = ? AND file_id = ? AND workspace_id = ?", [bucketId, fileId, workspaceId]);
}

/** True only when the object is registered to this workspace. */
export async function workspaceOwnsStorageObject(bucketId: string, fileId: string, workspaceId: string): Promise<boolean> {
    if (!workspaceId || !isValidBucketId(bucketId) || !fileId) return false;
    const row = await queryOne<any>("SELECT workspace_id FROM storage_objects WHERE bucket_id = ? AND file_id = ? LIMIT 1", [bucketId, fileId]);
    return Boolean(row) && row.workspace_id === workspaceId;
}

/** Download rule: registered to the workspace, or a public-read bucket. */
export async function canReadStorageObject(bucketId: string, fileId: string, workspaceId: string): Promise<boolean> {
    if (PUBLIC_READ_BUCKETS.has(bucketId)) return true;
    return workspaceOwnsStorageObject(bucketId, fileId, workspaceId);
}
