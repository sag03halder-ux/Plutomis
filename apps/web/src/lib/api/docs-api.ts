/**
 * Docs API client (api-server routes under /api/v1/docs). Doc content is TipTap JSON; the server derives the
 * markdown copy. A save sends the version it started from: a 409 carries the current doc in `current`.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import { ApiError, apiJson } from "./http";
import type { AiJob, AudienceScope, DocRole, KnowledgeVisibility } from "../docs-ai";

export type DocVisibility = "workspace" | "private";

export interface DocFolder {
  id: string;
  parent_id: string | null;
  name: string;
  position: number;
}

export interface DocListItem {
  id: string;
  folder_id: string | null;
  title: string;
  icon: string | null;
  position: number;
  visibility: DocVisibility;
  /** Company Brain (migration 66) */
  doc_role?: DocRole | null;
  ai_jobs?: AiJob[];
  created_by: string;
  archived_at: string | null;
  updated_at: string;
}

export interface DocTree {
  folders: DocFolder[];
  docs: DocListItem[];
}

/** TipTap JSON */
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}

export interface DocMeta {
  id: string;
  folder_id: string | null;
  title: string;
  icon: string | null;
  version: number;
  content_hash: string;
  visibility: DocVisibility;
  agent_visible: boolean;
  doc_role?: DocRole | null;
  ai_jobs?: AiJob[];
  knowledge_visibility?: KnowledgeVisibility;
  created_by: string;
  updated_by: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  can_edit: boolean;
  can_delete: boolean;
  /** the server has live co-editing switched on (migration 63) */
  live_enabled?: boolean;
  /** size of the doc's content in bytes when it was loaded (the server's measure) */
  size_bytes?: number;
}

export interface DocRefInfo {
  type: string;
  id: string;
  label: string | null;
  href: string | null;
  available: boolean;
}

export interface DocBacklink {
  type: string;
  id: string;
  label: string | null;
  href: string | null;
  kind: string;
}

export interface DocVersionItem {
  id: string;
  version: number;
  kind: "auto" | "manual" | "before_restore" | "before_suggestion";
  title?: string;
  summary: string | null;
  created_by_type: "user" | "agent" | "system";
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface DocDetail {
  doc: DocMeta & { content_json: DocNode };
  refs: DocRefInfo[];
  backlinks: DocBacklink[];
  versions: DocVersionItem[];
  open_suggestions: number;
}

export interface DocSuggestion {
  id: string;
  status: "open" | "accepted" | "rejected" | "stale";
  mode: "replace_all" | "replace_blocks";
  from_block: number | null;
  to_block: number | null;
  summary: string | null;
  proposed_by_type: "user" | "agent";
  proposed_by_name: string;
  created_at: string;
  resolved_at: string | null;
  proposed_md: string;
  /** What the proposal replaces, as markdown. Only set while the suggestion is open. */
  original_md: string | null;
}

export interface MentionTarget {
  type: string;
  id: string;
  label: string;
  icon: string | null;
}

// ---------------------------------------------------------------------------
// Company Brain: AI use of a doc, and SOP import (migration 66)
// ---------------------------------------------------------------------------

export interface AudienceTag {
  scope: AudienceScope;
  tag_text: string;
  entity_id: string | null;
}

export interface DocAiUse {
  doc_id: string;
  doc_role: DocRole | null;
  ai_jobs: AiJob[];
  knowledge_visibility: KnowledgeVisibility;
  audience_tags: AudienceTag[];
  can_edit: boolean;
  can_set_lead_facing: boolean;
  /** why no AI job can read the doc right now (private, hidden from AI, archived) */
  blocked: string[];
  quotable_to_leads: boolean;
  version: number;
  used_by: { job: AiJob; label: string; last_used_at: string | null; last_version: number | null; use_count: number }[];
  imports: { id: string; source_type: string; file_name: string | null; source_url: string | null; size_bytes: number; file_id: string | null; warnings: string[]; created_at: string }[];
}

export interface DocAiUseInput {
  doc_role?: DocRole | null;
  ai_jobs?: AiJob[];
  knowledge_visibility?: KnowledgeVisibility;
  audience_tags?: { scope: AudienceScope; tag_text: string; entity_id?: string | null }[];
}

export interface DocAiPreview {
  job: AiJob;
  label: string;
  readable: boolean;
  reasons: string[];
  version: number;
  quotable_to_leads: boolean;
  from_cache: boolean;
  chunk_count: number;
  truncated: boolean;
  chunks: { index: number; heading_path: string; text: string }[];
}

export type ImportSourceKind = "pdf" | "docx" | "markdown" | "text" | "paste" | "url";

export interface ImportPreview {
  source_type: ImportSourceKind;
  file_name: string | null;
  source_url: string | null;
  size_bytes: number;
  suggested_title: string;
  markdown: string;
  warnings: string[];
  stats: { chars: number; pages: number | null; tables: number; images_skipped: number; truncated: boolean };
  suggested_role: DocRole;
  default_jobs: AiJob[];
  hinted_jobs: AiJob[];
}

export type ImportSourceInput = { kind: "file"; file: File } | { kind: "paste"; text: string } | { kind: "url"; url: string };

export interface ImportCommitInput {
  title?: string;
  markdown?: string;
  doc_role?: DocRole | null;
  ai_jobs?: AiJob[];
  knowledge_visibility?: KnowledgeVisibility;
  folder_id?: string | null;
  ai_cleanup_used?: boolean;
}

export interface ImportCleanupResult {
  markdown: string;
  accepted: boolean;
  diff: { op: "same" | "add" | "del"; text: string }[];
  warnings: string[];
  changed_lines: number;
  /** a long document is tidied in parts: how many parts, how many passed every check, how many kept their original text */
  pieces_total?: number;
  pieces_accepted?: number;
  pieces_rejected?: number;
}

export interface BotTagSource {
  doc_id: string;
  title: string;
  classification: "shareable" | "internal";
  jobs: AiJob[];
  attached_explicitly: boolean;
  excluded: boolean;
  campaign_row_enabled: boolean | null;
}

export interface DocsAiConfig {
  roles: DocRole[];
  jobs: { id: AiJob; label: string; hint: string; lead_facing: boolean }[];
  limits: { max_upload_mb: number; max_markdown_chars: number; max_pdf_pages: number };
}

async function sendImport<T>(path: string, source: ImportSourceInput, payload: Record<string, unknown> | null): Promise<T> {
  const headers: Record<string, string> = { ...getAuthHeader() };
  let body: BodyInit;
  if (source.kind === "file") {
    const form = new FormData();
    if (payload) form.append("payload", JSON.stringify({ source: "file", ...payload }));
    form.append("file", source.file, source.file.name);
    body = form;
  } else {
    headers["Content-Type"] = "application/json";
    const base = source.kind === "paste" ? { source: "paste", text: source.text } : { source: "url", url: source.url };
    body = JSON.stringify({ ...base, ...(payload ?? {}) });
  }
  const response = await fetch(`${API_URL}${path}`, { method: "POST", credentials: "include", headers, body });
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.success === false) {
    const raw = json?.error;
    throw new ApiError((typeof raw === "string" ? raw : raw?.message) || `Request failed (${response.status})`, response.status, typeof raw?.code === "string" ? raw.code : null, json);
  }
  return json as T;
}

export type SaveResult =
  | { ok: true; version: number; content_hash: string; changed: boolean }
  | { ok: false; conflict: DocDetail };

const base = "/api/v1/docs";

export const docsApi = {
  tree: (includeArchived = false, signal?: AbortSignal) =>
    apiJson<DocTree & { success: true }>(`${base}/tree${includeArchived ? "?include_archived=1" : ""}`, { signal }),

  /** One-use ticket for the live editing WebSocket. `{ enabled: false }` means: use the autosave editor. */
  liveTicket: (id: string) =>
    apiJson<{ success: true; enabled: boolean; ticket?: string; expires_at?: string; mode?: "edit" | "view"; path?: string; user?: { id: string; name: string } }>(
      `${base}/${id}/live-ticket`,
      { method: "POST", body: {} },
    ),

  get: (id: string, signal?: AbortSignal) => apiJson<DocDetail & { success: true }>(`${base}/${id}`, { signal }),

  create: (input: { title?: string; icon?: string | null; folder_id?: string | null; markdown?: string; visibility?: DocVisibility }) =>
    apiJson<{ doc: { id: string; version: number } }>(base, { method: "POST", body: input }),

  /** Save with optimistic concurrency. A 409 resolves to { ok: false, conflict } instead of throwing. */
  async save(id: string, input: { version: number; content_json?: DocNode; title?: string }): Promise<SaveResult> {
    const response = await fetch(`${API_URL}${base}/${id}`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...getAuthHeader() },
      body: JSON.stringify(input),
    });
    const json = await response.json().catch(() => null);
    if (response.status === 409 && json?.error?.code === "stale" && json.current) return { ok: false, conflict: json.current as DocDetail };
    if (!response.ok || json?.success === false) {
      const raw = json?.error;
      throw new ApiError((typeof raw === "string" ? raw : raw?.message) || `Request failed (${response.status})`, response.status);
    }
    return { ok: true, version: json.version, content_hash: json.content_hash, changed: !!json.changed };
  },

  patch: (id: string, input: { title?: string; icon?: string | null; folder_id?: string | null; position?: number; visibility?: DocVisibility; agent_visible?: boolean }) =>
    apiJson<{ id: string }>(`${base}/${id}`, { method: "PATCH", body: input }),

  archive: (id: string, archived: boolean) => apiJson<{ id: string }>(`${base}/${id}/archive`, { method: "POST", body: { archived } }),
  remove: (id: string) => apiJson<{ id: string }>(`${base}/${id}`, { method: "DELETE" }),
  duplicate: (id: string) => apiJson<{ doc: { id: string } }>(`${base}/${id}/duplicate`, { method: "POST", body: {} }),

  async exportMarkdown(id: string): Promise<{ filename: string; text: string }> {
    const response = await fetch(`${API_URL}${base}/${id}/export`, { credentials: "include", headers: getAuthHeader() });
    if (!response.ok) throw new ApiError("Could not export this doc", response.status);
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "doc.md";
    return { filename, text: await response.text() };
  },

  versions: (id: string) => apiJson<{ versions: DocVersionItem[] }>(`${base}/${id}/versions`),
  saveVersion: (id: string, summary?: string) => apiJson<{ version: { id: string; version: number } }>(`${base}/${id}/versions`, { method: "POST", body: { summary: summary ?? null } }),
  getVersion: (id: string, versionId: string) =>
    apiJson<{ version: { id: string; version: number; kind: string; title: string; summary: string | null; created_at: string; content_json: DocNode; content_md: string } }>(`${base}/${id}/versions/${versionId}`),
  restoreVersion: (id: string, versionId: string, version: number) =>
    apiJson<{ version: number }>(`${base}/${id}/versions/${versionId}/restore`, { method: "POST", body: { version } }),

  suggestions: (id: string, status?: DocSuggestion["status"]) =>
    apiJson<{ suggestions: DocSuggestion[] }>(`${base}/${id}/suggestions${status ? `?status=${status}` : ""}`),
  suggest: (id: string, input: { mode: "replace_all" | "replace_blocks"; from_block?: number; to_block?: number; markdown: string; summary?: string }) =>
    apiJson<{ suggestion: { id: string; status: string } }>(`${base}/${id}/suggestions`, { method: "POST", body: input }),
  acceptSuggestion: (id: string, suggestionId: string) => apiJson<{ version: number }>(`${base}/${id}/suggestions/${suggestionId}/accept`, { method: "POST", body: {} }),
  rejectSuggestion: (id: string, suggestionId: string) => apiJson<{ id: string }>(`${base}/${id}/suggestions/${suggestionId}/reject`, { method: "POST", body: {} }),

  createFolder: (input: { name: string; parent_id?: string | null }) => apiJson<{ folder: DocFolder }>(`${base}/folders`, { method: "POST", body: input }),
  updateFolder: (id: string, input: { name?: string; parent_id?: string | null; position?: number }) =>
    apiJson<{ id: string }>(`${base}/folders/${id}`, { method: "PATCH", body: input }),
  deleteFolder: (id: string) => apiJson<{ id: string }>(`${base}/folders/${id}`, { method: "DELETE" }),

  aiConfig: (signal?: AbortSignal) => apiJson<DocsAiConfig & { success: true }>(`${base}/ai-config`, { signal }),
  aiUse: (id: string, signal?: AbortSignal) => apiJson<DocAiUse & { success: true }>(`${base}/${id}/ai-use`, { signal }),
  setAiUse: (id: string, input: DocAiUseInput) => apiJson<DocAiUse & { success: true; changed: boolean }>(`${base}/${id}/ai-use`, { method: "PUT", body: input }),
  aiPreview: (id: string, job: AiJob, signal?: AbortSignal) => apiJson<DocAiPreview & { success: true }>(`${base}/${id}/ai-preview?job=${job}`, { signal }),
  botTagSources: (campaignId: string | null, signal?: AbortSignal) =>
    apiJson<{ sources: BotTagSource[] }>(`${base}/bot-tag-sources${campaignId ? `?campaign_id=${encodeURIComponent(campaignId)}` : ""}`, { signal }),

  importPreview: (source: ImportSourceInput) => sendImport<{ preview: ImportPreview }>(`${base}/import/preview`, source, null).then((r) => r.preview),
  importCleanup: (markdown: string) => apiJson<ImportCleanupResult & { success: true }>(`${base}/import/cleanup`, { method: "POST", body: { markdown } }),
  importCommit: (source: ImportSourceInput, input: ImportCommitInput) =>
    sendImport<{ doc: { id: string; title: string }; import_id: string; file_id: string | null; warnings: string[] }>(`${base}/import/commit`, source, input as Record<string, unknown>),

  mentions: (q: string, signal?: AbortSignal) => apiJson<{ items: MentionTarget[] }>(`${base}/mentions?q=${encodeURIComponent(q)}`, { signal }),
};
