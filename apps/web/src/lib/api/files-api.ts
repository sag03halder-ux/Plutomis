/**
 * Files and workspace search. The workspace travels as `x-workspace-id` (see api-context.ts).
 * Server contract: appwrite-functions/api-server/src/routes/files and routes/search.
 */

import { API_URL } from "../auth-api";
import { ApiError, apiJson } from "./http";
import { getAuthHeader } from "./api-context";

export type FileSource = "upload" | "email" | "linkedin_chat" | "agent" | "sop";
export type TextStatus = "pending" | "processing" | "done" | "failed" | "unsupported";

export interface WorkspaceFile {
  id: string;
  folder_id: string | null;
  name: string;
  mime: string;
  size_bytes: number;
  source: FileSource;
  source_ref: string | null;
  lead_id: string | null;
  uploaded_by: string | null;
  extracted_text_status: TextStatus;
  text_chars: number | null;
  created_at: string;
  updated_at: string;
}

export interface FileUsage {
  templates: number;
  campaign_steps: number;
  queued_emails: number;
  is_pitch_deck: boolean;
  /** messages that attach "the current pitch deck" (only counted when this file is the current deck) */
  deck_messages: number;
}

export interface FileFolder {
  id: string;
  parent_id: string | null;
  name: string;
  created_by: string | null;
  file_count: number;
}

export interface FilesConfig {
  max_upload_mb: number;
  allowed_extensions: string[];
}

export interface ListFilesParams {
  /** "root" = top level only, an id = that folder, undefined = every folder */
  folder?: string;
  source?: FileSource;
  q?: string;
  /** comma separated file ids (search results), at most 50 */
  ids?: string;
  sort?: "name" | "created" | "size";
  dir?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

const qs = (params: Record<string, string | number | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
};

export const filesApi = {
  config: (signal?: AbortSignal) => apiJson<FilesConfig & { success: boolean }>("/api/v1/files/config", { signal }),

  list: (params: ListFilesParams, signal?: AbortSignal) =>
    apiJson<{ files: WorkspaceFile[]; total: number }>(`/api/v1/files${qs({ ...params })}`, { signal }),

  get: (id: string) => apiJson<{ file: WorkspaceFile }>(`/api/v1/files/${encodeURIComponent(id)}`),

  /** A signed link that works for five minutes. `inline` shows the file in the page, `attachment` saves it. */
  url: (id: string, disposition: "inline" | "attachment") =>
    apiJson<{ url: string; expires_at: string }>(`/api/v1/files/${encodeURIComponent(id)}/url${qs({ disposition })}`),

  text: (id: string, max = 20000, signal?: AbortSignal) =>
    apiJson<{ status: TextStatus; text: string; truncated: boolean }>(`/api/v1/files/${encodeURIComponent(id)}/text${qs({ max })}`, { signal }),

  update: (id: string, patch: { name?: string; folder_id?: string | null }) =>
    apiJson<{ file: WorkspaceFile }>(`/api/v1/files/${encodeURIComponent(id)}`, { method: "PATCH", body: patch }),

  remove: (id: string) => apiJson<{ success: true }>(`/api/v1/files/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /** Where a file is attached to outgoing messages (templates, campaign steps, queued emails, the pitch deck). Read only; it never blocks a delete. */
  usage: (id: string, signal?: AbortSignal) => apiJson<{ success: true; usage: FileUsage }>(`/api/v1/files/${encodeURIComponent(id)}/usage`, { signal }).then((r) => r.usage),

  reindex: (id: string) => apiJson<{ file: WorkspaceFile }>(`/api/v1/files/${encodeURIComponent(id)}/reindex`, { method: "POST", body: {} }),

  folders: (signal?: AbortSignal) => apiJson<{ folders: FileFolder[] }>("/api/v1/files/folders", { signal }),
  createFolder: (name: string, parent_id: string | null) =>
    apiJson<{ folder: FileFolder }>("/api/v1/files/folders", { method: "POST", body: { name, parent_id } }),
  updateFolder: (id: string, patch: { name?: string; parent_id?: string | null }) =>
    apiJson<{ folder: FileFolder }>(`/api/v1/files/folders/${encodeURIComponent(id)}`, { method: "PATCH", body: patch }),
  removeFolder: (id: string) => apiJson<{ success: true }>(`/api/v1/files/folders/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/**
 * Upload one file with progress (fetch cannot report upload progress, XMLHttpRequest can).
 * Resolves with the stored file, rejects with an ApiError carrying the server's message.
 */
export function uploadFile(
  file: File,
  opts: { folderId?: string | null; onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<WorkspaceFile> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}/api/v1/files${qs({ folder_id: opts.folderId ?? undefined })}`);
    xhr.withCredentials = true;
    for (const [k, v] of Object.entries(getAuthHeader())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError("Network error. Check your connection and try again.", 0));
    xhr.onabort = () => reject(new ApiError("Upload cancelled", 0));
    xhr.onload = () => {
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.file) {
        opts.onProgress?.(1);
        resolve(body.file as WorkspaceFile);
        return;
      }
      const raw = body?.error;
      reject(new ApiError((typeof raw === "string" ? raw : raw?.message) || `Upload failed (${xhr.status})`, xhr.status));
    };
    opts.signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

// ---------------------------------------------------------------------------
// Workspace search
// ---------------------------------------------------------------------------

export interface SearchResult {
  type: string;
  id: string;
  title: string;
  snippet: string | null;
  tags: string | null;
  href: string;
  updated_at: string | null;
  score: number;
  /** people only: campaigns and lead records of the person in the tracker */
  meta?: { campaigns: number; leads: number };
}
export interface SearchGroup {
  type: string;
  label: string;
  total: number;
  results: SearchResult[];
}

export function searchWorkspace(
  params: { q: string; types?: string[]; mode?: "auto" | "name" | "text"; limit?: number },
  signal?: AbortSignal,
): Promise<{ groups: SearchGroup[] }> {
  return apiJson<{ groups: SearchGroup[] }>(
    `/api/v1/search${qs({ q: params.q, types: params.types?.join(","), mode: params.mode, limit: params.limit })}`,
    { signal },
  );
}
