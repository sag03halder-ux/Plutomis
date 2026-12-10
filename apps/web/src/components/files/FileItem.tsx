"use client";

/**
 * One file in the list or grid. The name area is a real <button> that opens the preview; the overflow menu is a
 * sibling of it (same structure as PostRow, for the same Radix pointer-events reason). The row is draggable onto a folder.
 */

import { Download, Eye, FolderInput, MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { timeAgo } from "@/components/posts/post-model";
import { DRAG_TYPE, KIND_ICON, SOURCE_LABEL, fileKind, formatSize, indexingNote } from "@/components/files/file-model";
import type { WorkspaceFile } from "@/lib/api/files-api";
import { cn } from "@/lib/utils";

export interface FileActions {
  onOpen: (f: WorkspaceFile) => void;
  onDownload: (f: WorkspaceFile) => void;
  onRename: (f: WorkspaceFile) => void;
  onMove: (f: WorkspaceFile) => void;
  onReindex: (f: WorkspaceFile) => void;
  onDelete: (f: WorkspaceFile) => void;
}

interface ItemProps {
  file: WorkspaceFile;
  actions: FileActions;
  canWrite: boolean;
  canDelete: boolean;
  uploaderName: string | null;
  /** matched text from search, shown under the name */
  snippet?: string | null;
}

function Menu({ file, actions, canWrite, canDelete }: Pick<ItemProps, "file" | "actions" | "canWrite" | "canDelete">) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${file.name}`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onSelect={() => actions.onOpen(file)}>
          <Eye className="size-4" /> Open
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.onDownload(file)}>
          <Download className="size-4" /> Download
        </DropdownMenuItem>
        {canWrite && (
          <>
            <DropdownMenuItem onSelect={() => actions.onRename(file)}>
              <Pencil className="size-4" /> Rename
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.onMove(file)}>
              <FolderInput className="size-4" /> Move to...
            </DropdownMenuItem>
            {file.extracted_text_status === "failed" && (
              <DropdownMenuItem onSelect={() => actions.onReindex(file)}>
                <RefreshCw className="size-4" /> Read text again
              </DropdownMenuItem>
            )}
          </>
        )}
        {canDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => actions.onDelete(file)} className="text-red-600 focus:text-red-600 dark:text-red-400">
              <Trash2 className="size-4" /> Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function dragProps(file: WorkspaceFile, canWrite: boolean) {
  return {
    draggable: canWrite,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(DRAG_TYPE, file.id);
      e.dataTransfer.effectAllowed = "move";
    },
  };
}

export function FileRow({ file, actions, canWrite, canDelete, uploaderName, snippet }: ItemProps) {
  const Icon = KIND_ICON[fileKind(file)];
  const note = indexingNote(file);
  return (
    <div
      {...dragProps(file, canWrite)}
      className="flex items-stretch rounded-xl border bg-card transition-colors hover:border-foreground/20 hover:bg-muted/30"
    >
      <button
        type="button"
        onClick={() => actions.onOpen(file)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-l-xl p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-5" />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block truncate text-sm font-medium">{file.name}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span>{formatSize(file.size_bytes)}</span>
            <span>· {SOURCE_LABEL[file.source]}</span>
            {uploaderName && <span>· {uploaderName}</span>}
            <span>· {timeAgo(file.created_at)}</span>
            {note && <span className={cn(file.extracted_text_status === "failed" && "text-red-600 dark:text-red-400")}>· {note}</span>}
          </span>
          {snippet && <span className="line-clamp-2 break-words pt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{snippet}</span>}
        </span>
      </button>
      <div className="flex shrink-0 items-center px-2">
        <Menu file={file} actions={actions} canWrite={canWrite} canDelete={canDelete} />
      </div>
    </div>
  );
}

export function FileCard({ file, actions, canWrite, canDelete, uploaderName }: ItemProps) {
  const Icon = KIND_ICON[fileKind(file)];
  const note = indexingNote(file);
  return (
    <div {...dragProps(file, canWrite)} className="group relative flex flex-col rounded-xl border bg-card transition-colors hover:border-foreground/20 hover:bg-muted/30">
      <button
        type="button"
        onClick={() => actions.onOpen(file)}
        className="flex flex-1 flex-col gap-3 rounded-xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex h-20 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-8" />
        </span>
        <span className="min-w-0 space-y-0.5">
          <span className="block truncate text-sm font-medium">{file.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {formatSize(file.size_bytes)} · {SOURCE_LABEL[file.source]}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {uploaderName ? `${uploaderName} · ` : ""}
            {timeAgo(file.created_at)}
            {note ? ` · ${note}` : ""}
          </span>
        </span>
      </button>
      <div className="absolute right-2 top-2 opacity-0 focus-within:opacity-100 group-hover:opacity-100 [&:has([data-state=open])]:opacity-100">
        <Menu file={file} actions={actions} canWrite={canWrite} canDelete={canDelete} />
      </div>
    </div>
  );
}
