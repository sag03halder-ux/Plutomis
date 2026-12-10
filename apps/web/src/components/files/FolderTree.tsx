"use client";

/**
 * Folder rail for the Files page: "All files", "Top level" and the folder tree with file counts. A folder is also a
 * drop target for files dragged from the list.
 */

import { useState } from "react";
import { ChevronRight, Folder, FolderOpen, FolderPlus, Inbox, Layers, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { DRAG_TYPE, type FolderNode } from "@/components/files/file-model";

export type FolderSelection = "all" | "root" | string;

interface Props {
  tree: FolderNode[];
  loading: boolean;
  total: number | null;
  selected: FolderSelection;
  onSelect: (s: FolderSelection) => void;
  canWrite: boolean;
  onNewFolder: (parent: FolderNode | null) => void;
  onRename: (f: FolderNode) => void;
  onDelete: (f: FolderNode) => void;
  onDropFile: (fileId: string, folderId: string | null) => void;
  /** layout classes from the page (it keeps the tree in view and gives it its own scrollbar) */
  className?: string;
}

function rowClasses(active: boolean, over: boolean) {
  return cn(
    "group flex min-w-0 items-center gap-1 rounded-md pr-1 text-sm transition-colors",
    active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
    over && "bg-primary/10 ring-1 ring-primary/40",
  );
}

export function FolderTree({ tree, loading, total, selected, onSelect, canWrite, onNewFolder, onRename, onDelete, onDropFile, className }: Props) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [over, setOver] = useState<string | null>(null);

  const toggle = (id: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const dropProps = (folderId: string | null, key: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!canWrite || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((cur) => (cur === key ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(DRAG_TYPE);
      setOver(null);
      if (!id || !canWrite) return;
      e.preventDefault();
      onDropFile(id, folderId);
    },
  });

  const renderNode = (node: FolderNode) => {
    const isOpen = open.has(node.id);
    const active = selected === node.id;
    return (
      <li key={node.id}>
        <div className={rowClasses(active, over === node.id)} style={{ paddingLeft: node.depth * 12 }} {...dropProps(node.id, node.id)}>
          <button
            type="button"
            aria-label={isOpen ? "Collapse folder" : "Expand folder"}
            onClick={() => toggle(node.id)}
            className={cn("flex size-6 shrink-0 items-center justify-center rounded", node.children.length === 0 && "invisible")}
          >
            <ChevronRight className={cn("size-3.5 transition-transform", isOpen && "rotate-90")} />
          </button>
          <button
            type="button"
            onClick={() => onSelect(node.id)}
            aria-current={active ? "true" : undefined}
            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {active ? <FolderOpen className="size-4 shrink-0" /> : <Folder className="size-4 shrink-0" />}
            <span className="truncate">{node.name}</span>
            {node.file_count > 0 && <span className="ml-auto text-xs tabular-nums text-muted-foreground/70">{node.file_count}</span>}
          </button>
          {canWrite && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" aria-label={`Actions for ${node.name}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onSelect={() => onNewFolder(node)}>
                  <FolderPlus className="size-4" /> New subfolder
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onRename(node)}>
                  <Pencil className="size-4" /> Rename
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onDelete(node)} className="text-red-600 focus:text-red-600 dark:text-red-400">
                  <Trash2 className="size-4" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {isOpen && node.children.length > 0 && <ul className="mt-0.5 space-y-0.5">{node.children.map(renderNode)}</ul>}
      </li>
    );
  };

  return (
    <nav aria-label="Folders" className={cn("space-y-3 rounded-xl border bg-card p-3", className)}>
      <ul className="space-y-0.5">
        <li>
          <div className={rowClasses(selected === "all", false)}>
            <button type="button" onClick={() => onSelect("all")} aria-current={selected === "all" ? "true" : undefined} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Layers className="size-4 shrink-0" />
              <span className="truncate">All files</span>
              {total !== null && <span className="ml-auto text-xs tabular-nums text-muted-foreground/70">{total}</span>}
            </button>
          </div>
        </li>
        <li>
          <div className={rowClasses(selected === "root", over === "root")} {...dropProps(null, "root")}>
            <button type="button" onClick={() => onSelect("root")} aria-current={selected === "root" ? "true" : undefined} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Inbox className="size-4 shrink-0" />
              <span className="truncate">Top level</span>
            </button>
          </div>
        </li>
      </ul>

      <div className="space-y-1.5 border-t pt-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Folders</h2>
          {canWrite && (
            <Button variant="ghost" size="icon" className="size-6" aria-label="New folder" onClick={() => onNewFolder(null)}>
              <FolderPlus />
            </Button>
          )}
        </div>
        {loading ? (
          <div className="space-y-2 px-1">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-4/5" />
            <Skeleton className="h-6 w-3/5" />
          </div>
        ) : tree.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">No folders yet.</p>
        ) : (
          <ul className="space-y-0.5">{tree.map(renderNode)}</ul>
        )}
      </div>
    </nav>
  );
}
