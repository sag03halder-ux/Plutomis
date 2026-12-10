/**
 * Files service (F8): workspace-owned files in R2, a folder tree, text extraction hand-off and search indexing.
 *
 * Keys of new files are `ws/<workspace_id>/<uuid>`, generated here; the client never picks a key. A file that came in
 * through the legacy SOP upload keeps its legacy key in `storage_key`. Every query is scoped by workspace_id and every id
 * is looked up inside the workspace, so a foreign id and a missing id are the same "not found".
 */
import crypto from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { LIMITS } from "@plutomis/shared-constants";
import { registerEntityResolver } from "../lib/entity-resolvers.js";
import { recordActivity } from "./activity.service.js";
import { detectFileType, cleanFileName, extensionOf, ALLOWED_TYPES } from "../lib/file-types.js";
import { presignGetUrl, r2DeleteObject, r2PutObject, r2GetObject, type R2Config } from "../lib/r2-sign.js";
import { removeSearchDocument, upsertSearchDocument } from "./search-index.service.js";

export const FILE_SOURCES = ["upload", "email", "linkedin_chat", "agent", "sop"] as const;
export type FileSource = (typeof FILE_SOURCES)[number];

export const MAX_FOLDER_DEPTH = 8;
export const MAX_FOLDERS_PER_WORKSPACE = 500;
export const URL_TTL_SECONDS = 300;
export const PURGE_AFTER_DAYS = 30;
export const EXTRACT_JOB = "file:extract";

export class FilesError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "FilesError";
        this.status = status;
        this.code = code;
    }
}
const notFound = (what = "File") => new FilesError(404, "not_found", `${what} not found`);

// A file counts as an entity only while it is live.
registerEntityResolver("file", async (workspaceId, ids) => {
    const rows = (await query(`SELECT id FROM files WHERE workspace_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`, [workspaceId, ...ids])) as { id: string }[];
    return new Set(rows.map((r) => r.id));
});

export type FileRow = {
    id: string;
    workspace_id: string;
    folder_id: string | null;
    name: string;
    mime: string;
    size_bytes: number;
    sha256: string;
    storage_key: string;
    source: FileSource;
    source_ref: string | null;
    lead_id: string | null;
    uploaded_by: string | null;
    extracted_text_status: "pending" | "processing" | "done" | "failed" | "unsupported";
    text_chars: number | null;
    extract_error: string | null;
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
};

/** The shape the API returns. storage_key and sha256 stay server side. */
export function publicFile(r: FileRow) {
    return {
        id: r.id,
        folder_id: r.folder_id,
        name: r.name,
        mime: r.mime,
        size_bytes: Number(r.size_bytes),
        source: r.source,
        source_ref: r.source_ref,
        lead_id: r.lead_id,
        uploaded_by: r.uploaded_by,
        extracted_text_status: r.extracted_text_status,
        text_chars: r.text_chars,
        created_at: r.created_at,
        updated_at: r.updated_at,
    };
}

export type FilesContext = {
    r2: R2Config | null | undefined;
    /** BullMQ queues from the fastify instance; when absent the extraction job is not enqueued (the nightly sweep picks it up). */
    queues?: { fileExtract?: { add: (name: string, data: unknown, opts?: unknown) => Promise<unknown> } } | null;
    log?: any;
};

export const maxUploadBytes = () => LIMITS["files.max_upload_mb"].max * 1024 * 1024;
export const maxImportBytes = () => LIMITS["files.max_import_mb"].max * 1024 * 1024;

const canExtract = (mime: string) =>
    mime === "application/pdf" || mime.startsWith("text/") || /wordprocessingml|presentationml|spreadsheetml/.test(mime);

export async function getFile(workspaceId: string, id: string): Promise<FileRow | null> {
    if (!id) return null;
    return queryOne<any>("SELECT * FROM files WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1", [id, workspaceId]);
}
export async function requireFile(workspaceId: string, id: string): Promise<FileRow> {
    const f = await getFile(workspaceId, id);
    if (!f) throw notFound();
    return f;
}

async function safeActivity(workspaceId: string, userId: string | null, fileId: string, action: "created" | "updated", payload: Record<string, unknown>, log?: any) {
    try {
        await recordActivity(null, {
            workspace_id: workspaceId,
            actor_type: userId ? "user" : "system",
            actor_id: userId,
            entity: { type: "file", id: fileId },
            action,
            payload,
            source: "files",
            source_ref: `${action}:${fileId}:${crypto.randomUUID().slice(0, 8)}`,
        });
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err) }, "[files] activity not recorded");
    }
}

export async function enqueueExtract(ctx: FilesContext, workspaceId: string, fileId: string): Promise<boolean> {
    const q = ctx.queues?.fileExtract;
    if (!q) return false;
    try {
        await q.add(EXTRACT_JOB, { file_id: fileId, workspace_id: workspaceId }, { jobId: `extract-${fileId}-${Date.now()}`, removeOnComplete: true, removeOnFail: 50, attempts: 2 });
        return true;
    } catch (err: any) {
        ctx.log?.warn?.({ err: String(err?.message ?? err), fileId }, "[files] could not enqueue extraction");
        return false;
    }
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CreateFileInput = {
    workspaceId: string;
    userId: string | null;
    name: string;
    bytes: Buffer;
    source?: FileSource;
    sourceRef?: string | null;
    folderId?: string | null;
    leadId?: string | null;
    /** override of the size cap (imports use a lower one) */
    maxBytes?: number;
    /** storage key to use instead of generating one (legacy SOP objects that are already stored) */
    existingKey?: string;
};

export async function createFile(ctx: FilesContext, input: CreateFileInput): Promise<FileRow> {
    const { workspaceId } = input;
    if (!workspaceId) throw new FilesError(400, "invalid_request", "workspace is required");
    if (!ctx.r2 && !input.existingKey) throw new FilesError(503, "storage_unavailable", "Storage is not configured");
    const max = input.maxBytes ?? maxUploadBytes();
    if (input.bytes.length > max) throw new FilesError(413, "too_large", `File is larger than ${Math.floor(max / 1024 / 1024)} MB`);
    const name = cleanFileName(input.name);
    const type = detectFileType(name, input.bytes);
    if (!type.ok) {
        const msg = type.reason === "empty" ? "The file is empty" : type.reason === "content_mismatch" ? "The file content does not match its type" : "This file type is not allowed";
        throw new FilesError(type.reason === "empty" ? 400 : 415, type.reason, msg);
    }
    if (input.folderId) {
        const folder = await queryOne<any>("SELECT id FROM file_folders WHERE id = ? AND workspace_id = ? LIMIT 1", [input.folderId, workspaceId]);
        if (!folder) throw notFound("Folder");
    }
    const id = crypto.randomUUID();
    const key = input.existingKey ?? `ws/${workspaceId}/${id}`;
    const sha = crypto.createHash("sha256").update(input.bytes).digest("hex");
    if (!input.existingKey) await r2PutObject(ctx.r2!, key, input.bytes, type.mime);
    const status = canExtract(type.mime) ? "pending" : "unsupported";
    try {
        await execute(
            `INSERT INTO files (id, workspace_id, folder_id, name, mime, size_bytes, sha256, storage_key, source, source_ref, lead_id, uploaded_by, extracted_text_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, workspaceId, input.folderId ?? null, name, type.mime, input.bytes.length, sha, key, input.source ?? "upload", input.sourceRef?.slice(0, 255) ?? null, input.leadId ?? null, input.userId, status],
        );
    } catch (err) {
        if (!input.existingKey && ctx.r2) await r2DeleteObject(ctx.r2, key).catch(() => false);
        throw err;
    }
    const row = (await getFile(workspaceId, id))!;
    await upsertSearchDocument({ workspaceId, entityType: "file", entityId: id, title: name, tags: row.source, href: `/files?file=${id}` }).catch((err) => ctx.log?.warn?.({ err: String(err) }, "[files] search index"));
    await safeActivity(workspaceId, input.userId, id, "created", { name, source: row.source, size_bytes: row.size_bytes }, ctx.log);
    if (status === "pending") await enqueueExtract(ctx, workspaceId, id);
    return row;
}

// ---------------------------------------------------------------------------
// Automatic import (email attachments, LinkedIn chat attachments, agent output)
// ---------------------------------------------------------------------------

const MIN_IMAGE_BYTES = 15 * 1024; // smaller images are signature logos and tracking pixels

function withExtension(name: string, mime: string): string {
    if (extensionOf(name)) return name;
    const t = ALLOWED_TYPES.find((x) => x.mime === String(mime ?? "").toLowerCase());
    return t ? `${name}.${t.exts[0]}` : name;
}

export type ImportAttachmentInput = {
    workspace_id: string;
    source: Exclude<FileSource, "upload" | "sop">;
    source_ref: string;
    name: string;
    mime?: string;
    bytes: Buffer;
    lead_id?: string | null;
};
export type ImportResult = { imported: true; file: ReturnType<typeof publicFile>; duplicate: boolean } | { imported: false; reason: string };

/**
 * Stores one attachment received server-side. Skips (never throws for) things a user would not want: over the import size
 * cap, a type outside the allow-list, a signature-sized image, or the same bytes already imported from the same message.
 * The email and LinkedIn chat ingest call this; today neither stores attachment bytes, so nothing calls it yet.
 */
export async function importAttachment(ctx: FilesContext, input: ImportAttachmentInput): Promise<ImportResult> {
    const name = withExtension(cleanFileName(input.name || "attachment"), input.mime ?? "");
    const type = detectFileType(name, input.bytes);
    if (!type.ok) return { imported: false, reason: type.reason };
    if (input.bytes.length > maxImportBytes()) return { imported: false, reason: "too_large" };
    if (type.kind === "image" && input.bytes.length < MIN_IMAGE_BYTES) return { imported: false, reason: "tiny_image" };
    const sha = crypto.createHash("sha256").update(input.bytes).digest("hex");
    const dup = await queryOne<any>(
        "SELECT * FROM files WHERE workspace_id = ? AND sha256 = ? AND source = ? AND source_ref = ? AND deleted_at IS NULL LIMIT 1",
        [input.workspace_id, sha, input.source, input.source_ref.slice(0, 255)],
    );
    if (dup) return { imported: true, file: publicFile(dup), duplicate: true };
    try {
        const row = await createFile(ctx, {
            workspaceId: input.workspace_id,
            userId: null,
            name,
            bytes: input.bytes,
            source: input.source,
            sourceRef: input.source_ref,
            leadId: input.lead_id ?? null,
            maxBytes: maxImportBytes(),
        });
        return { imported: true, file: publicFile(row), duplicate: false };
    } catch (err: any) {
        if (err instanceof FilesError) return { imported: false, reason: err.code };
        throw err;
    }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

const escLike = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

export type ListFilesInput = {
    workspaceId: string;
    /** 'root' = top level only, an id = that folder, undefined = every folder */
    folder?: string | null;
    source?: FileSource;
    q?: string;
    /** only these files (search results); at most 50 */
    ids?: string[];
    sort?: "name" | "created" | "size";
    dir?: "asc" | "desc";
    limit?: number;
    offset?: number;
};

export async function listFiles(input: ListFilesInput): Promise<{ files: FileRow[]; total: number }> {
    const where = ["workspace_id = ?", "deleted_at IS NULL"];
    const params: (string | number)[] = [input.workspaceId];
    if (input.folder === "root") where.push("folder_id IS NULL");
    else if (input.folder) {
        where.push("folder_id = ?");
        params.push(input.folder);
    }
    if (input.source) {
        where.push("source = ?");
        params.push(input.source);
    }
    const ids = (input.ids ?? []).slice(0, 50);
    if (input.ids) {
        where.push(ids.length ? `id IN (${ids.map(() => "?").join(",")})` : "1 = 0");
        params.push(...ids);
    }
    const q = (input.q ?? "").trim().slice(0, 100);
    if (q) {
        where.push("name LIKE ?");
        params.push(`%${escLike(q)}%`);
    }
    const col = input.sort === "size" ? "size_bytes" : input.sort === "name" ? "name" : "created_at";
    const dir = input.dir === "asc" ? "ASC" : "DESC";
    const limit = Math.min(200, Math.max(1, Math.trunc(input.limit ?? 100)));
    const offset = Math.max(0, Math.trunc(input.offset ?? 0));
    const rows = (await query(`SELECT * FROM files WHERE ${where.join(" AND ")} ORDER BY ${col} ${dir}, id LIMIT ${limit} OFFSET ${offset}`, params)) as FileRow[];
    const count = (await query(`SELECT COUNT(*) AS n FROM files WHERE ${where.join(" AND ")}`, params)) as any[];
    return { files: rows, total: Number(count[0]?.n ?? rows.length) };
}

/** A short-lived link for the browser. `inline` shows the file in the page (PDF, image), `attachment` saves it. */
export function signedFileUrl(ctx: FilesContext, file: FileRow, disposition: "inline" | "attachment" = "attachment", ttlSeconds = URL_TTL_SECONDS) {
    if (!ctx.r2) throw new FilesError(503, "storage_unavailable", "Storage is not configured");
    const safe = file.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    const star = encodeURIComponent(file.name);
    const { url, expiresAt } = presignGetUrl(ctx.r2, file.storage_key, ttlSeconds, {
        contentDisposition: `${disposition}; filename="${safe}"; filename*=UTF-8''${star}`,
        contentType: file.mime,
    });
    return { url, expires_at: expiresAt.toISOString() };
}

export async function openFileStream(ctx: FilesContext, file: FileRow): Promise<Response> {
    if (!ctx.r2) throw new FilesError(503, "storage_unavailable", "Storage is not configured");
    const res = await r2GetObject(ctx.r2, file.storage_key);
    if (!res.ok || !res.body) throw new FilesError(503, "storage_error", "The file could not be read from storage");
    return res;
}

/** Extracted text of a file, from its search index row (the first 200k characters). */
export async function getFileText(workspaceId: string, fileId: string, maxChars = 20_000): Promise<string | null> {
    const row = await queryOne<any>("SELECT SUBSTRING(body, 1, ?) AS body FROM search_index WHERE workspace_id = ? AND entity_type = 'file' AND entity_id = ? LIMIT 1", [Math.max(1, Math.min(200_000, maxChars)), workspaceId, fileId]);
    return row ? (row.body ?? "") : null;
}

// ---------------------------------------------------------------------------
// Change
// ---------------------------------------------------------------------------

export async function renameFile(ctx: FilesContext, workspaceId: string, userId: string, id: string, rawName: string): Promise<FileRow> {
    const file = await requireFile(workspaceId, id);
    const name = cleanFileName(rawName);
    if (extensionOf(name) !== extensionOf(file.name)) throw new FilesError(400, "invalid_request", "The file extension cannot change");
    await execute("UPDATE files SET name = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?", [name, id, workspaceId]);
    await upsertSearchDocumentTitle(workspaceId, id, name);
    await safeActivity(workspaceId, userId, id, "updated", { renamed_from: file.name, name }, ctx.log);
    return (await requireFile(workspaceId, id));
}

async function upsertSearchDocumentTitle(workspaceId: string, id: string, name: string) {
    const norm = name.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 255);
    await execute("UPDATE search_index SET title = ?, title_norm = ?, updated_at = NOW(3) WHERE workspace_id = ? AND entity_type = 'file' AND entity_id = ?", [name.slice(0, 500), norm, workspaceId, id]);
}

export async function moveFile(ctx: FilesContext, workspaceId: string, userId: string, id: string, folderId: string | null): Promise<FileRow> {
    const file = await requireFile(workspaceId, id);
    if (folderId) {
        const folder = await queryOne<any>("SELECT id FROM file_folders WHERE id = ? AND workspace_id = ? LIMIT 1", [folderId, workspaceId]);
        if (!folder) throw notFound("Folder");
    }
    await execute("UPDATE files SET folder_id = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?", [folderId, id, workspaceId]);
    await safeActivity(workspaceId, userId, id, "updated", { moved_from: file.folder_id, folder_id: folderId }, ctx.log);
    return requireFile(workspaceId, id);
}

const ELEVATED = new Set(["owner", "admin"]);
export const canManage = (role: string | undefined, userId: string, ownerId: string | null) => ELEVATED.has(String(role)) || (ownerId !== null && ownerId === userId);

/** Soft delete: the uploader, a workspace owner or an admin. The object itself is purged after PURGE_AFTER_DAYS. */
export async function deleteFile(ctx: FilesContext, workspaceId: string, userId: string, role: string | undefined, id: string): Promise<void> {
    const file = await requireFile(workspaceId, id);
    if (!canManage(role, userId, file.uploaded_by)) throw new FilesError(403, "forbidden", "Only the uploader, an owner or an admin can delete this file");
    await safeActivity(workspaceId, userId, id, "updated", { deleted: true, name: file.name }, ctx.log);
    await execute("UPDATE files SET deleted_at = NOW(3), deleted_by = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL", [userId, id, workspaceId]);
    await removeSearchDocument({ workspaceId, entityType: "file", entityId: id });
    await execute("DELETE FROM file_chunks WHERE workspace_id = ? AND file_id = ?", [workspaceId, id]);
}

export async function reindexFile(ctx: FilesContext, workspaceId: string, id: string): Promise<FileRow> {
    const file = await requireFile(workspaceId, id);
    if (!canExtract(file.mime)) throw new FilesError(400, "invalid_request", "This file type has no text to index");
    await execute("UPDATE files SET extracted_text_status = 'pending', extract_error = NULL WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
    await enqueueExtract(ctx, workspaceId, id);
    return requireFile(workspaceId, id);
}

/** Hard-deletes objects of files soft-deleted more than PURGE_AFTER_DAYS ago. Called by the nightly job. */
export async function purgeDeletedFiles(ctx: FilesContext, limit = 200): Promise<number> {
    const rows = (await query(`SELECT id, workspace_id, storage_key FROM files WHERE deleted_at IS NOT NULL AND deleted_at < (NOW(3) - INTERVAL ${PURGE_AFTER_DAYS} DAY) LIMIT ${Math.trunc(limit)}`)) as any[];
    let purged = 0;
    for (const r of rows) {
        // A legacy key is shared with the legacy SOP flow, which deletes its own object; only ws/ keys are ours to remove.
        if (ctx.r2 && String(r.storage_key).startsWith(`ws/${r.workspace_id}/`)) {
            const ok = await r2DeleteObject(ctx.r2, r.storage_key).catch(() => false);
            if (!ok) continue;
        }
        await execute("DELETE FROM files WHERE id = ? AND workspace_id = ?", [r.id, r.workspace_id]);
        purged++;
    }
    return purged;
}

/** Best effort removal of a workspace's objects before its rows are deleted. Pages through every file row (5000 at a time), so a large workspace is covered. `onBeat` is called after each object so a caller can keep a job heartbeat fresh. */
export async function purgeWorkspaceFiles(ctx: FilesContext, workspaceId: string, onBeat?: () => void): Promise<number> {
    if (!ctx.r2) return 0;
    let n = 0;
    let after = "";
    for (let page = 0; page < 1000; page++) {
        const rows = (await query("SELECT id, storage_key FROM files WHERE workspace_id = ? AND storage_key LIKE ? AND id > ? ORDER BY id LIMIT 5000", [workspaceId, `ws/${escLike(workspaceId)}/%`, after])) as any[];
        if (rows.length === 0) break;
        for (const r of rows) {
            if (await r2DeleteObject(ctx.r2, r.storage_key).catch(() => false)) n++;
            onBeat?.();
        }
        after = rows[rows.length - 1].id;
        if (rows.length < 5000) break;
    }
    return n;
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export type FolderRow = { id: string; workspace_id: string; parent_id: string | null; name: string; created_by: string | null; created_at: string; updated_at: string };

const cleanFolderName = (raw: string) => {
    const name = String(raw ?? "").replace(/[\u0000-\u001f\u007f/\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (!name) throw new FilesError(400, "invalid_request", "Folder name is required");
    return name;
};

export async function listFolders(workspaceId: string): Promise<(FolderRow & { file_count: number })[]> {
    const rows = (await query(
        `SELECT d.*, (SELECT COUNT(*) FROM files f WHERE f.workspace_id = d.workspace_id AND f.folder_id = d.id AND f.deleted_at IS NULL) AS file_count
           FROM file_folders d WHERE d.workspace_id = ? ORDER BY d.name`,
        [workspaceId],
    )) as any[];
    return rows.map((r) => ({ ...r, file_count: Number(r.file_count) }));
}

async function folderDepth(workspaceId: string, folderId: string | null): Promise<number> {
    let depth = 0;
    let cur = folderId;
    const seen = new Set<string>();
    while (cur) {
        if (seen.has(cur)) throw new FilesError(400, "invalid_request", "Folder loop");
        seen.add(cur);
        const row = await queryOne<any>("SELECT parent_id FROM file_folders WHERE id = ? AND workspace_id = ? LIMIT 1", [cur, workspaceId]);
        if (!row) throw notFound("Folder");
        depth++;
        cur = row.parent_id;
    }
    return depth;
}

async function assertSiblingNameFree(workspaceId: string, parentId: string | null, name: string, exceptId?: string) {
    const rows = (await query(
        `SELECT id FROM file_folders WHERE workspace_id = ? AND ${parentId ? "parent_id = ?" : "parent_id IS NULL"} AND name = ?`,
        parentId ? [workspaceId, parentId, name] : [workspaceId, name],
    )) as { id: string }[];
    if (rows.some((r) => r.id !== exceptId)) throw new FilesError(409, "conflict", "A folder with that name already exists here");
}

export async function createFolder(workspaceId: string, userId: string, rawName: string, parentId: string | null): Promise<FolderRow> {
    const name = cleanFolderName(rawName);
    if ((await folderDepth(workspaceId, parentId)) >= MAX_FOLDER_DEPTH) throw new FilesError(400, "invalid_request", `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep`);
    const count = (await query("SELECT COUNT(*) AS n FROM file_folders WHERE workspace_id = ?", [workspaceId])) as any[];
    if (Number(count[0]?.n ?? 0) >= MAX_FOLDERS_PER_WORKSPACE) throw new FilesError(400, "limit_reached", `A workspace can have ${MAX_FOLDERS_PER_WORKSPACE} folders`);
    await assertSiblingNameFree(workspaceId, parentId, name);
    const id = crypto.randomUUID();
    await execute("INSERT INTO file_folders (id, workspace_id, parent_id, name, created_by) VALUES (?, ?, ?, ?, ?)", [id, workspaceId, parentId, name, userId]);
    return (await queryOne<any>("SELECT * FROM file_folders WHERE id = ? AND workspace_id = ?", [id, workspaceId]))!;
}

async function requireFolder(workspaceId: string, id: string): Promise<FolderRow> {
    const f = await queryOne<any>("SELECT * FROM file_folders WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    if (!f) throw notFound("Folder");
    return f;
}

export async function updateFolder(workspaceId: string, id: string, patch: { name?: string; parentId?: string | null }): Promise<FolderRow> {
    const folder = await requireFolder(workspaceId, id);
    const name = patch.name !== undefined ? cleanFolderName(patch.name) : folder.name;
    const parentId = patch.parentId !== undefined ? patch.parentId : folder.parent_id;
    if (parentId !== folder.parent_id) {
        if (parentId === id) throw new FilesError(400, "invalid_request", "A folder cannot be moved into itself");
        // the new parent must not be inside this folder
        let cur = parentId;
        const seen = new Set<string>();
        while (cur) {
            if (cur === id) throw new FilesError(400, "invalid_request", "A folder cannot be moved into its own subfolder");
            if (seen.has(cur)) break;
            seen.add(cur);
            const up = await queryOne<any>("SELECT parent_id FROM file_folders WHERE id = ? AND workspace_id = ? LIMIT 1", [cur, workspaceId]);
            if (!up) throw notFound("Folder");
            cur = up.parent_id;
        }
        if ((await folderDepth(workspaceId, parentId)) >= MAX_FOLDER_DEPTH) throw new FilesError(400, "invalid_request", `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep`);
    }
    await assertSiblingNameFree(workspaceId, parentId, name, id);
    await execute("UPDATE file_folders SET name = ?, parent_id = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?", [name, parentId, id, workspaceId]);
    return requireFolder(workspaceId, id);
}

export async function deleteFolder(workspaceId: string, userId: string, role: string | undefined, id: string): Promise<void> {
    const folder = await requireFolder(workspaceId, id);
    if (!canManage(role, userId, folder.created_by)) throw new FilesError(403, "forbidden", "Only the creator, an owner or an admin can delete this folder");
    const kids = (await query("SELECT (SELECT COUNT(*) FROM file_folders WHERE workspace_id = ? AND parent_id = ?) + (SELECT COUNT(*) FROM files WHERE workspace_id = ? AND folder_id = ? AND deleted_at IS NULL) AS n", [workspaceId, id, workspaceId, id])) as any[];
    if (Number(kids[0]?.n ?? 0) > 0) throw new FilesError(409, "conflict", "The folder is not empty");
    await execute("UPDATE files SET folder_id = NULL WHERE folder_id = ? AND workspace_id = ?", [id, workspaceId]); // only soft-deleted files are left in it
    await execute("DELETE FROM file_folders WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
}

// ---------------------------------------------------------------------------
// Legacy SOP objects (uploaded through /storage/:bucketId/upload, key `<bucket>/<id>`)
// ---------------------------------------------------------------------------

async function legacySopFile(workspaceId: string, bucketId: string, fileId: string): Promise<FileRow | null> {
    return queryOne<any>("SELECT * FROM files WHERE workspace_id = ? AND source = 'sop' AND storage_key = ? AND deleted_at IS NULL LIMIT 1", [workspaceId, `${bucketId}/${fileId}`]);
}

/** The SOP indexer learns the document's real name after the upload: show it on the Files page. */
export async function nameLegacySopFile(workspaceId: string, bucketId: string, fileId: string, rawName: string): Promise<void> {
    const file = await legacySopFile(workspaceId, bucketId, fileId);
    if (!file) return;
    let name = cleanFileName(rawName);
    if (extensionOf(name) !== "pdf") name = `${name}.pdf`;
    await execute("UPDATE files SET name = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?", [name, file.id, workspaceId]);
    await upsertSearchDocumentTitle(workspaceId, file.id, name);
}

/** The SOP document was deleted through the legacy routes: take its file row out of the Files page and the index. */
export async function forgetLegacySopFile(workspaceId: string, bucketId: string, fileId: string): Promise<void> {
    const file = await legacySopFile(workspaceId, bucketId, fileId);
    if (!file) return;
    await execute("UPDATE files SET deleted_at = NOW(3) WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL", [file.id, workspaceId]);
    await removeSearchDocument({ workspaceId, entityType: "file", entityId: file.id });
    await execute("DELETE FROM file_chunks WHERE workspace_id = ? AND file_id = ?", [workspaceId, file.id]);
}
