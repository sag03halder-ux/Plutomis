"use client";

/**
 * Files: everything the workspace has stored, from uploads, SOPs and (later) email and LinkedIn chat attachments.
 * Folder rail on the left, list or grid on the right, drag and drop to upload, a preview sheet, and a search box that
 * uses the workspace search (it also matches the text inside PDFs, documents and spreadsheets).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, FolderPlus, LayoutGrid, List, Search, Upload, UploadCloud, X, FileText } from "lucide-react";
import { LIMITS } from "@plutomis/shared-constants";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FolderTree, type FolderSelection } from "@/components/files/FolderTree";
import { FileCard, FileRow, type FileActions } from "@/components/files/FileItem";
import { FilePreviewSheet } from "@/components/files/FilePreviewSheet";
import { ConfirmDelete, MoveDialog, NameDialog } from "@/components/files/FileDialogs";
import { FileDeleteConfirm } from "@/components/files/FileDeleteConfirm";
import { SOURCE_FILTERS, buildFolderTree, flattenTree, hasFiles, type FolderNode } from "@/components/files/file-model";
import { useUploads } from "@/components/files/useUploads";
import { filesApi, searchWorkspace, type FileSource, type WorkspaceFile } from "@/lib/api/files-api";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

type View = "list" | "grid";
const VIEW_KEY = "files.view";
const PAGE_SIZE = 100;

function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

const isSource = (v: string | null): v is FileSource => !!v && SOURCE_FILTERS.some((f) => f.value === v && v !== "all");

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function FilesPage() {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const members = useWorkspaceMembers();
  const qc = useQueryClient();
  // the folder tree stays in view beside a long file list
  useStickyRails();
  const [params, setParams] = useSearchParams();

  const [view, setViewState] = useState<View>(readView);
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: the choice just is not remembered */
    }
  };

  const [folder, setFolder] = useState<FolderSelection>("all");
  const sourceParam = params.get("source");
  const source: "all" | FileSource = isSource(sourceParam) ? sourceParam : "all";
  const setSource = (s: "all" | FileSource) => {
    const next = new URLSearchParams(params);
    if (s === "all") next.delete("source");
    else next.set("source", s);
    setParams(next, { replace: true });
  };
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search.trim(), 250);
  const searching = debouncedSearch.length >= 2;
  const openId = params.get("file");
  const setOpenId = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("file", id);
    else next.delete("file");
    setParams(next, { replace: true });
  };

  // ---- who am I here
  const myRole = members.data?.find((m) => m.user_id === user?.id)?.role;
  const canWrite = myRole !== "viewer";
  const isAdmin = myRole === "owner" || myRole === "admin";
  const canDeleteFile = (f: WorkspaceFile) => canWrite && (isAdmin || (!!user && f.uploaded_by === user.id));
  const nameOf = useCallback(
    (id: string | null) => (id ? members.data?.find((m) => m.user_id === id)?.name ?? null : null),
    [members.data],
  );

  // ---- data
  const config = useQuery({
    queryKey: queryKeys.files.config(workspaceId),
    queryFn: ({ signal }) => filesApi.config(signal),
    enabled: !!workspaceId,
    staleTime: 60 * 60_000,
  });
  const foldersQ = useQuery({
    queryKey: queryKeys.files.folders(workspaceId),
    queryFn: ({ signal }) => filesApi.folders(signal),
    enabled: !!workspaceId,
  });
  const tree = useMemo(() => buildFolderTree(foldersQ.data?.folders ?? []), [foldersQ.data]);
  const flat = useMemo(() => flattenTree(tree), [tree]);

  // Browsing: the list endpoint. Searching: the search endpoint finds the files, the list endpoint loads them.
  const listParams = { folder: folder === "all" ? undefined : folder, source: source === "all" ? undefined : source, sort: "created", dir: "desc", limit: PAGE_SIZE } as const;
  const browse = useQuery({
    queryKey: queryKeys.files.list(workspaceId, listParams),
    queryFn: ({ signal }) => filesApi.list({ ...listParams }, signal),
    enabled: !!workspaceId && !searching,
    placeholderData: keepPreviousData,
  });
  const found = useQuery({
    queryKey: queryKeys.search.results(workspaceId, debouncedSearch, "files-page"),
    queryFn: async ({ signal }) => {
      const res = await searchWorkspace({ q: debouncedSearch, types: ["file"], mode: "text", limit: 20 }, signal);
      const hits = res.groups.find((g) => g.type === "file")?.results ?? [];
      if (hits.length === 0) return { files: [] as WorkspaceFile[], snippets: new Map<string, string | null>() };
      const loaded = await filesApi.list({ ids: hits.map((h) => h.id).join(","), limit: 50 }, signal);
      const byId = new Map(loaded.files.map((f) => [f.id, f]));
      return {
        files: hits.map((h) => byId.get(h.id)).filter((f): f is WorkspaceFile => !!f),
        snippets: new Map(hits.map((h) => [h.id, h.snippet] as const)),
      };
    },
    enabled: !!workspaceId && searching,
    placeholderData: keepPreviousData,
  });

  const rawFiles = searching ? found.data?.files ?? [] : browse.data?.files ?? [];
  const files = useMemo(() => {
    if (!searching) return rawFiles;
    // search results respect the source and folder filters in the browser
    return rawFiles.filter((f) => (source === "all" || f.source === source) && (folder === "all" || (folder === "root" ? f.folder_id === null : f.folder_id === folder)));
  }, [rawFiles, searching, source, folder]);
  const active = searching ? found : browse;
  const loading = active.isLoading;
  const total = searching ? files.length : browse.data?.total ?? 0;

  // ---- opening one file (also from ?file=<id>, which the command menu links to)
  const fromList = files.find((f) => f.id === openId) ?? null;
  const single = useQuery({
    queryKey: [...queryKeys.files.all(workspaceId), "one", openId],
    queryFn: () => filesApi.get(openId!),
    enabled: !!openId && !fromList && !!workspaceId,
    retry: false,
  });
  const openFile = fromList ?? single.data?.file ?? null;
  useEffect(() => {
    if (single.isError) {
      toast.error("That file could not be found");
      setOpenId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [single.isError]);

  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: queryKeys.files.all(workspaceId) }), [qc, workspaceId]);

  // ---- uploads and drag and drop
  const uploadFolder = folder !== "all" && folder !== "root" ? folder : null;
  const uploads = useUploads({
    folderId: uploadFolder,
    allowedExtensions: config.data?.allowed_extensions,
    onUploaded: () => void refresh(),
  });
  useEffect(() => {
    const failed = uploads.items.filter((i) => i.status === "error");
    if (failed.length === 1 && uploads.items.length === 1) toast.error(`${failed[0]!.name}: ${failed[0]!.error}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploads.items.length]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const dropZoneProps = canWrite
    ? {
        onDragEnter: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          dragDepth.current++;
          setDragging(true);
        },
        onDragOver: (e: React.DragEvent) => {
          if (hasFiles(e)) e.preventDefault();
        },
        onDragLeave: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        },
        onDrop: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          uploads.add(Array.from(e.dataTransfer.files));
        },
      }
    : {};

  // ---- mutations
  const fail = (what: string) => (err: Error) => toast.error(`${what}: ${err.message}`);
  const renameMut = useMutation({
    mutationFn: (v: { id: string; name: string }) => filesApi.update(v.id, { name: v.name }),
    onSuccess: () => {
      toast.success("File renamed");
      void refresh();
    },
    onError: fail("Could not rename"),
  });
  const moveMut = useMutation({
    mutationFn: (v: { id: string; folderId: string | null }) => filesApi.update(v.id, { folder_id: v.folderId }),
    onSuccess: () => {
      toast.success("File moved");
      void refresh();
    },
    onError: fail("Could not move"),
  });
  const deleteMut = useMutation({
    mutationFn: (id: string) => filesApi.remove(id),
    onSuccess: () => {
      toast.success("File deleted");
      void refresh();
    },
    onError: fail("Could not delete"),
  });
  const reindexMut = useMutation({
    mutationFn: (id: string) => filesApi.reindex(id),
    onSuccess: () => {
      toast.success("Reading the text again");
      void refresh();
    },
    onError: fail("Could not start"),
  });
  const folderMut = useMutation({
    mutationFn: (v: { kind: "create"; name: string; parent: string | null } | { kind: "rename"; id: string; name: string }) =>
      v.kind === "create" ? filesApi.createFolder(v.name, v.parent) : filesApi.updateFolder(v.id, { name: v.name }),
    onSuccess: () => void refresh(),
    onError: fail("Could not save the folder"),
  });
  const folderDeleteMut = useMutation({
    mutationFn: (id: string) => filesApi.removeFolder(id),
    onSuccess: (_d, id) => {
      toast.success("Folder deleted");
      if (folder === id) setFolder("all");
      void refresh();
    },
    onError: fail("Could not delete the folder"),
  });

  // ---- dialogs
  const [renameTarget, setRenameTarget] = useState<WorkspaceFile | null>(null);
  const [moveTarget, setMoveTarget] = useState<WorkspaceFile | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceFile | null>(null);
  const [newFolderParent, setNewFolderParent] = useState<{ node: FolderNode | null } | null>(null);
  const [renameFolder, setRenameFolder] = useState<FolderNode | null>(null);
  const [deleteFolder, setDeleteFolder] = useState<FolderNode | null>(null);

  const download = async (f: WorkspaceFile) => {
    try {
      const { url } = await filesApi.url(f.id, "attachment");
      window.location.assign(url);
    } catch (err) {
      toast.error(`Could not download: ${(err as Error).message}`);
    }
  };

  const actions: FileActions = {
    onOpen: (f) => setOpenId(f.id),
    onDownload: download,
    onRename: setRenameTarget,
    onMove: setMoveTarget,
    onReindex: (f) => reindexMut.mutate(f.id),
    onDelete: setDeleteTarget,
  };

  const folderName = (id: string | null) => (id ? flat.find((f) => f.id === id)?.name ?? null : null);

  // ---- render
  const heading =
    folder === "all" ? "All files" : folder === "root" ? "Top level" : folderName(folder) ?? "Folder";
  const maxMb = LIMITS["files.max_upload_mb"].max;
  const hasAny = (browse.data?.total ?? 0) > 0 || folder !== "all" || source !== "all";

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6" {...dropZoneProps}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Files</h1>
          <p className="text-sm text-muted-foreground">Decks, SOPs and attachments from your team, with the text inside searchable.</p>
        </div>
        {canWrite && (
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setNewFolderParent({ node: null })}>
              <FolderPlus /> New folder
            </Button>
            <Button onClick={() => fileInput.current?.click()}>
              <Upload /> Upload
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              accept={config.data?.allowed_extensions.map((e) => `.${e}`).join(",")}
              onChange={(e) => {
                uploads.add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </div>
        )}
      </div>

      {/* Source filter + search + view */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div role="tablist" aria-label="Filter files by source" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:pb-0">
          {SOURCE_FILTERS.map((f) => {
            const on = source === f.value;
            return (
              <button
                key={f.value}
                role="tab"
                aria-selected={on}
                type="button"
                onClick={() => setSource(f.value)}
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
                  on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search names and text inside files"
              aria-label="Search files"
              className="h-9 pl-9 pr-8"
            />
            {search && (
              <button type="button" aria-label="Clear search" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground">
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <ToggleGroup type="single" value={view} onValueChange={(v) => v && setView(v as View)} aria-label="View">
            <ToggleGroupItem value="list" aria-label="List view">
              <List className="size-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="grid" aria-label="Grid view">
              <LayoutGrid className="size-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {/* Uploads in progress */}
      {uploads.items.length > 0 && (
        <div className="space-y-2 rounded-xl border bg-card p-4" aria-live="polite">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Uploads</h2>
            {uploads.items.every((i) => i.status !== "uploading") && (
              <Button variant="ghost" size="sm" onClick={uploads.dismiss}>
                Dismiss
              </Button>
            )}
          </div>
          <ul className="space-y-2">
            {uploads.items.map((u) => (
              <li key={u.id} className="space-y-1">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="truncate">{u.name}</span>
                  <span className={cn("shrink-0 text-xs", u.status === "error" ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>
                    {u.status === "error" ? u.error : u.status === "done" ? "Uploaded" : `${Math.round(u.progress * 100)}%`}
                  </span>
                </div>
                {u.status !== "error" && <Progress value={u.progress * 100} className="h-1.5" />}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <FolderTree
          tree={tree}
          loading={foldersQ.isLoading}
          total={browse.data && folder === "all" && source === "all" && !searching ? browse.data.total : null}
          selected={folder}
          onSelect={setFolder}
          canWrite={canWrite}
          onNewFolder={(node) => setNewFolderParent({ node })}
          onRename={setRenameFolder}
          onDelete={setDeleteFolder}
          onDropFile={(fileId, folderId) => moveMut.mutate({ id: fileId, folderId })}
          className="lg:sticky lg:top-4 lg:max-h-[calc(100svh-2rem)] lg:self-start lg:overflow-y-auto"
        />

        <section className="relative min-w-0 space-y-3" aria-label="Files">
          <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            {searching ? `Results for "${debouncedSearch}"` : heading}
            {!loading && <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{total}</span>}
          </h2>

          {loading ? (
            <div className={cn(view === "grid" ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "space-y-2.5")}>
              {Array.from({ length: view === "grid" ? 6 : 5 }).map((_, i) => (
                <Skeleton key={i} className={view === "grid" ? "h-44 rounded-xl" : "h-16 rounded-xl"} />
              ))}
            </div>
          ) : active.isError ? (
            <Empty className="rounded-xl border border-dashed py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <AlertCircle />
                </EmptyMedia>
                <EmptyTitle>Files could not be loaded</EmptyTitle>
                <EmptyDescription>{(active.error as Error)?.message || "Something went wrong."}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" onClick={() => void active.refetch()}>
                  Try again
                </Button>
              </EmptyContent>
            </Empty>
          ) : files.length === 0 ? (
            <Empty className="rounded-xl border border-dashed py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">{searching || hasAny ? <FileText /> : <UploadCloud />}</EmptyMedia>
                <EmptyTitle>{searching ? "No files match your search" : hasAny ? "No files here" : "No files yet"}</EmptyTitle>
                <EmptyDescription>
                  {searching
                    ? "Try a different word, or clear the search. Text inside PDFs, documents and spreadsheets is searched too."
                    : hasAny
                      ? "Nothing in this view. Try another folder or source."
                      : `Drop files anywhere on this page, or choose them. Up to ${maxMb} MB each.`}
                </EmptyDescription>
              </EmptyHeader>
              {!searching && !hasAny && canWrite && (
                <EmptyContent>
                  <Button onClick={() => fileInput.current?.click()}>
                    <Upload /> Upload files
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          ) : view === "grid" ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {files.map((f) => (
                <FileCard key={f.id} file={f} actions={actions} canWrite={canWrite} canDelete={canDeleteFile(f)} uploaderName={nameOf(f.uploaded_by)} />
              ))}
            </div>
          ) : (
            <div className="space-y-2.5">
              {files.map((f) => (
                <FileRow
                  key={f.id}
                  file={f}
                  actions={actions}
                  canWrite={canWrite}
                  canDelete={canDeleteFile(f)}
                  uploaderName={nameOf(f.uploaded_by)}
                  snippet={searching ? found.data?.snippets.get(f.id) ?? null : null}
                />
              ))}
            </div>
          )}

          {!searching && browse.data && browse.data.total > browse.data.files.length && (
            <p className="text-center text-xs text-muted-foreground">
              Showing the newest {browse.data.files.length} of {browse.data.total}. Use search or a folder to narrow down.
            </p>
          )}
        </section>
      </div>

      {/* Drop overlay */}
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-primary/60 bg-card px-12 py-10 text-center">
            <UploadCloud className="size-8 text-primary" />
            <p className="text-sm font-medium">Drop to upload{uploadFolder ? ` to ${folderName(uploadFolder) ?? "this folder"}` : ""}</p>
            <p className="text-xs text-muted-foreground">Up to {maxMb} MB each</p>
          </div>
        </div>
      )}

      {/* Overlays */}
      <FilePreviewSheet
        file={openFile}
        onOpenChange={(o) => {
          if (!o) setOpenId(null);
        }}
        uploaderName={openFile ? nameOf(openFile.uploaded_by) : null}
        folderName={openFile ? folderName(openFile.folder_id) : null}
        canWrite={canWrite}
        canDelete={openFile ? canDeleteFile(openFile) : false}
        onDownload={download}
        onRename={setRenameTarget}
        onMove={setMoveTarget}
        onDelete={setDeleteTarget}
      />

      <NameDialog
        open={!!renameTarget}
        onOpenChange={(o) => !o && setRenameTarget(null)}
        title="Rename file"
        label="File name"
        initial={renameTarget?.name ?? ""}
        confirmLabel="Rename"
        busy={renameMut.isPending}
        onSubmit={(name) => {
          if (renameTarget) renameMut.mutate({ id: renameTarget.id, name }, { onSuccess: () => setRenameTarget(null) });
        }}
      />
      <MoveDialog
        open={!!moveTarget}
        onOpenChange={(o) => !o && setMoveTarget(null)}
        tree={tree}
        currentFolderId={moveTarget?.folder_id ?? null}
        fileName={moveTarget?.name ?? ""}
        busy={moveMut.isPending}
        onMove={(folderId) => {
          if (moveTarget) moveMut.mutate({ id: moveTarget.id, folderId }, { onSuccess: () => setMoveTarget(null) });
        }}
      />
      <FileDeleteConfirm
        file={deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={(f) => {
          deleteMut.mutate(f.id);
          if (openId === f.id) setOpenId(null);
          setDeleteTarget(null);
        }}
      />
      <NameDialog
        open={!!newFolderParent}
        onOpenChange={(o) => !o && setNewFolderParent(null)}
        title="New folder"
        description={newFolderParent?.node ? `Inside ${newFolderParent.node.name}.` : undefined}
        label="Folder name"
        initial=""
        confirmLabel="Create"
        busy={folderMut.isPending}
        onSubmit={(name) =>
          folderMut.mutate({ kind: "create", name, parent: newFolderParent?.node?.id ?? null }, { onSuccess: () => setNewFolderParent(null) })
        }
      />
      <NameDialog
        open={!!renameFolder}
        onOpenChange={(o) => !o && setRenameFolder(null)}
        title="Rename folder"
        label="Folder name"
        initial={renameFolder?.name ?? ""}
        confirmLabel="Rename"
        busy={folderMut.isPending}
        onSubmit={(name) => renameFolder && folderMut.mutate({ kind: "rename", id: renameFolder.id, name }, { onSuccess: () => setRenameFolder(null) })}
      />
      <ConfirmDelete
        open={!!deleteFolder}
        onOpenChange={(o) => !o && setDeleteFolder(null)}
        title="Delete this folder?"
        description={`${deleteFolder?.name ?? "The folder"} can only be deleted when it is empty. Move or delete what is inside first.`}
        onConfirm={() => {
          if (deleteFolder) folderDeleteMut.mutate(deleteFolder.id);
          setDeleteFolder(null);
        }}
      />
    </div>
  );
}
