/**
 * Shared model for the Files page: how a file is described, what can be previewed, how sizes and sources read.
 */

import {
  FileText,
  FileSpreadsheet,
  FileImage,
  Presentation,
  File as FileIcon,
  type LucideIcon,
} from "lucide-react";
import type { FileFolder, FileSource, WorkspaceFile } from "@/lib/api/files-api";

export type FileKind = "pdf" | "image" | "text" | "sheet" | "slides" | "doc" | "other";

export function fileKind(f: Pick<WorkspaceFile, "mime" | "name">): FileKind {
  const m = f.mime.toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("image/")) return "image";
  if (m === "text/csv" || /spreadsheet|ms-excel/.test(m)) return "sheet";
  if (m.startsWith("text/")) return "text";
  if (/presentation|ms-powerpoint/.test(m)) return "slides";
  if (/wordprocessing|msword/.test(m)) return "doc";
  return "other";
}

export const KIND_ICON: Record<FileKind, LucideIcon> = {
  pdf: FileText,
  image: FileImage,
  text: FileText,
  sheet: FileSpreadsheet,
  slides: Presentation,
  doc: FileText,
  other: FileIcon,
};

/** Shown inline in the preview (PDF and images); everything else shows its extracted text. */
export const isInlinePreviewable = (kind: FileKind) => kind === "pdf" || kind === "image";

export const SOURCE_LABEL: Record<FileSource, string> = {
  upload: "Uploaded",
  sop: "SOP",
  email: "From email",
  linkedin_chat: "From LinkedIn chat",
  agent: "Agent",
};

export const SOURCE_FILTERS: { value: "all" | FileSource; label: string }[] = [
  { value: "all", label: "All" },
  { value: "upload", label: "Uploaded" },
  { value: "sop", label: "SOPs" },
  { value: "email", label: "From email" },
  { value: "linkedin_chat", label: "From LinkedIn chats" },
  { value: "agent", label: "Agent" },
];

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

/** A one line note about text extraction, only when there is something to say. */
export function indexingNote(f: Pick<WorkspaceFile, "extracted_text_status">): string | null {
  switch (f.extracted_text_status) {
    case "pending":
    case "processing":
      return "Reading text...";
    case "failed":
      return "Text could not be read";
    default:
      return null;
  }
}

export interface FolderNode extends FileFolder {
  children: FolderNode[];
  depth: number;
}

export function buildFolderTree(folders: FileFolder[]): FolderNode[] {
  const byParent = new Map<string | null, FileFolder[]>();
  for (const f of folders) {
    const list = byParent.get(f.parent_id) ?? [];
    list.push(f);
    byParent.set(f.parent_id, list);
  }
  const make = (parent: string | null, depth: number): FolderNode[] =>
    (byParent.get(parent) ?? [])
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => ({ ...f, depth, children: make(f.id, depth + 1) }));
  return make(null, 0);
}

export function flattenTree(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap((n) => [n, ...flattenTree(n.children)]);
}

export const DRAG_TYPE = "application/x-plutomis-file";

export function hasFiles(e: { dataTransfer: DataTransfer | null }): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
}
